/**
 * MonitorNotifier — the ONE place that builds and emits the Monitor
 * notifications (`/api/notifications/*`, docs: "Introdução ao Monitor").
 * Everything else (the object store, the mocked hardware, the audit log, the
 * operation-mode and enrollment services, the simulator) calls a typed method
 * here; none of them builds a payload or talks to the PushEngine itself.
 *
 * Delivery rules (ADR 0002):
 *   - Fire and forget: a request that causes a notification never waits for it
 *     (a dead target is retried for a minute) and a failure is swallowed.
 *   - No monitor target configured: nothing is sent and nothing is logged. The
 *     exception is an explicit {@link capture} (the Debug Console's Simulate),
 *     which wants the outcome, `no_target` included.
 *   - Every dispatch goes through {@link PushEngine}, so it keeps the configured
 *     timeout and the retry policy and is recorded in the interception log.
 *
 * Time and device id come from the injected device clock and the device id.
 */
import type { DeviceIdentityView } from './device-identity.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type {
  AccessLogRecord,
  AccessPhotoNotification,
  DaoNotification,
  DaoObjectChange,
  DoorNotification,
  EnrollmentNotification,
  OperationModeNotification,
  PushOutcome,
  SecBoxNotification,
  SipCallNotification,
  UsbDriveNotification,
} from '../shared/index.js';
import type { ConfigService } from './config-service.js';
import type { PushEngine } from './push-engine.js';

/** The enrollment results the device can push, with the payload field carrying the value. */
export type EnrollmentResult =
  | { kind: 'user_image'; user_id: number; user_image: string }
  | { kind: 'face_template'; user_id: number; face_template: string }
  | { kind: 'card'; user_id: number; value: number }
  | { kind: 'pin'; user_id: number; value: string }
  | { kind: 'password'; user_id: number; value: string };

/** The access-log fields the `dao` documentation shows (the stored row has a few more). */
const ACCESS_LOG_DAO_FIELDS = [
  'id',
  'time',
  'event',
  'device_id',
  'identifier_id',
  'user_id',
  'portal_id',
  'identification_rule_id',
  'card_value',
  'qrcode_value',
  'pin_value',
  'confidence',
  'mask',
  'log_type_id',
  'component_id',
] as const;

export interface MonitorNotifierDeps {
  push: Pick<PushEngine, 'resolvePushTarget' | 'dispatch'>;
  config: Pick<ConfigService, 'get'>;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  /** Device clock, epoch ms. */
  now: () => number;
  /** The photo the camera takes at an identification (a JPEG), for `access_photo`. */
  photo: () => Buffer;
}

interface Collector {
  tasks: Promise<PushOutcome | null>[];
}

export class MonitorNotifier {
  private readonly pending = new Set<Promise<unknown>>();
  private readonly collector = new AsyncLocalStorage<Collector>();

  constructor(private readonly deps: MonitorNotifierDeps) {}

  /** Resolve when every notification started so far has been dispatched (tests, shutdown). */
  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  /**
   * Run `work` and collect the outcome of the notifications it causes. Used by
   * the simulator, which reports the push result back to the Debug Console.
   */
  async capture<T>(work: () => Promise<T>): Promise<{ value: T; outcomes: PushOutcome[] }> {
    const collector: Collector = { tasks: [] };
    const value = await this.collector.run(collector, work);
    const results = await Promise.all(collector.tasks);
    return { value, outcomes: results.filter((r): r is PushOutcome => r !== null) };
  }

  /** `now` in Unix seconds. */
  private seconds(): number {
    return Math.floor(this.deps.now() / 1000);
  }

  /** Start `run` in the background; its outcome is collected by an enclosing {@link capture}. */
  private track(run: (explicit: boolean) => Promise<PushOutcome | null>): void {
    const collector = this.collector.getStore();
    const task = run(collector !== undefined).catch(() => null);
    collector?.tasks.push(task);
    const tracked = task.finally(() => {
      this.pending.delete(tracked);
    });
    this.pending.add(tracked);
  }

  private async send(
    endpoint: string,
    payload: unknown,
    explicit: boolean,
  ): Promise<PushOutcome | null> {
    if (!explicit && (await this.deps.push.resolvePushTarget(endpoint)) === null) {
      return null;
    }
    return this.deps.push.dispatch(endpoint, payload);
  }

  /** Low-level emit; prefer the typed methods. */
  emit(endpoint: string, payload: unknown): void {
    this.track((explicit) => this.send(endpoint, payload, explicit));
  }

  /** `monitor.<key>` as a 0/1 flag. */
  private async monitorFlag(key: string): Promise<boolean> {
    const value = (await this.deps.config.get('monitor', [key]))[key];
    return value === 1 || value === '1' || value === true;
  }

  // --- change notifications ---------------------------------------------------

  /** Whether a `dao` would go anywhere: a target is configured, or a Debug Console capture is running. */
  async wantsDao(): Promise<boolean> {
    return this.collector.getStore() !== undefined || (await this.deps.push.resolvePushTarget('dao')) !== null;
  }

  /** `dao`: one notification carrying every change a single write made. */
  dao(changes: DaoObjectChange[]): void {
    if (changes.length === 0) {
      return;
    }
    const documented = changes.map((change) =>
      change.object === 'access_logs' ?
        {
          ...change,
          values: Object.fromEntries(
            ACCESS_LOG_DAO_FIELDS.map((f) => [
              f,
              String((change.values as Record<string, unknown>)[f] ?? '0'),
            ]),
          ) as Record<string, string>,
        }
      : change,
    );
    const notification: DaoNotification = {
      object_changes: documented,
      device_id: this.deps.identity.deviceId,
      time: this.seconds(),
    };
    this.emit('dao', notification);
  }

  /** `operation_mode`: a mode change, or the start-up announcement (`lastOffline` 0). */
  operationMode(mode: {
    mode: number;
    modeName: string;
    lastOffline: number;
    exceptionMode: string;
  }): void {
    const notification: OperationModeNotification = {
      operation_mode: {
        mode: mode.mode,
        mode_name: mode.modeName,
        time: this.seconds(),
        last_offline: mode.lastOffline,
        exception_mode: mode.exceptionMode,
      },
      device_id: this.deps.identity.deviceId,
    };
    this.emit('operation_mode', notification);
  }

  /** `usb_drive`: an audit-log entry of the `usb` category. */
  usbDrive(event: string): void {
    const notification: UsbDriveNotification = {
      usb_drive: { event },
      device_id: this.deps.identity.deviceId,
      time: this.seconds(),
    };
    this.emit('usb_drive', notification);
  }

  // --- action notifications ---------------------------------------------------

  /**
   * `door`: a door changed state. `access_event_id` is added only when
   * `monitor.inform_access_event_id` is 1 and the change is tied to an access event.
   */
  door(id: number, open: boolean, accessEventId?: () => Promise<number | undefined>): void {
    this.track(async (explicit) => {
      const eventId =
        accessEventId !== undefined && (await this.monitorFlag('inform_access_event_id')) ?
          await accessEventId()
        : undefined;
      const notification: DoorNotification = {
        door: { id, open },
        ...(eventId === undefined ? {} : { access_event_id: eventId }),
        device_id: this.deps.identity.deviceId,
        time: this.seconds(),
      };
      return this.send('door', notification, explicit);
    });
  }

  /**
   * `secbox`: a SecBox relay (the iDFace door) opened or closed. `access_event_id` is added only
   * when `monitor.inform_access_event_id` is 1.
   */
  secbox(id: number | bigint, open: boolean, accessEventId?: () => Promise<number | undefined>): void {
    this.track(async (explicit) => {
      const eventId =
        accessEventId !== undefined && (await this.monitorFlag('inform_access_event_id')) ?
          await accessEventId()
        : undefined;
      const time = this.seconds();
      const notification: SecBoxNotification = {
        secbox: { id, open },
        event: {
          type: open ? 1 : 2,
          name: open ? 'OPEN' : 'CLOSE',
          time,
          uuid: randomUUID().slice(0, 8),
        },
        ...(eventId === undefined ? {} : { access_event_id: eventId }),
        device_id: this.deps.identity.deviceId,
        time,
      };
      return this.send('secbox', notification, explicit);
    });
  }

  /** `access_photo`: an identification event plus the photo taken; only when `enable_photo_upload` is 1. */
  accessPhoto(record: AccessLogRecord): void {
    this.track(async (explicit) => {
      if (!(await this.monitorFlag('enable_photo_upload'))) {
        return null;
      }
      const notification: AccessPhotoNotification = {
        device_id: record.device_id,
        time: record.time,
        portal_id: record.portal_id,
        identifier_id: record.identifier_id,
        event: record.event,
        user_id: record.user_id,
        access_photo: this.deps.photo().toString('base64'),
      };
      return this.send('access_photo', notification, explicit);
    });
  }

  /** `sip_call`: the device placed a SIP intercom call. */
  sipCall(): void {
    const notification: SipCallNotification = {
      device_id: this.deps.identity.deviceId,
      time: this.seconds(),
    };
    this.emit('sip_call', notification);
  }

  /** The remote-enrollment result notifications (`save` and `sync` both false). */
  enrollment(result: EnrollmentResult): void {
    const { kind, ...fields } = result;
    const notification: EnrollmentNotification = {
      ...(fields as { user_id: number }),
      device_id: this.deps.identity.deviceId,
      time: this.seconds(),
    };
    this.emit(kind, notification);
  }
}

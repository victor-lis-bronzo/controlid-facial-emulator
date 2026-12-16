/**
 * DeviceHardware — the mocked physical device (ADR 0002): relays/doors, the
 * door sensors and GPIO inputs, the screen, the buzzer, the HID reader and the
 * alarm. ONE module owns this state so the endpoints that read it
 * (`doors_state`, `gpio_state`, `io_state`, `alarm_status`, ...) and the ones
 * that change it (`execute_actions`, `buzzer_buzz`, ...) cannot disagree, and
 * so the control-panel API (`/api/hardware/*`) can inject what real hardware
 * would sense (a door sensor opening, a tamper switch, a card being read).
 *
 * Time: every instant comes from the injected device clock. A relay opened by
 * `execute_actions` closes by itself after `general.relayN_timeout`; that is
 * evaluated lazily on every read (`settle`), so it is exact under a fake clock,
 * and a `schedule` hook (a `setTimeout` by default) makes it also happen in
 * real time, which is when the closing `door` notification goes out.
 *
 * Side effects owned here: access logs for opened doors (event per `reason`),
 * `alarm_logs` rows for every alarm transition, and the calls to the
 * {@link MonitorNotifier} (`door`, `access_photo`); the `dao` of those rows is
 * reported by the object store.
 *
 * State is in memory only: like the hardware it mocks, it starts clean at
 * every process start (documented divergence).
 */
import type { DeviceIdentityView } from './device-identity.js';
import type { ObjectStore } from '../repositories/object-store.js';
import type { AccessLogEntry } from '../repositories/user-repository.js';
import { ValidationError } from '../repositories/errors.js';
import {
  ACCESS_EVENT,
  type AccessLogRecord,
  type DeviceModel,
} from '../shared/index.js';
import type { ConfigService } from './config-service.js';
import { HidReader } from './hid-reader.js';
import type { MonitorNotifier } from './monitor-notifier.js';

/** Highest relay / door number the configuration documents (`relayN`, N = 1..4). */
/** Fixed id of the SecBox built into the device. */
const DEFAULT_SEC_BOX_ID = 65793;
const MAX_DOORS = 4;

/** `reason` of an opening: 0 unknown, 1 authorized, 2 REX button, 3 web command. */
const REASON_EVENT: Readonly<Record<number, number>> = {
  0: ACCESS_EVENT.api_opened,
  1: ACCESS_EVENT.granted,
  2: ACCESS_EVENT.rex,
  3: ACCESS_EVENT.web,
};

/** Event codes `remote_user_authorization` accepts on the iDFace line (16-18 are iDAccess only). */
const MAX_REMOTE_EVENT = 15;

/** Alarm causes of the iDFace line: zones 1-5, 6-10 common, 11-12 face-line panic codes. */
export const ALARM_CAUSES = {
  zone1: 1,
  zone2: 2,
  zone3: 3,
  zone4: 4,
  zone5: 5,
  doorOpen: 6,
  doorForced: 7,
  panicFinger: 8,
  tamper: 9,
  panicCard: 10,
  panicPassword: 11,
  panicPin: 12,
} as const;

/** How long the name shown by `remote_user_authorization` stays on screen (mock; docs are silent). */
const AUTHORIZATION_MESSAGE_MS = 3000;
const BUZZER_MAX_MS = 3000;
const BUZZER_HISTORY = 20;

/** Arms `fn` after `ms`; returns a function that cancels it. */
export type Schedule = (fn: () => void, ms: number) => () => void;

export const defaultSchedule: Schedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
};

export interface DeviceHardwareDeps {
  config: Pick<ConfigService, 'get'>;
  objects: Pick<ObjectStore, 'load' | 'create'>;
  accessLogs: { appendAccessLog(entry: AccessLogEntry): Promise<AccessLogRecord> };
  /** Every monitor notification (`door`, `access_photo`, ...) goes through the one notifier. */
  notifier: Pick<MonitorNotifier, 'door' | 'secbox' | 'accessPhoto' | 'flush'>;
  /** Device clock, epoch ms. */
  now: () => number;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  deviceModel: DeviceModel;
  schedule?: Schedule;
}

interface ParsedAction {
  kind: 'door' | 'sec_box';
  id: SecBoxId;
  reason: number;
}

/**
 * A SecBox hardware uid: a plain number while it is a safe integer, a `bigint` beyond 2^53-1
 * (the docs show uids such as 122641794705017745, up to the int64 range).
 */
export type SecBoxId = number | bigint;

const MAX_INT64 = 9223372036854775807n;

/** Digits of a positive int64 as a {@link SecBoxId}; `undefined` when they are not one. */
export function parseSecBoxId(text: string): SecBoxId | undefined {
  if (!/^\d+$/.test(text)) {
    return undefined;
  }
  const value = BigInt(text);
  if (value < 1n || value > MAX_INT64) {
    return undefined;
  }
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
}

interface GpioDef {
  index: number;
  name: string;
  role: 'tamper' | 'gpio_ext' | 'relay' | 'speaker' | 'generic';
  input: boolean;
  idle: number;
  extId?: number;
  enabled: boolean;
}

type Config = Record<string, unknown>;

/** `k=v, k=v` action parameters. */
export function parseActionParameters(parameters: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of parameters.split(',')) {
    const piece = part.trim();
    if (piece === '') {
      continue;
    }
    const eq = piece.indexOf('=');
    if (eq <= 0) {
      throw new ValidationError(`Invalid action parameters: '${piece}' is not key=value`, 'parameters');
    }
    out[piece.slice(0, eq).trim()] = piece.slice(eq + 1).trim();
  }
  return out;
}

/** Integer from a JSON number or a numeric string; `undefined` when absent. */
export function optionalInt(
  input: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
): number | undefined {
  const raw = input[field];
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  const value =
    typeof raw === 'number' ? raw
    : typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw.trim())
    : NaN;
  if (!Number.isSafeInteger(value)) {
    throw new ValidationError(`Field '${field}' must be an integer.`, field);
  }
  if (value < min || value > max) {
    throw new ValidationError(
      `Field '${field}' must be between ${String(min)} and ${String(max)}.`,
      field,
    );
  }
  return value;
}

export function requiredInt(
  input: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
): number {
  const value = optionalInt(input, field, min, max);
  if (value === undefined) {
    throw new ValidationError(`Missing required field: '${field}'.`, field);
  }
  return value;
}

function truthy(value: unknown): boolean {
  return value === '1' || value === 1 || value === 'true' || value === true;
}

function num(config: Config, key: string, fallback = 0): number {
  const value = Number(config[key]);
  return Number.isFinite(value) ? value : fallback;
}

/** `YYYY-MM-DD HH:MM:SS` (UTC), the format of `last_read_time`. */
function formatDeviceTime(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 19).replace('T', ' ');
}

export class DeviceHardware {
  /** The mocked OMNIKEY reader (keys, OIDs, last card). */
  readonly hid = new HidReader();
  private readonly timers = new Set<() => void>();

  private readonly relayUntil = new Map<number, number>();
  private readonly relayClosedAt = new Map<number, number>();
  private readonly secBoxUntil = new Map<SecBoxId, number>();
  private readonly sensorOpen = new Map<number, boolean>();
  private readonly sensorSince = new Map<number, number>();
  private readonly gpioInput = new Map<number, number>();
  private readonly gpioNotified = new Map<number, number>();
  private screen: { message: string; timeoutMs: number; shownAt: number; source: string } | null =
    null;
  private buzzerUntil = 0;
  private buzzerCalls: { frequency: number; duty_cycle: number; timeout: number; at: number }[] = [];
  private buzzerTotal = 0;
  private ledRefreshes = 0;
  private alarm = { active: false, cause: 0 };
  private rfidModule: string;
  private internetReachable = true;
  private readonly schedule: Schedule;

  constructor(private readonly deps: DeviceHardwareDeps) {
    this.schedule = deps.schedule ?? defaultSchedule;
    this.rfidModule = deps.deviceModel === 'idface-max' ? 'HID' : 'mifare';
  }

  // --- time / settling ------------------------------------------------------

  /** Resolve when every notification started so far has been dispatched (tests). */
  async flush(): Promise<void> {
    await this.deps.notifier.flush();
  }

  /** Apply every elapsed relay timeout and door-left-open rule up to the clock's now. */
  async settle(): Promise<void> {
    const general = await this.deps.config.get('general');
    const now = this.deps.now();
    for (const [id, until] of [...this.relayUntil]) {
      if (until <= now) {
        const before = this.effectiveOpen(id, general);
        this.relayUntil.delete(id);
        this.relayClosedAt.set(id, until);
        this.notifyIfChanged(id, general, before);
      }
    }
    for (const [id, until] of [...this.secBoxUntil]) {
      if (until <= now) {
        this.secBoxUntil.delete(id);
        this.emitSecBox(id, false);
      }
    }
    await this.evaluateDoorOpenAlarm(general, now);
  }

  /** Real-time `settle` (sends the closing notification); a stopped app must not crash it. */
  private settleLater(ms: number): void {
    const cancel = this.schedule(() => {
      this.timers.delete(cancel);
      this.settle()
        .then(() => {
          this.rearm();
        })
        .catch(() => undefined);
    }, ms);
    this.timers.add(cancel);
  }

  /**
   * The device clock can move backwards (`set_system_time`) after a timer was
   * armed: when something is still open once a timer fires, arm another for the
   * time that is really left so the closing notification is not lost.
   */
  private rearm(): void {
    const untils = [...this.relayUntil.values(), ...this.secBoxUntil.values()];
    if (untils.length > 0) {
      this.settleLater(Math.min(...untils) - this.deps.now() + 1);
    }
  }

  /** Cancel every pending real-time timer (app shutdown). */
  dispose(): void {
    for (const cancel of this.timers) {
      cancel();
    }
    this.timers.clear();
  }

  /** A reboot drops the relays: doors close and their timers go away, silently. */
  onReboot(): void {
    this.dispose();
    this.relayUntil.clear();
    this.relayClosedAt.clear();
    this.secBoxUntil.clear();
  }

  /** Factory reset: every piece of mocked hardware state returns to its power-on value. */
  reset(): void {
    this.onReboot();
    this.sensorOpen.clear();
    this.sensorSince.clear();
    this.gpioInput.clear();
    this.gpioNotified.clear();
    this.screen = null;
    this.buzzerUntil = 0;
    this.buzzerCalls = [];
    this.buzzerTotal = 0;
    this.ledRefreshes = 0;
    this.alarm = { active: false, cause: 0 };
    this.rfidModule = this.deps.deviceModel === 'idface-max' ? 'HID' : 'mifare';
    this.internetReachable = true;
    this.hid.clear();
  }

  /** Relay engaged (callers `settle()` first, so elapsed timeouts are already gone). */
  private relayOpen(id: number): boolean {
    return this.relayUntil.has(id);
  }

  /** What the door reports: the sensor when it is enabled, else the relay. */
  private effectiveOpen(id: number, general: Config): boolean {
    return truthy(general[`door_sensor${String(id)}_enabled`]) ?
        (this.sensorOpen.get(id) ?? false)
      : this.relayOpen(id);
  }

  private notifyIfChanged(id: number, general: Config, before: boolean): void {
    const after = this.effectiveOpen(id, general);
    if (after !== before) {
      this.emitDoor(id, after);
    }
  }

  // --- doors ----------------------------------------------------------------

  private enabledDoors(general: Config): number[] {
    const ids: number[] = [];
    for (let id = 1; id <= MAX_DOORS; id += 1) {
      if (truthy(general[`relay${String(id)}_enabled`])) {
        ids.push(id);
      }
    }
    return ids;
  }

  private async secBoxRows(): Promise<{ id: SecBoxId; row: Record<string, unknown> }[]> {
    const rows = await this.deps.objects.load('sec_boxs');
    return rows.flatMap((row) => {
      const id = parseSecBoxId(String(row.id));
      return id !== undefined && row.enabled !== '0' && row.enabled !== 'false' ? [{ id, row }] : [];
    });
  }

  /**
   * The SecBox every device ships with (id 65793, the fixed hardware id) is usable
   * until the integrator creates or edits its row; a stored row (even a disabled one) wins.
   */
  private async isImplicitSecBox(id: SecBoxId): Promise<boolean> {
    return id === DEFAULT_SEC_BOX_ID && (await this.deps.objects.load('sec_boxs', { id: String(id) })).length === 0;
  }

  /** `doors_state.fcgi`; `null` when the device has neither relays nor SecBoxes. */
  async doorsState(): Promise<{
    doors?: { id: number; open: boolean }[];
    sec_boxes?: { id: SecBoxId; open: boolean }[];
  } | null> {
    await this.settle();
    const general = await this.deps.config.get('general');
    const doors = this.enabledDoors(general).map((id) => ({
      id,
      open: this.effectiveOpen(id, general),
    }));
    const secBoxes = (await this.secBoxRows()).map(({ id }) => ({
      id,
      open: this.secBoxUntil.has(id),
    }));
    if (doors.length === 0 && secBoxes.length === 0) {
      return null;
    }
    const out: { doors?: typeof doors; sec_boxes?: typeof secBoxes } = {};
    if (doors.length > 0) {
      out.doors = doors;
    }
    if (secBoxes.length > 0) {
      out.sec_boxes = secBoxes;
    }
    return out;
  }

  /**
   * `execute_actions.fcgi`. Every action is validated before any is applied.
   * `log: false` is used by `remote_user_authorization`, which writes its own
   * access log. Returns the interlock verdict when network interlocking is
   * configured (the docs: no body otherwise).
   */
  async executeActions(
    actions: unknown,
    options: { log?: boolean; userId?: number; portalId?: number } = {},
  ): Promise<{ actions?: { action: string; status: 'allowed' | 'denied' }[] }> {
    if (!Array.isArray(actions) || actions.length === 0) {
      throw new ValidationError("Field 'actions' must be a non-empty array.", 'actions');
    }
    const general = await this.deps.config.get('general');
    const doors = this.enabledDoors(general);
    const secBoxes = await this.secBoxRows();

    const parsed: ParsedAction[] = [];
    for (const raw of actions as unknown[]) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ValidationError('Each action must be an object with action and parameters.', 'actions');
      }
      const { action, parameters } = raw as Record<string, unknown>;
      if (typeof action !== 'string') {
        throw new ValidationError("Each action needs a string 'action'.", 'action');
      }
      if (parameters !== undefined && typeof parameters !== 'string') {
        throw new ValidationError("Action 'parameters' must be a string.", 'parameters');
      }
      const params = parseActionParameters(parameters ?? '');
      switch (action) {
        case 'door': {
          const id = requiredInt(params, 'door', 1, MAX_DOORS);
          if (!doors.includes(id)) {
            throw new ValidationError(`Door ${String(id)} is not available (relay disabled).`, 'door');
          }
          parsed.push({ kind: 'door', id, reason: optionalReason(params) });
          break;
        }
        case 'sec_box': {
          if (params.id === undefined || params.id === '') {
            throw new ValidationError("Missing required field: 'id'.", 'id');
          }
          const id = parseSecBoxId(params.id);
          if (id === undefined) {
            throw new ValidationError("Field 'id' must be a positive 64-bit integer.", 'id');
          }
          if (!secBoxes.some((box) => box.id === id) && !(await this.isImplicitSecBox(id))) {
            throw new ValidationError(`SecBox ${String(id)} not found.`, 'id');
          }
          parsed.push({ kind: 'sec_box', id, reason: optionalReason(params) });
          break;
        }
        case 'catra':
        case 'open_collector':
          throw new ValidationError(
            `Action '${action}' is turnstile-only and is not supported by the iDFace / iDFace Max.`,
            'action',
          );
        default:
          throw new ValidationError(`Unknown action '${action}'.`, 'action');
      }
    }

    for (const action of parsed) {
      if (action.kind === 'door') {
        await this.openRelay(Number(action.id), num(general, `relay${String(action.id)}_timeout`, 3000), general);
      } else {
        const row = secBoxes.find((box) => box.id === action.id)?.row;
        const wasOpen = this.secBoxUntil.has(action.id);
        this.secBoxUntil.set(action.id, this.deps.now() + num(row ?? {}, 'relay_timeout', 3000));
        if (!wasOpen) {
          this.emitSecBox(action.id, true);
        }
        this.settleLater(num(row ?? {}, 'relay_timeout', 3000) + 1);
      }
      if (options.log !== false) {
        await this.deps.accessLogs.appendAccessLog({
          event: String(REASON_EVENT[action.reason]),
          device_id: String(this.deps.identity.deviceId),
          user_id: String(options.userId ?? 0),
          portal_id: String(options.portalId ?? 1),
        });
      }
    }

    // Network interlocking (the docs): the device answers allowed/denied per
    // SecBox action. The emulator has no remote door state, so it always allows.
    const interlock = (await this.deps.objects.load('network_interlocking_rules')).some((rule) =>
      truthy(rule.enabled),
    );
    if (interlock && parsed.some((a) => a.kind === 'sec_box')) {
      return {
        actions: parsed
          .filter((a) => a.kind === 'sec_box')
          .map(() => ({ action: 'sec_box', status: 'allowed' as const })),
      };
    }
    return {};
  }

  private async openRelay(id: number, timeoutMs: number, general: Config): Promise<void> {
    await this.settle();
    const before = this.effectiveOpen(id, general);
    this.relayUntil.set(id, this.deps.now() + timeoutMs);
    this.settleLater(timeoutMs + 1);
    this.notifyIfChanged(id, general, before);
  }

  /** Control panel: move a door sensor (`open` = the door physically opened). */
  async setDoorSensor(door: number, open: boolean): Promise<void> {
    if (!Number.isInteger(door) || door < 1 || door > MAX_DOORS) {
      throw new ValidationError(`Field 'door' must be between 1 and ${String(MAX_DOORS)}.`, 'door');
    }
    await this.settle();
    const general = await this.deps.config.get('general');
    const alarmCfg = await this.deps.config.get('alarm');
    const before = this.effectiveOpen(door, general);
    const now = this.deps.now();
    const wasOpen = this.sensorOpen.get(door) ?? false;
    this.sensorOpen.set(door, open);
    if (open && !wasOpen) {
      this.sensorSince.set(door, now);
      if (this.relayOpen(door)) {
        // relayN_auto_close: the relay closes as soon as the door opens.
        if (truthy(general[`relay${String(door)}_auto_close`])) {
          this.relayUntil.delete(door);
          this.relayClosedAt.set(door, now);
        }
      } else if (truthy(alarmCfg.door_sensor_enabled) && truthy(alarmCfg.forced_access_enabled)) {
        await this.raiseAlarm(ALARM_CAUSES.doorForced, { doorId: door });
      }
      this.settleLater(num(alarmCfg, 'door_sensor_delay', 5) + 1);
    }
    if (!open) {
      this.sensorSince.delete(door);
    }
    this.notifyIfChanged(door, general, before);
  }

  /** Door left open past the alarm delay -> cause 6. */
  private async evaluateDoorOpenAlarm(general: Config, now: number): Promise<void> {
    if (this.alarm.active) {
      return;
    }
    const alarmCfg = await this.deps.config.get('alarm');
    if (!truthy(alarmCfg.door_sensor_enabled)) {
      return;
    }
    const delay = num(alarmCfg, 'door_sensor_delay', 5);
    for (const [id, since] of this.sensorSince) {
      if (this.relayOpen(id) || !truthy(general[`door_sensor${String(id)}_enabled`])) {
        continue;
      }
      const quietSince = Math.max(since, this.relayClosedAt.get(id) ?? 0);
      if (now - quietSince >= delay) {
        await this.raiseAlarm(ALARM_CAUSES.doorOpen, { doorId: id });
        return;
      }
    }
  }

  // --- GPIO -----------------------------------------------------------------

  private gpioTable(general: Config): GpioDef[] {
    const isMax = this.deps.deviceModel === 'idface-max';
    const table: GpioDef[] = [
      { index: 0, name: 'tamper', role: 'tamper', input: true, idle: 1, enabled: true },
    ];
    if (isMax) {
      for (const n of [1, 2, 3]) {
        const mode = num(general, `gpio_ext${String(n)}_mode`);
        table.push({
          index: n,
          name: `gpio_ext${String(n)}`,
          role: 'gpio_ext',
          input: true,
          idle: num(general, `gpio_ext${String(n)}_idle`),
          extId: n,
          enabled: mode !== 0,
        });
      }
    } else {
      table.push({ index: 1, name: 'sip_button', role: 'generic', input: true, idle: 1, enabled: true });
    }
    for (let id = 1; id <= MAX_DOORS; id += 1) {
      if (id === 1 || truthy(general[`relay${String(id)}_enabled`])) {
        table.push({
          index: 3 + id,
          name: `relay${String(id)}`,
          role: 'relay',
          input: false,
          idle: 0,
          enabled: truthy(general[`relay${String(id)}_enabled`]),
        });
      }
    }
    table.push({ index: 8, name: 'speaker', role: 'speaker', input: false, idle: 0, enabled: true });
    return table;
  }

  private gpioValue(def: GpioDef): number {
    if (def.role === 'relay') {
      return this.relayOpen(def.index - 3) ? 1 : 0;
    }
    if (def.role === 'speaker') {
      return this.buzzerUntil > this.deps.now() ? 1 : 0;
    }
    return this.gpioInput.get(def.index) ?? def.idle;
  }

  /** `gpio_state.fcgi`. */
  async gpioState(pin: number): Promise<Record<string, unknown>> {
    await this.settle();
    const general = await this.deps.config.get('general');
    const def = this.gpioTable(general).find((g) => g.index === pin);
    if (def === undefined) {
      throw new ValidationError(`Invalid GPIO: ${String(pin)}`, 'gpio');
    }
    return {
      enabled: def.enabled ? 1 : 0,
      in: def.input ? 1 : 0,
      pin: def.name,
      idle: def.idle,
      pullup: def.input ? 1 : 0,
      value: this.gpioValue(def),
      notify: def.input ? 1 : 0,
      notified: this.gpioNotified.get(def.index) ?? 0,
    };
  }

  /** `io_state.fcgi`. */
  async ioState(): Promise<Record<string, unknown>> {
    await this.settle();
    const general = await this.deps.config.get('general');
    const gpios = this.gpioTable(general).map((def) => {
      const base: Record<string, unknown> = { index: def.index, role: def.role };
      if (def.role === 'gpio_ext') {
        base.ext_id = def.extId;
        base.mode = num(general, `gpio_ext${String(def.extId)}_mode`);
        base.activation_mode = 1;
        base.debounce_ms = 50;
      }
      base.enabled = def.enabled;
      base.available = def.enabled;
      if (def.enabled) {
        const value = this.gpioValue(def);
        base.in = def.input;
        base.value = value;
        base.idle = def.idle;
        base.active = value !== def.idle;
        base.notify = def.input;
        base.notified = this.gpioNotified.get(def.index) ?? 0;
      }
      return base;
    });

    const relays: Record<string, unknown>[] = [];
    for (let id = 1; id <= MAX_DOORS; id += 1) {
      const enabled = truthy(general[`relay${String(id)}_enabled`]);
      if (id === 1 || enabled) {
        relays.push({
          id,
          gpio: 3 + id,
          enabled,
          timeout_ms: num(general, `relay${String(id)}_timeout`, 3000),
          auto_close: truthy(general[`relay${String(id)}_auto_close`]),
          output_mode: num(general, 'relay_out_mode'),
          available: enabled,
          ...(enabled ? { active: this.relayOpen(id) } : {}),
        });
      }
    }

    const secBoxes = (await this.secBoxRows()).map(({ id, row }) => {
      const sensorEnabled = truthy(row.door_sensor_enabled);
      const idle = truthy(row.door_sensor_idle) ? 1 : 0;
      return {
        id,
        serial: String(id).padStart(10, '0'),
        version: '2.4.0',
        enabled: true,
        relay: this.secBoxUntil.has(id),
        rex: true,
        rex_active: false,
        door_sensor: idle === 1,
        door_sensor_enabled: sensorEnabled,
        door_sensor_idle: idle,
        door_sensor_active: false,
        open: this.secBoxUntil.has(id),
      };
    });
    return { gpios, relays, sec_boxes: secBoxes };
  }

  /** Control panel: set the level of an input GPIO (tamper, SIP button, expansion inputs). */
  async setGpioInput(index: number, value: number): Promise<Record<string, unknown>> {
    const general = await this.deps.config.get('general');
    const def = this.gpioTable(general).find((g) => g.index === index);
    if (def?.input !== true) {
      throw new ValidationError(`GPIO ${String(index)} is not an input.`, 'index');
    }
    if (value !== 0 && value !== 1) {
      throw new ValidationError("Field 'value' must be 0 or 1.", 'value');
    }
    const previous = this.gpioValue(def);
    this.gpioInput.set(index, value);
    if (previous !== value) {
      this.gpioNotified.set(index, (this.gpioNotified.get(index) ?? 0) + 1);
    }
    if (def.role === 'tamper' && value !== def.idle) {
      const alarmCfg = await this.deps.config.get('alarm');
      if (truthy(alarmCfg.device_violation_enabled)) {
        await this.raiseAlarm(ALARM_CAUSES.tamper, {});
      }
    }
    return this.gpioState(index);
  }

  /** `led_rgb_refresh.fcgi`: the LED configuration is "reloaded" (counted only). */
  ledRefresh(): void {
    this.ledRefreshes += 1;
  }

  // --- buzzer / screen ------------------------------------------------------

  /** `buzzer_buzz.fcgi`. */
  buzz(input: Record<string, unknown>): void {
    const frequency = requiredInt(input, 'frequency', 1, 100_000);
    const dutyCycle = requiredInt(input, 'duty_cycle', 0, 100);
    const timeout = requiredInt(input, 'timeout', 0, BUZZER_MAX_MS);
    const at = this.deps.now();
    this.buzzerUntil = at + timeout;
    this.buzzerTotal += 1;
    this.buzzerCalls.push({ frequency, duty_cycle: dutyCycle, timeout, at });
    if (this.buzzerCalls.length > BUZZER_HISTORY) {
      this.buzzerCalls.shift();
    }
  }

  /** `message_to_screen.fcgi`: an empty message clears the screen, timeout 0 keeps it up. */
  showMessage(input: Record<string, unknown>, source = 'message_to_screen'): void {
    const message = input.message;
    if (typeof message !== 'string') {
      throw new ValidationError("Field 'message' must be a string.", 'message');
    }
    const timeoutMs = optionalInt(input, 'timeout', 0, 24 * 3600 * 1000) ?? 0;
    this.screen = { message, timeoutMs, shownAt: this.deps.now(), source };
  }

  private visibleMessage(): string {
    const s = this.screen;
    if (s === null || s.message === '') {
      return '';
    }
    return s.timeoutMs > 0 && this.deps.now() >= s.shownAt + s.timeoutMs ? '' : s.message;
  }

  // --- remote authorization -------------------------------------------------

  /**
   * `remote_user_authorization.fcgi`: records the access with the given event,
   * shows the user's name and runs the actions. (There is no pending
   * identification to complete: the emulator has no identification flow.)
   */
  async remoteUserAuthorization(input: Record<string, unknown>): Promise<void> {
    const event = requiredInt(input, 'event', 1, MAX_REMOTE_EVENT);
    const userId = optionalInt(input, 'user_id', 0, Number.MAX_SAFE_INTEGER) ?? 0;
    const portalId = optionalInt(input, 'portal_id', 0, Number.MAX_SAFE_INTEGER) ?? 1;
    const userName = input.user_name;
    if (userName !== undefined && typeof userName !== 'string') {
      throw new ValidationError("Field 'user_name' must be a string.", 'user_name');
    }
    if (input.user_image !== undefined && typeof input.user_image !== 'boolean') {
      throw new ValidationError("Field 'user_image' must be a boolean.", 'user_image');
    }
    if (input.actions !== undefined && !Array.isArray(input.actions)) {
      throw new ValidationError("Field 'actions' must be an array.", 'actions');
    }

    if (Array.isArray(input.actions) && input.actions.length > 0) {
      await this.executeActions(input.actions, { log: false });
    }
    const record = await this.deps.accessLogs.appendAccessLog({
      event: String(event),
      device_id: String(this.deps.identity.deviceId),
      user_id: String(userId),
      portal_id: String(portalId),
    });
    if (typeof userName === 'string' && userName !== '') {
      this.showMessage(
        { message: userName, timeout: AUTHORIZATION_MESSAGE_MS },
        'remote_user_authorization',
      );
    }
    // The `dao` for the new access log is reported by the object store itself.
    this.deps.notifier.accessPhoto(record);
  }

  // --- alarm ----------------------------------------------------------------

  /** `alarm_status.fcgi` status query. */
  async alarmStatus(): Promise<{ active: boolean; cause: number }> {
    await this.settle();
    return { ...this.alarm };
  }

  /** `alarm_status.fcgi` with `stop`: silence the alarm (writes the "deactivated" log). */
  async stopAlarm(): Promise<void> {
    await this.settle();
    if (!this.alarm.active) {
      return;
    }
    const cause = this.alarm.cause;
    await this.writeAlarmLog(2, cause, {});
    this.alarm = { active: false, cause: 0 };
  }

  /**
   * Control panel: raise the alarm with `cause`, as the matching sensor would.
   * Honours the alarm configuration (`alarm.*_enabled`, enabled `alarm_zones`
   * for causes 1-5); an alarm that is already active is kept.
   */
  async triggerAlarm(
    cause: number,
    options: { userId?: number; doorId?: number; accessLogId?: number } = {},
  ): Promise<{ triggered: boolean; reason?: string }> {
    if (!Number.isInteger(cause) || cause < 1 || cause > ALARM_CAUSES.panicPin) {
      throw new ValidationError(
        `Field 'cause' must be an integer between 1 and ${String(ALARM_CAUSES.panicPin)}.`,
        'cause',
      );
    }
    await this.settle();
    const alarmCfg = await this.deps.config.get('alarm');
    const gate: Record<number, string> = {
      6: 'door_sensor_enabled',
      7: 'forced_access_enabled',
      8: 'panic_finger_enabled',
      9: 'device_violation_enabled',
      10: 'panic_card_enabled',
      11: 'panic_password_enabled',
      12: 'panic_pin_enabled',
    };
    if (cause <= 5) {
      const zones = await this.deps.objects.load('alarm_zones', { zone: String(cause) });
      if (!zones.some((z) => truthy(z.enabled))) {
        return { triggered: false, reason: `Alarm zone ${String(cause)} is not enabled.` };
      }
    } else if (!truthy(alarmCfg[gate[cause] as string])) {
      return { triggered: false, reason: `alarm.${gate[cause] as string} is disabled.` };
    }
    if (this.alarm.active) {
      return { triggered: false, reason: 'An alarm is already active.' };
    }
    await this.raiseAlarm(cause, options);
    return { triggered: true };
  }

  private async raiseAlarm(
    cause: number,
    options: { userId?: number; doorId?: number; accessLogId?: number },
  ): Promise<void> {
    if (this.alarm.active) {
      return;
    }
    await this.writeAlarmLog(1, cause, options);
    this.alarm = { active: true, cause };
  }

  /** `alarm_logs.event`: 1 = alarm activated, 2 = alarm deactivated. */
  private async writeAlarmLog(
    event: 1 | 2,
    cause: number,
    options: { userId?: number; doorId?: number; accessLogId?: number },
  ): Promise<void> {
    await this.deps.objects.create('alarm_logs', [
      {
        event,
        cause,
        user_id: options.userId ?? 0,
        time: Math.floor(this.deps.now() / 1000),
        access_log_id: options.accessLogId ?? 0,
        door_id: options.doorId ?? 0,
      },
    ]);
  }

  // --- RFID / cards / diagnostics flags -------------------------------------

  rfidModuleType(): string {
    return this.rfidModule;
  }

  setRfidModule(module: unknown): void {
    if (module !== 'mifare' && module !== 'ASK' && module !== 'HID') {
      throw new ValidationError("Field 'module' must be one of: mifare, ASK, HID.", 'module');
    }
    this.rfidModule = module;
  }

  /** Control panel: a Wiegand card was read; fills in the diagnostic fields. */
  presentWiegandCard(input: Record<string, unknown>): void {
    if (typeof input.card_read_value === 'string' && input.card_read_value.length > 256) {
      throw new ValidationError("Field 'card_read_value' must be at most 256 characters.", 'card_read_value');
    }
    const bits = optionalInt(input, 'card_read_num_bits', 1, 128) ?? 26;
    const facility = optionalInt(input, 'facility_code', 0, 0xffff) ?? 10;
    const cardNumber = optionalInt(input, 'card_number', 0, 0xffffffff) ?? 12345;
    const hex =
      typeof input.card_read_value === 'string' && input.card_read_value !== '' ?
        input.card_read_value
      : (facility * 65536 + (cardNumber & 0xffff)).toString(16).toUpperCase().padStart(8, '0');
    this.hid.presentWiegand({
      card_read_value: hex,
      card_read_num_bits: bits,
      facility_code: String(facility),
      card_number: String(cardNumber),
      parities: optionalInt(input, 'parities', 0, 3) ?? 0,
      last_read_time: formatDeviceTime(this.deps.now()),
    });
  }

  connectionReachable(): boolean {
    return this.internetReachable;
  }

  setConnectionReachable(value: unknown): void {
    if (typeof value !== 'boolean') {
      throw new ValidationError("Field 'connection_result' must be a boolean.", 'connection_result');
    }
    this.internetReachable = value;
  }

  // --- snapshot (control panel / Debug Console) -----------------------------

  async snapshot(): Promise<Record<string, unknown>> {
    await this.settle();
    const general = await this.deps.config.get('general');
    const now = this.deps.now();
    return {
      doors: this.enabledDoors(general).map((id) => ({
        id,
        open: this.effectiveOpen(id, general),
        relay_open: this.relayOpen(id),
        sensor_open: this.sensorOpen.get(id) ?? false,
        closes_at: this.relayUntil.get(id) ?? null,
      })),
      sec_boxes: (await this.secBoxRows()).map(({ id }) => ({ id, open: this.secBoxUntil.has(id) })),
      gpios: this.gpioTable(general).map((def) => ({
        index: def.index,
        name: def.name,
        value: this.gpioValue(def),
        idle: def.idle,
      })),
      screen: {
        message: this.visibleMessage(),
        last_message: this.screen?.message ?? null,
        source: this.screen?.source ?? null,
        shown_at: this.screen?.shownAt ?? null,
        timeout: this.screen?.timeoutMs ?? null,
      },
      buzzer: {
        active: this.buzzerUntil > now,
        total_calls: this.buzzerTotal,
        last: this.buzzerCalls[this.buzzerCalls.length - 1] ?? null,
        recent: [...this.buzzerCalls],
      },
      led_refreshes: this.ledRefreshes,
      alarm: { ...this.alarm },
      rfid_module: this.rfidModule,
      hid_last_card: this.hid.lastHidCard(),
      wiegand_last_read: this.hid.lastWiegand(),
      hid_keys: this.hid.keySlots(),
      connection_result: this.internetReachable,
    };
  }

  // --- notifications ----------------------------------------------------------

  private emitSecBox(id: SecBoxId, open: boolean): void {
    this.deps.notifier.secbox(id, open, async () => {
      const { ids } = await this.deps.objects.create('access_events', [
        {
          event: 'secbox',
          type: open ? 'OPEN' : 'CLOSE',
          identification: String(id),
          device_id: String(this.deps.identity.deviceId),
          timestamp: String(Math.floor(this.deps.now() / 1000)),
        },
      ]);
      return ids[0] === undefined ? undefined : Number(ids[0]);
    });
  }

  private emitDoor(id: number, open: boolean): void {
    // `access_event_id` (only sent when `monitor.inform_access_event_id` is 1): the
    // access event of this open/close is recorded in `access_events` on demand.
    this.deps.notifier.door(id, open, async () => {
      const { ids } = await this.deps.objects.create('access_events', [
        {
          event: 'door',
          type: open ? 'OPEN' : 'CLOSE',
          identification: String(id),
          device_id: String(this.deps.identity.deviceId),
          timestamp: String(Math.floor(this.deps.now() / 1000)),
        },
      ]);
      return ids[0] === undefined ? undefined : Number(ids[0]);
    });
  }
}

function optionalReason(params: Record<string, string>): number {
  return optionalInt(params, 'reason', 0, 3) ?? 0;
}

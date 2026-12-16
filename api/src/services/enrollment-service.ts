/**
 * EnrollmentService — remote enrollment (`remote_enroll.fcgi`,
 * `cancel_remote_enroll.fcgi`, `enroller_state.fcgi`) over the mocked device.
 *
 * The device has no camera or card reader, so the physical capture is
 * completed from the outside: the control panel (`POST /api/enrollment/complete`)
 * injects what the person would have presented (a photo, a card number, a PIN,
 * a password) while the enrollment is pending. Until then the enroller state
 * is visible through `enroller_state`, a `sync` request stays open, and the
 * enrollment times out ({@link ENROLL_TIMEOUT_MS}) like the real one.
 *
 * What a completed enrollment does follows the docs:
 *   - `save: true` stores the credential on the user (face photo + template,
 *     card, PIN, password); nothing is notified.
 *   - `save: false`, `sync: false`: the result goes to the Monitor
 *     (`user_image` / `face_template`, `card`, `pin`, `password`).
 *   - `sync: true`: the result is the response of the `remote_enroll` request.
 * A failed enrollment (`FACE_EXISTS`, `CARD_EXISTS`, `PIN_EXISTS`, ...) is
 * reported in the `enroller_state` (`last_enroll`, `last_enroll_error`) and, for
 * `sync`, in the response.
 */
import type { DeviceIdentityView } from './device-identity.js';
import { ValidationError } from '../repositories/errors.js';
import { NotFoundError } from '../routes/errors.js';
import type { ObjectStore } from '../repositories/object-store.js';
import type { UserRepository } from '../repositories/user-repository.js';
import type { DeviceModel } from '../shared/index.js';
import type { ConfigService } from './config-service.js';
import { deriveFaceTemplate } from './face-template.js';
import type { FaceService } from './face-service.js';
import { optionalInt } from './device-hardware.js';
import type { Schedule } from './device-hardware.js';
import { hashPassword } from './password-hash.js';
import type { MonitorNotifier } from './monitor-notifier.js';

/** How long a pending enrollment waits for its capture (the docs give none; mock). */
export const ENROLL_TIMEOUT_MS = 30_000;

export const ENROLL_TYPES = ['card', 'face', 'biometry', 'pin', 'password'] as const;
export type EnrollType = (typeof ENROLL_TYPES)[number];

/** `last_enroll_error` values (docs: "Estado do Enrollment"). */
export const ENROLL_ERRORS = [
  'UNKNOWN',
  'USER_NONEXISTENT',
  'CARD_EXISTS',
  'DIFFERENT_FINGERPRINTS',
  'FACE_EXISTS',
  'PIN_EXISTS',
  'TEMPLATE_EXISTS',
  'TEMPLATE_LIMIT_REACHED',
  'REMOTE_TIMEOUT',
  'REMOTE_COULD_NOT_CONNECT',
  'REMOTE_SERVER_ERROR',
  'TIMEOUT',
  'CANCELLED',
] as const;
export type EnrollError = (typeof ENROLL_ERRORS)[number];

const STATE_OF: Readonly<Record<Exclude<EnrollType, 'biometry'>, string>> = {
  card: 'ENROLL_CARD_STATE',
  face: 'ENROLL_FACE_STATE',
  pin: 'ENROLL_PIN_STATE',
  password: 'ENROLL_PASSWORD_STATE',
};

export interface EnrollerState {
  enroller_state: string;
  biometry_state: string;
  last_enroll: boolean;
  last_enroll_error: EnrollError;
}

/** What the control panel injects. */
export interface Capture {
  /** Face: the captured photo (JPEG / PNG bytes). */
  image?: Buffer;
  /** Card number, PIN or password. */
  value?: string | number;
  /** Card: bits read (default 26). */
  numBits?: number;
  /** Make the enrollment fail with this error instead. */
  error?: EnrollError;
}

interface Pending {
  type: Exclude<EnrollType, 'biometry'>;
  userId: number | undefined;
  save: boolean;
  sync: boolean;
  message: string;
  cancelTimer: () => void;
  settle: (response: Record<string, unknown>) => void;
}

export interface EnrollmentDeps {
  notifier: Pick<MonitorNotifier, 'enrollment'>;
  /** An asynchronous face enrollment produced a template (online mode reports it). */
  onFaceTemplate?: (userId: number, template: string) => void;
  /** Online mode: the photo of an asynchronous face enrollment (`face_create.fcgi`). */
  onFaceImage?: (userId: number, imageBase64: string) => void;
  config: Pick<ConfigService, 'get'>;
  face: Pick<FaceService, 'analyze' | 'storePhoto' | 'isFull'>;
  users: Pick<UserRepository, 'existingIds'>;
  store: Pick<ObjectStore, 'load' | 'create' | 'modify'>;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  deviceModel: DeviceModel;
  schedule: Schedule;
  /** The photo the camera takes when an `auto` face enrollment captures by itself (a JPEG). */
  autoCapture?: () => Buffer;
}

export class EnrollmentService {
  private pending: Pending | null = null;
  private lastEnroll = false;
  private lastError: EnrollError = 'UNKNOWN';

  constructor(private readonly deps: EnrollmentDeps) {}

  // --- state ------------------------------------------------------------------

  /** `enroller_state.fcgi`. */
  state(): EnrollerState {
    return {
      enroller_state: this.pending === null ? 'NORMAL_STATE' : STATE_OF[this.pending.type],
      biometry_state: 'NOT_ENROLLING',
      last_enroll: this.lastEnroll,
      last_enroll_error: this.lastError,
    };
  }

  /** What the control panel shows: the pending enrollment, if any. */
  pendingInfo(): { type: string; user_id: number | null; save: boolean; sync: boolean; message: string } | null {
    const p = this.pending;
    return p === null ?
        null
      : { type: p.type, user_id: p.userId ?? null, save: p.save, sync: p.sync, message: p.message };
  }

  // --- remote_enroll ----------------------------------------------------------

  private flag(input: Record<string, unknown>, field: string): boolean {
    const value = input[field];
    if (value === undefined) {
      return false;
    }
    if (typeof value !== 'boolean') {
      throw new ValidationError(`Field '${field}' must be a boolean.`, field);
    }
    return value;
  }

  private response(userId: number | undefined, extra: Record<string, unknown>): Record<string, unknown> {
    return { user_id: userId ?? 0, device_id: this.deps.identity.deviceId, ...extra };
  }

  /**
   * `remote_enroll.fcgi`. Resolves at once for an asynchronous enrollment (`{}`)
   * and when the enrollment ends for a synchronous one.
   */
  async start(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const type = input.type;
    if (typeof type !== 'string' || !(ENROLL_TYPES as readonly string[]).includes(type)) {
      throw new ValidationError(`Field 'type' must be one of: ${ENROLL_TYPES.join(', ')}.`, 'type');
    }
    if (type === 'biometry') {
      throw new ValidationError(
        `Fingerprint enrollment is not available on the ${this.deps.deviceModel === 'idface-max' ? 'iDFace Max' : 'iDFace'} (no fingerprint reader).`,
        'type',
      );
    }
    const save = this.flag(input, 'save');
    const sync = this.flag(input, 'sync');
    const userId = optionalInt(input, 'user_id', 0, Number.MAX_SAFE_INTEGER);
    if (input.message !== undefined && typeof input.message !== 'string') {
      throw new ValidationError("Field 'message' must be a string.", 'message');
    }
    if (save && userId === undefined) {
      throw new ValidationError("Field 'user_id' is required when 'save' is true.", 'user_id');
    }
    if (this.pending !== null) {
      throw new ValidationError('A remote enrollment is already in progress.', 'type');
    }
    if (save && userId !== undefined && !(await this.deps.users.existingIds([userId])).has(userId)) {
      this.lastEnroll = false;
      this.lastError = 'USER_NONEXISTENT';
      return this.response(userId, { success: false, error: 'USER_NONEXISTENT' });
    }

    const kind = type as Pending['type'];
    const countdown = optionalInt(input, 'countdown', 0, 60);
    const autoDelayMs = kind === 'face' && input.auto === true ? (countdown ?? 5) * 1000 : null;
    return new Promise<Record<string, unknown>>((resolve) => {
      const cancelTimer = this.deps.schedule(() => {
        this.end('TIMEOUT');
      }, ENROLL_TIMEOUT_MS);
      this.pending = {
        type: kind,
        userId,
        save,
        sync,
        message: typeof input.message === 'string' ? input.message : '',
        cancelTimer,
        settle: (response) => {
          if (sync) {
            resolve(response);
          }
        },
      };
      if (!sync) {
        resolve({});
      }
      // `auto`: the device captures the face by itself once the countdown ends (#168).
      const current = this.pending;
      if (autoDelayMs !== null && this.deps.autoCapture !== undefined) {
        const capture = this.deps.autoCapture;
        const stopTimeout = cancelTimer;
        const cancelAuto = this.deps.schedule(() => {
          if (this.pending === current) {
            this.complete({ image: capture() }).catch(() => {
              this.end('UNKNOWN'); // the capture was unusable: the enrollment fails instead of hanging
            });
          }
        }, autoDelayMs);
        current.cancelTimer = () => {
          stopTimeout();
          cancelAuto();
        };
      }
    });
  }

  /** Finish the pending enrollment with a failure (cancel, timeout, injected error). */
  private end(error: EnrollError, extra: Record<string, unknown> = {}): void {
    const pending = this.pending;
    if (pending === null) {
      return;
    }
    this.pending = null;
    pending.cancelTimer();
    this.lastEnroll = false;
    this.lastError = error;
    pending.settle(this.response(pending.userId, { success: false, error, ...extra }));
  }

  /** `cancel_remote_enroll.fcgi`: no effect when nothing is pending. */
  cancel(): void {
    this.end('CANCELLED');
  }

  onReboot(): void {
    this.cancel();
  }

  reset(): void {
    this.cancel();
    this.lastEnroll = false;
    this.lastError = 'UNKNOWN';
  }

  /** App shutdown: nobody is left to answer a held `sync` request. */
  dispose(): void {
    this.cancel();
  }

  // --- the injected capture ----------------------------------------------------

  /**
   * Control panel: the person presents the credential. A capture the device
   * would not even accept (an unusable image, a malformed value) is rejected and
   * the enrollment stays pending.
   */
  async complete(capture: Capture): Promise<EnrollerState> {
    const pending = this.pending;
    if (pending === null) {
      throw new ValidationError('No remote enrollment is in progress.', 'type');
    }
    if (capture.error !== undefined) {
      this.end(capture.error);
      return this.state();
    }
    if (pending.save && pending.userId !== undefined) {
      // The user may have been deleted since the enrollment started.
      if (!(await this.deps.users.existingIds([pending.userId])).has(pending.userId)) {
        if (this.pending === pending) {
          this.end('USER_NONEXISTENT');
        }
        return this.state();
      }
    }
    let outcome: Outcome;
    try {
      outcome =
        pending.type === 'face' ? await this.captureFace(pending, capture)
        : pending.type === 'card' ? await this.captureCard(pending, capture)
        : pending.type === 'pin' ? await this.capturePin(pending, capture)
        : await this.capturePassword(pending, capture);
    } catch (error) {
      if (error instanceof NotFoundError && this.pending === pending) {
        this.end('USER_NONEXISTENT'); // deleted while the capture was being stored
        return this.state();
      }
      throw error;
    }
    if (this.pending !== pending) {
      return this.state(); // cancelled / timed out while the capture was being checked
    }
    if ('error' in outcome) {
      this.end(outcome.error, outcome.extra);
      return this.state();
    }
    this.pending = null;
    pending.cancelTimer();
    this.lastEnroll = true;
    this.lastError = 'UNKNOWN';
    if (!pending.save && !pending.sync) {
      this.deps.notifier.enrollment(outcome.notification);
    }
    if (!pending.sync && outcome.notification.kind === 'face_template') {
      this.deps.onFaceTemplate?.(outcome.notification.user_id, outcome.notification.face_template);
    }
    if (!pending.sync && outcome.notification.kind === 'user_image') {
      this.deps.onFaceImage?.(outcome.notification.user_id, outcome.notification.user_image);
    }
    pending.settle(this.response(pending.userId, { success: true, ...outcome.response }));
    return this.state();
  }

  private requireValue(capture: Capture, what: string): string {
    if (capture.value === undefined || String(capture.value) === '') {
      throw new ValidationError(`The capture needs a '${what}'.`, 'value');
    }
    return String(capture.value);
  }

  private async captureFace(pending: Pending, capture: Capture): Promise<Outcome> {
    if (capture.image === undefined) {
      throw new ValidationError("A face capture needs an 'image'.", 'image');
    }
    const analysis = await this.deps.face.analyze(capture.image, {
      match: true,
      exceptUser: pending.save ? pending.userId : undefined,
    });
    if (!analysis.success) {
      const first = analysis.errors?.[0];
      if (first?.code === 1) {
        throw new ValidationError(first.message, 'image');
      }
      if (first?.code === 3 && analysis.info !== undefined) {
        return {
          error: 'FACE_EXISTS',
          extra: {
            info: {
              match_user_id: analysis.info.match_user_id,
              match_confidence: analysis.info.match_score,
            },
          },
        };
      }
      return { error: 'UNKNOWN', extra: {} };
    }
    if (pending.save && pending.userId !== undefined && this.deps.face.isFull(pending.userId)) {
      // The licence limit applies to a remote enrolment as it does to user_set_image.
      return { error: 'TEMPLATE_LIMIT_REACHED', extra: {} };
    }
    if (pending.save && pending.userId !== undefined && analysis.mime !== undefined) {
      await this.deps.face.storePhoto(pending.userId, capture.image, analysis.mime);
    }
    const asTemplate = await this.wantsTemplate(pending);
    const template = deriveFaceTemplate(capture.image).toString('base64');
    const userId = pending.userId ?? 0;
    return {
      response: asTemplate ? { face_template: template } : { user_image: capture.image.toString('base64') },
      notification:
        (await this.flagOn('enroller', 'return_face_template')) ?
          { kind: 'face_template', user_id: userId, face_template: template }
        : { kind: 'user_image', user_id: userId, user_image: capture.image.toString('base64') },
    };
  }

  /** A synchronous answer carries the template when the device extracts face templates. */
  private async wantsTemplate(pending: Pending): Promise<boolean> {
    return pending.sync && (await this.flagOn('online_client', 'extract_face_template'));
  }

  private async flagOn(module: string, key: string): Promise<boolean> {
    const value = (await this.deps.config.get(module, [key]))[key];
    return value === 1 || value === '1';
  }

  private async captureCard(pending: Pending, capture: Capture): Promise<Outcome> {
    const raw = this.requireValue(capture, 'value');
    if (!/^\d{1,18}$/.test(raw)) {
      throw new ValidationError("The card 'value' must be an integer number.", 'value');
    }
    const numBits = capture.numBits ?? 26;
    if (pending.save && pending.userId !== undefined) {
      const owner = (await this.deps.store.load('cards', { value: raw }))[0];
      if (owner !== undefined && Number(owner.user_id) !== pending.userId) {
        return { error: 'CARD_EXISTS', extra: {} };
      }
      if (owner === undefined) {
        await this.deps.store.create('cards', [{ value: raw, user_id: String(pending.userId) }]);
      }
    }
    const value = Number(raw);
    return {
      response: { card_value: value, num_bits: numBits },
      notification: { kind: 'card', user_id: pending.userId ?? 0, value },
    };
  }

  private async capturePin(pending: Pending, capture: Capture): Promise<Outcome> {
    const value = this.requireValue(capture, 'value');
    if (!/^\d{1,16}$/.test(value)) {
      throw new ValidationError("The PIN 'value' must be 1 to 16 digits.", 'value');
    }
    if (pending.save && pending.userId !== undefined) {
      const same = (await this.deps.store.load('pins', { value }))[0];
      if (same !== undefined && Number(same.user_id) !== pending.userId) {
        return { error: 'PIN_EXISTS', extra: {} };
      }
      const own = (await this.deps.store.load('pins', { user_id: String(pending.userId) }))[0];
      if (own === undefined) {
        await this.deps.store.create('pins', [{ value, user_id: String(pending.userId), pin_type: 0 }]);
      } else if (own.value !== value) {
        await this.deps.store.modify('pins', { value }, { user_id: String(pending.userId) });
      }
    }
    return {
      response: { pin_value: value },
      notification: { kind: 'pin', user_id: pending.userId ?? 0, value },
    };
  }

  private async capturePassword(pending: Pending, capture: Capture): Promise<Outcome> {
    const value = this.requireValue(capture, 'value');
    if (pending.save && pending.userId !== undefined) {
      await this.deps.store.modify('users', { ...hashPassword(value) }, { id: pending.userId });
    }
    return {
      response: { password_value: value },
      notification: { kind: 'password', user_id: pending.userId ?? 0, value },
    };
  }
}

type Outcome =
  | { error: EnrollError; extra: Record<string, unknown> }
  | {
      response: Record<string, unknown>;
      notification: Parameters<MonitorNotifier['enrollment']>[0];
    };

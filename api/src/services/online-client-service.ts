/**
 * OnlineClientService — the device side of online mode (docs: "Modos de
 * operação", "Eventos de identificação online").
 *
 * Online is `general.online = 1`; the server is the `devices` row named by
 * `online_client.server_id`. `general.local_identification` picks the flavour:
 * Pro (`1`) sends `new_user_identified`, Enterprise (`0`) sends the credential
 * itself (`new_card`, `new_qrcode`, `new_pin`, `new_user_id_and_password`,
 * `new_face_template`). The server's `result` drives the screen, the doors and
 * the access log.
 *
 * With `online_client.contingency_enabled = 1`, `max_connection_attempts`
 * consecutive failures put the device in contingency: events stop going out and
 * a `device_is_alive.fcgi` every `alive_interval` ms brings it back.
 */
import type { DeviceIdentityView } from './device-identity.js';
import { createHash, randomUUID } from 'node:crypto';
import type { CameraService } from './camera-service.js';
import type { ConfigService } from './config-service.js';
import { jsonObject, serverUrl, type DeviceHttpFn, type DeviceHttpResponse } from './device-http.js';
import type { DeviceHardware, Schedule } from './device-hardware.js';
import { deriveFaceTemplate } from './face-template.js';
import { readImageInfo } from './image-utils.js';
import type { InterceptionLogger } from './interception-logger.js';
import type { MonitorNotifier } from './monitor-notifier.js';
import type { OperationModeService } from './operation-mode-service.js';
import { REDACTED } from './redaction.js';
import { ValidationError } from '../repositories/errors.js';
import { NotFoundError } from '../routes/errors.js';
import type { ObjectStore } from '../repositories/object-store.js';
import type { PhotoStorage } from '../repositories/photo-storage.js';
import type { UserRepository } from '../repositories/user-repository.js';
import type { DeviceModel } from '../shared/config-catalog.js';
import type { FirmwareLine } from '../shared/firmware-line.js';
import { ACCESS_EVENT, type PushFailureCategory } from '../shared/index.js';

/** The credential presented to the device. `user` is a local identification (Pro only). */
export const IDENTIFICATION_TYPES = [
  'user',
  'card',
  'qrcode',
  'pin',
  'user_password',
  'face',
] as const;
export type IdentificationType = (typeof IDENTIFICATION_TYPES)[number];

/** `result.event` of "Mensagem de Retorno": 1 … 18; 14 is "no response, do nothing". */
const MAX_RESULT_EVENT = 18;
const NO_ACTION_EVENT = 14;
/** `result.event` 4: identification pending (the second factor is still to come). */
const PENDING_EVENT = 4;
/** How long the server's `message` stays on screen. */
const MESSAGE_MS = 5_000;

const FORM = 'application/x-www-form-urlencoded';
const SECRET_FIELDS = new Set(['password', 'pin', 'pin_value']);

export type OnlineMode = 'pro' | 'enterprise' | 'contingency';

/** One request to the server, after its retries. */
export interface ServerExchange {
  endpoint: string;
  target: string | null;
  success: boolean;
  statusCode?: number;
  attempts: number;
  failureCategory?: PushFailureCategory;
}

export interface AppliedResult {
  event: number;
  message: string;
  actions: { action: string; parameters: string; status: 'executed' | 'rejected'; error?: string }[];
  access_log_id: number | null;
  user_image?: { fetched: boolean; bytes?: number };
  /** Event 4 (identification pending): what the server asks for next (`biometry`, `card`...). */
  next_event?: string;
}

export interface IdentificationOutcome extends Partial<ServerExchange> {
  mode: OnlineMode;
  success: boolean;
  /** The server's `result`, as received. */
  result?: Record<string, unknown>;
  applied?: AppliedResult;
  operation_mode: string;
}

export interface OnlineClientDeps {
  config: Pick<ConfigService, 'get'>;
  store: Pick<ObjectStore, 'load'>;
  users: Pick<UserRepository, 'appendAccessLog' | 'getAdmin'>;
  photos: Pick<PhotoStorage, 'read'>;
  camera: Pick<CameraService, 'accessPhoto'>;
  hardware: Pick<DeviceHardware, 'executeActions' | 'showMessage'>;
  notifier: Pick<MonitorNotifier, 'accessPhoto'>;
  operationMode: Pick<OperationModeService, 'setMode' | 'state'>;
  logger: Pick<InterceptionLogger, 'recordOutbound'>;
  http: DeviceHttpFn;
  schedule: Schedule;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  deviceModel: DeviceModel;
  /** Firmware line: V6 sends mask-aware templates and cannot self-enroll. */
  firmwareLine: FirmwareLine;
  /** Device clock, epoch ms. */
  now: () => number;
}

interface Settings {
  online: boolean;
  local: boolean;
  server: string | null;
  timeoutMs: number;
  attempts: number;
  contingency: boolean;
  contingencyAfter: number;
  aliveMs: number;
}

const flag = (value: unknown): boolean => value === 1 || value === '1' || value === true;

function positive(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : fallback;
}

function integer(input: Record<string, unknown>, key: string, fallback?: number): number {
  const raw = input[key] ?? fallback;
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new ValidationError(`Field '${key}' must be a non-negative integer.`, key);
  }
  return n;
}

function text(input: Record<string, unknown>, key: string, fallback?: string): string {
  const raw = input[key] ?? fallback;
  if (typeof raw !== 'string') {
    throw new ValidationError(`Field '${key}' must be a string.`, key);
  }
  return raw;
}

/**
 * `identifier_id`: three ASCII characters followed by one binary byte, written
 * as `win0` in the docs (0x77696E00).
 */
export function encodeIdentifier(identifier: string): number {
  const match = /^([\x20-\x7e]{3})(\d{1,3})$/.exec(identifier);
  const index = Number(match?.[2]);
  if (match === null || index > 255) {
    throw new ValidationError("Field 'identifier' must look like 'win0'.", 'identifier');
  }
  return Buffer.from([...Buffer.from(match[1] as string, 'ascii'), index]).readUInt32BE(0);
}

export class OnlineClientService {
  private failures = 0;
  /** Cancels the contingency heartbeat; `null` when none is armed. */
  private cancelHeartbeat: (() => void) | null = null;
  /** Bumped by reboot / reset so requests in flight stop touching the state. */
  private generation = 0;

  constructor(private readonly deps: OnlineClientDeps) {}

  // --- settings ---------------------------------------------------------------

  private async settings(): Promise<Settings> {
    const general = await this.deps.config.get('general', ['online', 'local_identification']);
    const client = await this.deps.config.get('online_client');
    let server: string | null = null;
    const serverId = Number(client.server_id);
    if (serverId > 0) {
      const rows = await this.deps.store.load('devices');
      const ip = rows.find((row) => Number(row.id) === serverId)?.ip;
      server = typeof ip === 'string' && ip.trim() !== '' ? ip : null;
    }
    return {
      online: flag(general.online),
      local: flag(general.local_identification),
      server,
      timeoutMs: Math.min(positive(client.request_timeout, 5000), 5000),
      attempts: positive(client.max_request_attempts, 3),
      contingency: flag(client.contingency_enabled),
      contingencyAfter: positive(client.max_connection_attempts, 3),
      aliveMs: positive(client.alive_interval, 5000),
    };
  }

  private inContingency(): boolean {
    return this.deps.operationMode.state().mode_name === 'CONTINGENCY';
  }

  // --- transport --------------------------------------------------------------

  private async log(
    method: string,
    exchange: ServerExchange,
    body: string,
  ): Promise<void> {
    await this.deps.logger.recordOutbound({
      method,
      path: exchange.target ?? exchange.endpoint,
      body,
      truncated: false,
      outcome: exchange.target === null ? 'no_target' : exchange.success ? 'success' : 'failure',
      statusCode: exchange.statusCode,
      attempts: exchange.attempts,
      failureCategory: exchange.failureCategory,
    });
  }

  /** One request with retries; counts towards, and recovers from, contingency. */
  private async send(
    settings: Settings,
    endpoint: string,
    init: { method: 'GET' | 'POST'; contentType?: string; body?: string; query?: string; logged?: string },
    attempts = settings.attempts,
  ): Promise<{ exchange: ServerExchange; response?: DeviceHttpResponse }> {
    const exchange: ServerExchange = { endpoint, target: null, success: false, attempts: 0 };
    if (settings.server === null) {
      exchange.failureCategory = 'no_target';
      await this.log(init.method, exchange, init.logged ?? init.body ?? '');
      return { exchange };
    }
    const query = init.query === undefined ? '' : `?${init.query}`;
    exchange.target = `${serverUrl(settings.server, endpoint)}${query}`;

    const generation = this.generation;
    let response: DeviceHttpResponse | undefined;
    while (!exchange.success && exchange.attempts < attempts) {
      exchange.attempts += 1;
      delete exchange.statusCode;
      try {
        const answer = await this.deps.http(exchange.target, {
          method: init.method,
          contentType: init.contentType,
          body: init.body,
          timeoutMs: settings.timeoutMs,
        });
        exchange.statusCode = answer.statusCode;
        if (answer.statusCode >= 200 && answer.statusCode <= 299) {
          exchange.success = true;
          delete exchange.failureCategory;
          response = answer;
        } else {
          exchange.failureCategory = 'http_error';
        }
      } catch (error) {
        const name = (error as Error).name;
        exchange.failureCategory = name === 'TimeoutError' ? 'timeout' : 'unreachable';
      }
      if (generation !== this.generation) {
        break; // the device rebooted meanwhile
      }
      if (exchange.success) {
        await this.recovered();
      } else if (await this.failed(settings)) {
        break;
      }
    }
    await this.log(init.method, exchange, init.logged ?? init.body ?? '');
    return { exchange, response };
  }

  // --- contingency ------------------------------------------------------------

  /** Count one failed attempt; `true` when the device just went (or is) offline. */
  private async failed(settings: Settings): Promise<boolean> {
    this.failures += 1;
    if (!settings.contingency || this.failures < settings.contingencyAfter) {
      return false;
    }
    if (!this.inContingency()) {
      await this.deps.operationMode.setMode('CONTINGENCY');
    }
    this.armHeartbeat(settings.aliveMs);
    return true;
  }

  private async recovered(): Promise<void> {
    this.failures = 0;
    this.stopHeartbeat();
    if (this.inContingency()) {
      await this.deps.operationMode.setMode('DEFAULT');
    }
  }

  private stopHeartbeat(): void {
    this.cancelHeartbeat?.();
    this.cancelHeartbeat = null;
  }

  private armHeartbeat(ms: number): void {
    if (this.cancelHeartbeat !== null) {
      return;
    }
    this.cancelHeartbeat = this.deps.schedule(() => {
      this.cancelHeartbeat = null;
      this.heartbeat().catch(() => undefined);
    }, ms);
  }

  private async heartbeat(): Promise<void> {
    if (!this.inContingency()) {
      return;
    }
    const settings = await this.settings();
    if (!settings.online) {
      await this.recovered();
      return;
    }
    const logs = await this.deps.store.load('access_logs');
    const { exchange } = await this.send(
      settings,
      'device_is_alive.fcgi',
      {
        method: 'POST',
        contentType: 'application/json',
        body: JSON.stringify({ access_logs: logs.length }),
      },
      1,
    );
    if (!exchange.success && this.inContingency()) {
      this.armHeartbeat(settings.aliveMs);
    }
  }

  /** `set_configuration` changed online settings: turning online off ends contingency. */
  async configChanged(): Promise<void> {
    const settings = await this.settings();
    if (!settings.online || !settings.contingency) {
      await this.recovered();
    }
  }

  onReboot(): void {
    this.reset();
  }

  reset(): void {
    this.generation += 1;
    this.failures = 0;
    this.stopHeartbeat();
  }

  dispose(): void {
    this.reset();
  }

  // --- identification ---------------------------------------------------------

  /** The credential fields of the event, with the endpoint they go to. */
  private async buildEvent(
    local: boolean,
    type: IdentificationType,
    input: Record<string, unknown>,
  ): Promise<{ endpoint: string; fields: Record<string, string | number | boolean> }> {
    const base = {
      device_id: this.deps.identity.deviceId,
      identifier_id: encodeIdentifier(text(input, 'identifier', 'win0')),
      time: Math.floor(this.deps.now() / 1000),
      uuid: randomUUID(),
    };
    const portal = { portal_id: integer(input, 'portal_id', 1) };
    const card = type === 'card' ? integer(input, 'card_value') : 0;
    const qrcode = type === 'qrcode' ? text(input, 'qrcode_value') : '';
    const pin = type === 'pin' ? text(input, 'pin') : '';
    const password = type === 'user_password' ? text(input, 'password') : '';

    if (local) {
      const userId = integer(input, 'user_id', 0);
      const user = userId > 0 ? await this.deps.users.getAdmin(userId) : undefined;
      if (userId > 0 && !user) {
        throw new NotFoundError(`User ${String(userId)} not found.`);
      }
      const photo = userId > 0 ? await this.deps.photos.read(userId) : null;
      return {
        endpoint: 'new_user_identified.fcgi',
        fields: {
          ...base,
          ...portal,
          component_id: 1,
          event: userId > 0 ? ACCESS_EVENT.granted : ACCESS_EVENT.not_identified,
          user_id: userId,
          duress: flag(input.duress) ? 1 : 0,
          face_mask: flag(input.face_mask),
          block_read_data: '',
          block_read_error: 0,
          card_value: card,
          qrcode_value: qrcode,
          remote_interlock_state: '',
          uhf_tag: '',
          pin_value: pin,
          // Documented as 1 (has a photo) or 2 (has not).
          user_has_image: photo === null ? 2 : 1,
          user_name: user?.name ?? '',
          password,
          confidence: integer(input, 'confidence', type === 'face' ? 1000 : 0),
          log_type_id: -1,
        },
      };
    }

    switch (type) {
      case 'card':
        return {
          endpoint: 'new_card.fcgi',
          fields: {
            ...base,
            ...portal,
            card_value: card,
            panic: flag(input.panic) ? 1 : 0,
            block_read_error: 0,
            block_read_data: '',
          },
        };
      case 'qrcode':
        return { endpoint: 'new_qrcode.fcgi', fields: { ...base, ...portal, qrcode_value: qrcode } };
      case 'pin':
        return { endpoint: 'new_pin.fcgi', fields: { ...base, component_id: 1, pin } };
      case 'user_password':
        return {
          endpoint: 'new_user_id_and_password.fcgi',
          fields: { ...base, ...portal, user_id: integer(input, 'user_id'), password },
        };
      case 'face': {
        const template = await this.faceTemplate(input);
        // Firmware V6 (iDFace) sends one template per matcher, V7+ a single one.
        const fields: Record<string, string> =
          this.deps.firmwareLine === 'V6' ?
            flag(input.face_mask) ?
              { templateFF: '', templateMF: '', templateMM: template }
            : { templateFF: template, templateMF: template, templateMM: '' }
          : { template };
        return { endpoint: 'new_face_template.fcgi', fields: { ...base, ...fields } };
      }
      case 'user':
        throw new ValidationError(
          "Type 'user' is a local identification: it needs Pro mode (local_identification = 1).",
          'type',
        );
    }
  }

  /** The face in front of the camera: the given image, else the user's photo, else the snapshot. */
  private async faceTemplate(input: Record<string, unknown>): Promise<string> {
    let image: Buffer | undefined;
    if (input.image_base64 !== undefined) {
      image = Buffer.from(text(input, 'image_base64'), 'base64');
    } else if (input.user_id !== undefined) {
      image = (await this.deps.photos.read(integer(input, 'user_id')))?.bytes;
    }
    return deriveFaceTemplate(image ?? this.deps.camera.accessPhoto()).toString('base64');
  }

  /** A credential is presented to the device while online. */
  async identify(input: Record<string, unknown>): Promise<IdentificationOutcome> {
    const type = input.type as IdentificationType;
    if (!IDENTIFICATION_TYPES.includes(type)) {
      throw new ValidationError(
        `Field 'type' must be one of: ${IDENTIFICATION_TYPES.join(', ')}.`,
        'type',
      );
    }
    const settings = await this.settings();
    if (!settings.online) {
      throw new ValidationError('Online mode is off (general.online = 0).', 'online');
    }
    const { endpoint, fields } = await this.buildEvent(settings.local, type, input);
    const operationMode = (): string => this.deps.operationMode.state().mode_name;
    if (this.inContingency()) {
      return { mode: 'contingency', success: false, operation_mode: operationMode() };
    }

    const encode = (redact: boolean): string =>
      new URLSearchParams(
        Object.entries(fields).map(([key, value]): [string, string] => [
          key,
          redact && SECRET_FIELDS.has(key) && value !== '' ? REDACTED : String(value),
        ]),
      ).toString();
    const { exchange, response } = await this.send(settings, endpoint, {
      method: 'POST',
      contentType: FORM,
      body: encode(false),
      logged: encode(true),
    });

    const outcome: IdentificationOutcome = {
      ...exchange,
      mode: settings.local ? 'pro' : 'enterprise',
      operation_mode: operationMode(),
    };
    const answer = response === undefined ? null : jsonObject(response.body);
    const result = answer?.result;
    if (result !== null && typeof result === 'object' && !Array.isArray(result)) {
      outcome.result = result as Record<string, unknown>;
      outcome.applied = await this.apply(settings, outcome.result, fields);
    }
    return outcome;
  }

  // --- "Mensagem de Retorno" ----------------------------------------------------

  private async apply(
    settings: Settings,
    result: Record<string, unknown>,
    sent: Record<string, string | number | boolean>,
  ): Promise<AppliedResult | undefined> {
    const event = Number(result.event);
    if (!Number.isInteger(event) || event < 1 || event > MAX_RESULT_EVENT) {
      return undefined;
    }
    const applied: AppliedResult = { event, message: '', actions: [], access_log_id: null };
    if (event === NO_ACTION_EVENT) {
      return applied;
    }
    if (event === PENDING_EVENT) {
      // Multi-factor: the device waits for the next credential; nothing is logged or opened yet.
      if (typeof result.next_event === 'string') {
        applied.next_event = result.next_event;
      }
      return applied;
    }

    const id = (value: unknown): number => {
      const n = Number(value);
      return Number.isSafeInteger(n) && n > 0 ? n : 0;
    };
    const userId = id(result.user_id);
    const portalId = id(result.portal_id) || id(sent.portal_id) || 1;

    const message =
      typeof result.message === 'string' && result.message !== '' ? result.message
      : typeof result.user_name === 'string' ? result.user_name
      : '';
    if (message !== '') {
      this.deps.hardware.showMessage({ message, timeout: MESSAGE_MS }, 'online_server');
      applied.message = message;
    }

    for (const raw of Array.isArray(result.actions) ? (result.actions as unknown[]) : []) {
      const entry = (raw ?? {}) as Record<string, unknown>;
      const action = {
        action: String(entry.action),
        parameters: typeof entry.parameters === 'string' ? entry.parameters : '',
      };
      try {
        await this.deps.hardware.executeActions([raw], { log: false });
        applied.actions.push({ ...action, status: 'executed' });
      } catch (error) {
        if (!(error instanceof ValidationError)) {
          throw error;
        }
        applied.actions.push({ ...action, status: 'rejected', error: error.message });
      }
    }

    const record = await this.deps.users.appendAccessLog({
      event: String(event),
      device_id: String(this.deps.identity.deviceId),
      user_id: String(userId),
      portal_id: String(portalId),
      identifier_id: String(sent.identifier_id),
      card_value: String(sent.card_value ?? 0),
    });
    applied.access_log_id = Number(record.id);
    this.deps.notifier.accessPhoto(record);

    if (result.user_image === true && userId > 0) {
      applied.user_image = await this.fetchUserImage(settings, userId, result.user_image_hash);
    }
    return applied;
  }

  /** The device asks the server for the photo, unless it already holds that one. */
  private async fetchUserImage(
    settings: Settings,
    userId: number,
    hash: unknown,
  ): Promise<{ fetched: boolean; bytes?: number }> {
    const local = await this.deps.photos.read(userId);
    if (
      local !== null &&
      typeof hash === 'string' &&
      createHash('sha1').update(local.bytes).digest('hex') === hash.toLowerCase()
    ) {
      return { fetched: false };
    }
    const { response } = await this.send(settings, 'user_get_image.fcgi', {
      method: 'GET',
      query: `user_id=${String(userId)}`,
    });
    return response === undefined ?
        { fetched: false }
      : { fetched: true, bytes: response.body.length };
  }

  // --- enrollment events --------------------------------------------------------

  private async sendJson(
    settings: Settings,
    endpoint: string,
    payload: Record<string, unknown>,
  ): Promise<ServerExchange> {
    const { exchange } = await this.send(settings, endpoint, {
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify(payload),
    });
    return exchange;
  }

  /** `face_template_create.fcgi`: the result of an asynchronous remote face enrollment. */
  async faceTemplateCreated(userId: number, template: string): Promise<ServerExchange | null> {
    const settings = await this.settings();
    if (!settings.online || this.inContingency()) {
      return null;
    }
    const user = userId > 0 ? await this.deps.users.getAdmin(userId) : undefined;
    return this.sendJson(settings, 'face_template_create.fcgi', {
      user_id: String(userId),
      registration: user?.registration ?? '',
      device_id: String(this.deps.identity.deviceId),
      face_template: template,
    });
  }

  /**
   * `face_create.fcgi`: the result of an asynchronous remote face enrollment when the device
   * returns the photo (`enroller.return_face_template` = 0).
   */
  async faceCreated(userId: number, imageBase64: string): Promise<ServerExchange | null> {
    const settings = await this.settings();
    if (!settings.online || this.inContingency()) {
      return null;
    }
    const info = readImageInfo(Buffer.from(imageBase64, 'base64'));
    return this.sendJson(settings, 'face_create.fcgi', {
      user_id: userId,
      device_id: this.deps.identity.deviceId,
      face: { image: imageBase64, width: info?.width ?? 0, height: info?.height ?? 0 },
    });
  }

  /** `new_rex_log.fcgi`: the exit (REX) button was pressed; the server only takes note. */
  async rexLog(input: Record<string, unknown>): Promise<ServerExchange> {
    const settings = await this.settings();
    if (!settings.online) {
      throw new ValidationError('Online mode is off (general.online = 0).', 'online');
    }
    return this.sendJson(settings, 'new_rex_log.fcgi', {
      device_id: this.deps.identity.deviceId,
      rex_log: {
        time: Math.floor(this.deps.now() / 1000),
        event: 11,
        user_id: integer(input, 'user_id', 0),
        portal_id: integer(input, 'portal_id', 1),
      },
    });
  }

  /** `new_user_enrolled.fcgi`: a face self-enrollment done at the device. */
  async userEnrolled(userId: number): Promise<ServerExchange> {
    if (this.deps.firmwareLine === 'V6') {
      throw new ValidationError(
        'new_user_enrolled.fcgi is not available on firmware V6 (iDFace).',
        'firmware',
      );
    }
    const settings = await this.settings();
    if (!settings.online) {
      throw new ValidationError('Online mode is off (general.online = 0).', 'online');
    }
    const photo = await this.deps.photos.read(userId);
    if (photo === null) {
      throw new NotFoundError(`User ${String(userId)} has no photo.`);
    }
    return this.sendJson(settings, 'new_user_enrolled.fcgi', {
      user_id: userId,
      device_id: this.deps.identity.deviceId,
      user_image: photo.bytes.toString('base64'),
      face_template: deriveFaceTemplate(photo.bytes).toString('base64'),
      image_timestamp: Math.floor(this.deps.now() / 1000),
    });
  }
}

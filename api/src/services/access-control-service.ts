/**
 * AccessControlService — a credential presented to the device (#131–#136).
 *
 * Standalone (and contingency) mode decides locally with the pure modules in
 * `access-decision/` and applies the effects: access log, matching rules, doors,
 * screen, alarm. Online, the server decides; in Pro mode the device still
 * identifies the user itself first.
 */
import type { DeviceIdentityView } from './device-identity.js';
import {
  identify,
  isEnabled,
  type Credential,
  type CredentialData,
  type CredentialType,
  type EnabledMethods,
  type Identification,
} from './access-decision/credentials.js';
import {
  evaluateAccess,
  ruleTime,
  type RuleGraph,
  type RuleTrace,
  type TimeSpan,
} from './access-decision/rules.js';
import {
  antipassbackBlocks,
  maskDenies,
  secondPersonGroups,
} from './access-decision/special-cases.js';
import type { CameraService } from './camera-service.js';
import type { ConfigService } from './config-service.js';
import { ALARM_CAUSES, type DeviceHardware, type Schedule } from './device-hardware.js';
import type { FaceService } from './face-service.js';
import type { MonitorNotifier } from './monitor-notifier.js';
import { IDENTIFICATION_TYPES, type IdentificationOutcome, type OnlineClientService } from './online-client-service.js';
import type { OperationModeService } from './operation-mode-service.js';
import { WEEKDAYS } from './validation.js';
import { ValidationError } from '../repositories/errors.js';
import type { ObjectStore } from '../repositories/object-store.js';
import type { PhotoStorage } from '../repositories/photo-storage.js';
import type { TimeZoneRepository } from '../repositories/time-zone-repository.js';
import type { UserRepository } from '../repositories/user-repository.js';
import type { DeviceModel } from '../shared/config-catalog.js';
import { ACCESS_EVENT } from '../shared/index.js';

/** Access-log events the engine produces beyond {@link ACCESS_EVENT}. */
export const TIMEOUT_EVENT = 5;
export const PENDING_EVENT = 8;
/** How long the first person waits for the second (two-person authentication). */
export const SECOND_PERSON_TIMEOUT_MS = 10_000;
const MESSAGE_MS = 5_000;

export type AccessReason =
  | 'allow_rule'
  | 'contingency_card'
  | 'not_identified'
  | 'block_rule'
  | 'no_active_rule'
  | 'not_yet_valid'
  | 'expired'
  | 'mask_required'
  | 'antipassback'
  | 'second_person_required';

export interface LocalOutcome {
  source: 'local';
  event: number;
  granted: boolean;
  reason: AccessReason;
  credential: CredentialType;
  user: { id: number; name: string } | null;
  duress: boolean;
  portal_id: number;
  access_log_id: number;
  rule_ids: number[];
  trace: RuleTrace[];
  doors: number[];
  alarm?: { triggered: boolean; reason?: string };
  operation_mode: string;
  /** The failed server exchange that put the device in contingency. */
  online?: IdentificationOutcome;
}

export type PresentationOutcome =
  | LocalOutcome
  | { source: 'online'; online: IdentificationOutcome; operation_mode: string };

export interface AccessControlDeps {
  config: Pick<ConfigService, 'get'>;
  store: Pick<ObjectStore, 'load' | 'create'>;
  users: Pick<UserRepository, 'appendAccessLog'>;
  timeZones: Pick<TimeZoneRepository, 'list'>;
  face: Pick<FaceService, 'recognize'>;
  photos: Pick<PhotoStorage, 'read'>;
  camera: Pick<CameraService, 'accessPhoto'>;
  hardware: Pick<DeviceHardware, 'executeActions' | 'showMessage' | 'triggerAlarm'>;
  notifier: Pick<MonitorNotifier, 'accessPhoto'>;
  operationMode: Pick<OperationModeService, 'state'>;
  online: Pick<OnlineClientService, 'identify'>;
  schedule: Schedule;
  /** The reader's identity, read on every use (editable at runtime). */
  identity: Pick<DeviceIdentityView, 'deviceId'>;
  deviceModel: DeviceModel;
  /** Device clock, epoch ms. */
  now: () => number;
}

interface Attempt {
  credential: Credential;
  portalId: number;
  wearingMask: boolean;
  /** A panic finger, which only the caller can tell. */
  duress: boolean;
}

interface Pending {
  userId: number;
  portalId: number;
  groups: Set<number>;
  cancel: () => void;
}

type Row = Record<string, unknown>;

const flag = (value: unknown): boolean => value === 1 || value === '1' || value === true;

function integer(input: Row, key: string, fallback?: number): number {
  const raw = input[key] ?? fallback;
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new ValidationError(`Field '${key}' must be a non-negative integer.`, key);
  }
  return n;
}

function text(input: Row, key: string): string {
  const raw = input[key];
  if ((typeof raw !== 'string' && typeof raw !== 'number') || String(raw) === '') {
    throw new ValidationError(`Field '${key}' is required.`, key);
  }
  return String(raw);
}

const seconds = (hhmm: string): number => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  return h * 3600 + m * 60;
};

export class AccessControlService {
  private pending: Pending | null = null;
  /** Presentations are decided one at a time, like at a physical reader. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: AccessControlDeps) {}

  present(input: Row): Promise<PresentationOutcome> {
    const run = this.queue.then(() => this.handle(input));
    this.queue = run.catch(() => undefined);
    return run;
  }

  reset(): void {
    this.pending?.cancel();
    this.pending = null;
  }

  onReboot(): void {
    this.reset();
  }

  dispose(): void {
    this.reset();
  }

  private operationMode(): string {
    return this.deps.operationMode.state().mode_name;
  }

  private now(): number {
    return Math.floor(this.deps.now() / 1000);
  }

  // --- input ------------------------------------------------------------------

  private async credential(input: Row): Promise<Credential> {
    const type = input.type;
    switch (type) {
      case 'card':
        return { type, value: text(input, 'card_value'), panic: flag(input.panic) };
      case 'qrcode':
        return { type, value: text(input, 'qrcode_value') };
      case 'pin':
        return { type, value: text(input, 'pin') };
      case 'user_password':
        return { type, userId: integer(input, 'user_id'), password: text(input, 'password') };
      case 'user':
        return { type, userId: integer(input, 'user_id') };
      case 'face': {
        const found = await this.deps.face.recognize(await this.faceImage(input));
        return {
          type,
          userId: found?.userId ?? null,
          // Match scores go up to 1000, access-log confidence up to 1800.
          confidence: found === null ? 0 : Math.round(found.score * 1.8),
        };
      }
      default:
        throw new ValidationError(
          `Field 'type' must be one of: ${IDENTIFICATION_TYPES.join(', ')}.`,
          'type',
        );
    }
  }

  private async faceImage(input: Row): Promise<Buffer> {
    if (typeof input.image_base64 === 'string') {
      return Buffer.from(input.image_base64, 'base64');
    }
    if (input.user_id !== undefined) {
      const photo = await this.deps.photos.read(integer(input, 'user_id'));
      if (photo !== null) {
        return photo.bytes;
      }
    }
    return this.deps.camera.accessPhoto();
  }

  // --- data -------------------------------------------------------------------

  private async enabledMethods(): Promise<EnabledMethods> {
    const identifier = await this.deps.config.get('identifier');
    return {
      card: flag(identifier.card_identification_enabled),
      qrcode: flag(identifier.qrcode_identification_enabled),
      face: flag(identifier.face_identification_enabled),
      pinMode: flag(identifier.pin_identification_enabled),
    };
  }

  private async credentialData(): Promise<CredentialData> {
    const { store } = this.deps;
    const face = await this.deps.config.get('face_id', [
      'totp_enabled',
      'totp_window_size',
      'totp_window_num',
      'totp_tz_offset',
    ]);
    return {
      totp: {
        now: this.deps.now(),
        settings: {
          enabled: Number(face.totp_enabled) === 1,
          windowSize: Number(face.totp_window_size),
          windowNum: Number(face.totp_window_num),
          tzOffsetHours: Number(face.totp_tz_offset),
        },
      },
      users: await store.load('users'),
      cards: await store.load('cards'),
      qrcodes: await store.load('qrcodes'),
      pins: await store.load('pins'),
    };
  }

  private async pairs<K extends string, V extends string>(
    object: string,
    columns: Record<K, string> & Record<V, string>,
  ): Promise<Record<K | V, number>[]> {
    const rows = await this.deps.store.load(object);
    return rows.map(
      (row) =>
        Object.fromEntries(
          Object.entries(columns as Record<string, string>).map(([key, column]) => [key, Number(row[column])]),
        ) as Record<K | V, number>,
    );
  }

  private async ruleGraph(): Promise<RuleGraph> {
    const { store } = this.deps;
    const zoneLinks = await store.load('access_rule_time_zones');
    const timeZones = new Map<number, TimeSpan[]>();
    const addSpan = (zone: number, span: TimeSpan): void => {
      timeZones.set(zone, [...(timeZones.get(zone) ?? []), span]);
    };
    for (const row of await store.load('time_spans')) {
      addSpan(Number(row.time_zone_id), {
        start: Number(row.start),
        end: Number(row.end),
        weekdays: WEEKDAYS.map((day) => flag(row[day])),
        holidays: [flag(row.hol1), flag(row.hol2), flag(row.hol3)],
      });
    }
    // The admin panel keeps its own `HH:MM` ranges for the same time zones.
    for (const zone of await this.deps.timeZones.list()) {
      for (const range of zone.timeRanges) {
        addSpan(zone.id, {
          start: seconds(range.startTime),
          end: seconds(range.endTime) + 59,
          weekdays: WEEKDAYS.map((day) => range.days.includes(day)),
          holidays: [false, false, false],
        });
      }
    }
    return {
      rules: (await store.load('access_rules')).map((row) => ({
        id: Number(row.id),
        name: String(row.name),
        type: Number(row.type),
        timeZoneIds: zoneLinks
          .filter((link) => Number(link.access_rule_id) === Number(row.id))
          .map((link) => Number(link.time_zone_id)),
      })),
      userRules: await this.pairs('user_access_rules', { userId: 'user_id', ruleId: 'access_rule_id' }),
      userGroups: await this.pairs('user_groups', { userId: 'user_id', groupId: 'group_id' }),
      groupRules: await this.pairs('group_access_rules', { groupId: 'group_id', ruleId: 'access_rule_id' }),
      portalRules: await this.pairs('portal_access_rules', { portalId: 'portal_id', ruleId: 'access_rule_id' }),
      areaRules: await this.pairs('area_access_rules', { areaId: 'area_id', ruleId: 'access_rule_id' }),
      portals: (await store.load('portals')).map((row) => ({
        id: Number(row.id),
        areaToId: row.area_to_id === undefined || row.area_to_id === '' ? null : Number(row.area_to_id),
      })),
      timeZones,
      holidays: (await store.load('holidays')).map((row) => ({
        start: Number(row.start),
        end: Number(row.end),
        groups: [flag(row.hol1), flag(row.hol2), flag(row.hol3)],
        repeats: flag(row.repeats),
      })),
    };
  }

  // --- flow -------------------------------------------------------------------

  private async handle(input: Row): Promise<PresentationOutcome> {
    const credential = await this.credential(input);
    const attempt: Attempt = {
      credential,
      portalId: integer(input, 'portal_id', 1),
      wearingMask: flag(input.face_mask),
      duress: flag(input.duress),
    };
    const general = await this.deps.config.get('general', ['online', 'local_identification']);

    let online: IdentificationOutcome | undefined;
    if (flag(general.online) && this.operationMode() !== 'CONTINGENCY') {
      let sent = input;
      if (flag(general.local_identification)) {
        // Pro mode: the device identifies, the server authorizes.
        const who = identify(await this.credentialData(), credential, await this.enabledMethods());
        sent = {
          ...input,
          user_id: who?.userId ?? 0,
          duress: attempt.duress || who?.duress === true,
          ...(who?.confidence === undefined ? {} : { confidence: who.confidence }),
        };
      }
      online = await this.deps.online.identify(sent);
      if (this.operationMode() !== 'CONTINGENCY') {
        return { source: 'online', online, operation_mode: this.operationMode() };
      }
    }
    const outcome = await this.decide(attempt);
    return online === undefined ? outcome : { ...outcome, online };
  }

  private async decide(attempt: Attempt): Promise<LocalOutcome> {
    const enabled = await this.enabledMethods();
    const data = await this.credentialData();
    const who = identify(data, attempt.credential, enabled);
    const graph = await this.ruleGraph();
    const now = this.now();

    if (who === null) {
      if (await this.contingencyCard(attempt.credential, enabled, graph, now)) {
        return this.finish(attempt, null, ACCESS_EVENT.granted, 'contingency_card');
      }
      return this.finish(attempt, null, ACCESS_EVENT.not_identified, 'not_identified');
    }

    const user = data.users.find((u) => Number(u.id) === who.userId) as Row;
    const decision = evaluateAccess(
      graph,
      { id: who.userId, beginTime: Number(user.begin_time ?? 0), endTime: Number(user.end_time ?? 0) },
      attempt.portalId,
      now,
    );
    const detail = { ruleIds: decision.ruleIds, trace: decision.trace, name: String(user.name) };
    if (!decision.granted) {
      return this.finish(attempt, who, ACCESS_EVENT.denied, decision.reason, detail);
    }

    if (attempt.credential.type === 'face') {
      const mode = (await this.deps.config.get('face_id', ['mask_detection_enabled'])).mask_detection_enabled;
      if (maskDenies(Number(mode), attempt.wearingMask)) {
        return this.finish(attempt, who, ACCESS_EVENT.denied, 'mask_required', detail);
      }
    }

    const identifier = await this.deps.config.get('identifier');
    if (flag(identifier.antipassback_enabled) && identifier.antipassback_mode === 'timed') {
      const granted = await this.deps.store.load('access_logs', {
        user_id: String(who.userId),
        event: String(ACCESS_EVENT.granted),
      });
      const last = granted.length === 0 ? null : Math.max(...granted.map((log) => Number(log.time)));
      if (antipassbackBlocks(last, now, Number(identifier.antipassback_timeout))) {
        return this.finish(attempt, who, ACCESS_EVENT.denied, 'antipassback', detail);
      }
    }

    if (this.deps.deviceModel === 'idface-max' && flag(identifier.two_person_auth_enabled)) {
      const groups = graph.userGroups.filter((g) => g.userId === who.userId).map((g) => g.groupId);
      const waiting = this.pending;
      const completes =
        waiting !== null &&
        waiting.userId !== who.userId &&
        waiting.portalId === attempt.portalId &&
        groups.some((group) => waiting.groups.has(group));
      if (completes) {
        this.reset();
      } else {
        const needed = secondPersonGroups(
          groups,
          await this.pairs('group_compatibility', {
            groupId: 'group_id',
            compatibleGroupId: 'compatible_group_id',
          }),
        );
        if (needed.size > 0) {
          this.awaitSecond(who.userId, attempt.portalId, needed);
          return this.finish(attempt, who, PENDING_EVENT, 'second_person_required', detail);
        }
      }
    }
    return this.finish(attempt, who, ACCESS_EVENT.granted, 'allow_rule', detail);
  }

  /** In contingency, listed cards open according to the contingency rule (default: always). */
  private async contingencyCard(
    credential: Credential,
    enabled: EnabledMethods,
    graph: RuleGraph,
    now: number,
  ): Promise<boolean> {
    if (
      this.operationMode() !== 'CONTINGENCY' ||
      credential.type !== 'card' ||
      !isEnabled('card', enabled)
    ) {
      return false;
    }
    const cards = await this.deps.store.load('contingency_cards');
    if (!cards.some((card) => String(card.value) === credential.value)) {
      return false;
    }
    const [link] = await this.deps.store.load('contingency_card_access_rules');
    const rule = graph.rules.find((r) => r.id === Number(link?.access_rule_id ?? 1));
    // Rule 1 is the device's built-in "always allowed", which need not be stored.
    return rule === undefined ?
        Number(link?.access_rule_id ?? 1) === 1
      : rule.type === 1 && ruleTime(graph, rule, now).active;
  }

  private awaitSecond(userId: number, portalId: number, groups: Set<number>): void {
    this.reset();
    const cancel = this.deps.schedule(() => {
      this.pending = null;
      this.deps.users
        .appendAccessLog({
          event: String(TIMEOUT_EVENT),
          device_id: String(this.deps.identity.deviceId),
          user_id: String(userId),
          portal_id: String(portalId),
        })
        .catch(() => undefined);
    }, SECOND_PERSON_TIMEOUT_MS);
    this.pending = { userId, portalId, groups, cancel };
  }

  // --- effects ----------------------------------------------------------------

  private async finish(
    attempt: Attempt,
    who: Identification | null,
    event: number,
    reason: AccessReason,
    detail: { ruleIds: number[]; trace: RuleTrace[]; name: string } = { ruleIds: [], trace: [], name: '' },
  ): Promise<LocalOutcome> {
    const { credential, portalId } = attempt;
    const userId = who?.userId ?? 0;
    const granted = event === ACCESS_EVENT.granted;
    const doors = granted ? await this.openPortal(portalId) : [];
    await this.showResult(event, reason, detail.name);

    const record = await this.deps.users.appendAccessLog({
      event: String(event),
      device_id: String(this.deps.identity.deviceId),
      user_id: String(userId),
      portal_id: String(portalId),
      identification_rule_id: String(detail.ruleIds[0] ?? 0),
      card_value: credential.type === 'card' ? credential.value : '0',
      ...(credential.type === 'qrcode' ? { qrcode_value: credential.value } : {}),
      ...(credential.type === 'pin' ? { pin_value: credential.value } : {}),
      ...(credential.type === 'face' ?
        { confidence: who?.confidence ?? 0, mask: attempt.wearingMask ? 1 : 0 }
      : {}),
    });
    const accessLogId = Number(record.id);
    if (detail.ruleIds.length > 0) {
      await this.deps.store.create(
        'access_log_access_rules',
        detail.ruleIds.map((ruleId) => ({ access_log_id: accessLogId, access_rule_id: ruleId })),
      );
    }
    this.deps.notifier.accessPhoto(record);

    const duress = who !== null && (who.duress || attempt.duress);
    const cause =
      !duress ? null
      : who.panic === 'card' ? ALARM_CAUSES.panicCard
      : who.panic === 'password' ? ALARM_CAUSES.panicPassword
      : who.panic === 'pin' ? ALARM_CAUSES.panicPin
      : ALARM_CAUSES.panicFinger;
    const alarm =
      cause === null ? undefined : (
        await this.deps.hardware.triggerAlarm(cause, { userId, accessLogId })
      );

    return {
      source: 'local',
      event,
      granted,
      reason,
      credential: credential.type,
      user: who === null ? null : { id: who.userId, name: detail.name },
      duress,
      portal_id: portalId,
      access_log_id: accessLogId,
      rule_ids: detail.ruleIds,
      trace: detail.trace,
      doors,
      ...(alarm === undefined ? {} : { alarm }),
      operation_mode: this.operationMode(),
    };
  }

  /** Run the portal's `door` / `sec_box` actions, else open the relay of the same number. */
  private async openPortal(portalId: number): Promise<number[]> {
    const links = await this.pairs('portal_actions', { portalId: 'portal_id', actionId: 'action_id' });
    const linked = new Set(links.filter((l) => l.portalId === portalId).map((l) => l.actionId));
    let actions = (await this.deps.store.load('actions'))
      .filter((row) => linked.has(Number(row.id)))
      .map((row) => ({ action: String(row.action), parameters: String(row.parameters) }))
      .filter((a) => a.action === 'door' || a.action === 'sec_box');
    if (actions.length === 0) {
      actions = [{ action: 'door', parameters: `door=${String(portalId)}` }];
    }
    const doors: number[] = [];
    for (const action of actions) {
      try {
        await this.deps.hardware.executeActions([action], { log: false });
        const door = /door=(\d+)/.exec(action.parameters)?.[1];
        if (action.action === 'door' && door !== undefined) {
          doors.push(Number(door));
        }
      } catch (error) {
        // A portal without a usable relay opens nothing.
        if (!(error instanceof ValidationError)) {
          throw error;
        }
      }
    }
    return doors;
  }

  private async showResult(event: number, reason: AccessReason, name: string): Promise<void> {
    const identifier = await this.deps.config.get('identifier');
    const custom = (kind: string, fallback: string): string =>
      flag(identifier[`enable_custom_${kind}_message`]) && identifier[`custom_${kind}_message`] !== '' ?
        String(identifier[`custom_${kind}_message`])
      : fallback;
    const message =
      event === ACCESS_EVENT.granted ? custom('auth', name || 'Acesso liberado')
      : event === ACCESS_EVENT.not_identified ? custom('not_identified', 'Não identificado')
      : event === PENDING_EVENT ? 'Aguardando segunda pessoa'
      : reason === 'mask_required' ? custom('mask', 'Use máscara')
      : custom('deny', 'Acesso negado');
    this.deps.hardware.showMessage({ message, timeout: MESSAGE_MS }, 'access_control');
  }
}

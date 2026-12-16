/**
 * Dependency-injection composition root (task 11.1; extended for the Admin
 * Management Panel — task 6.2).
 *
 * `buildContainer` instantiates every service/repository the HTTP layer needs
 * from a ready {@link DrizzleDb} and a {@link ResolvedConfig}, wiring them
 * together in dependency order. It is deliberately free of any Fastify/HTTP
 * concern — that lives in `app.ts` — so the object graph can be constructed and
 * unit-tested in isolation.
 *
 * Test seams: {@link BuildContainerOverrides} lets tests inject a non-network
 * `pushHttpPost` and a no-op `pushSleep` into the {@link PushEngine} so
 * integration tests never trigger the real push timeout / 4×5 s retry sleeps,
 * and a `photoStorage` seam so tests inject an in-memory photo store instead of
 * touching disk. Production callers pass no overrides and get the real
 * undici-backed client and a disk-backed {@link PhotoStorage}.
 *
 * See design.md → "Architecture (composition root)", "Container wiring", and the
 * component interfaces for the admin services/repositories.
 */
import { NetworkService } from '../services/network-service.js';
import { ExtrasService } from '../services/extras-service.js';
import { CapacityService } from '../services/capacity-service.js';
import type { FirmwareLine } from '../shared/firmware-line.js';
import type { DrizzleDb } from '../db/connection.js';
import type { ResolvedConfig } from './bootstrap.js';
import { ConfigService } from '../services/config-service.js';
import { SessionService } from '../services/session-service.js';
import { InterceptionLogger } from '../services/interception-logger.js';
import {
  PushEngine,
  type HttpPostFn,
  type SleepFn,
} from '../services/push-engine.js';
import { SimulationService } from '../services/simulation-service.js';
import { ObjectStore } from '../repositories/object-store.js';
import { UserRepository } from '../repositories/user-repository.js';
import { GroupRepository } from '../repositories/group-repository.js';
import { PortalRepository } from '../repositories/portal-repository.js';
import { TimeZoneRepository } from '../repositories/time-zone-repository.js';
import { AccessRuleRepository } from '../repositories/access-rule-repository.js';
import { AccessLogRepository } from '../repositories/access-log-repository.js';
import {
  createPhotoStorage,
  type PhotoStorage,
} from '../repositories/photo-storage.js';
import { createAssetStorage, type AssetStorage } from '../repositories/asset-storage.js';
import { UserAdminService } from '../services/user-admin-service.js';
import { GroupService } from '../services/group-service.js';
import { PortalService } from '../services/portal-service.js';
import { TimeZoneService } from '../services/time-zone-service.js';
import { AccessRuleService } from '../services/access-rule-service.js';
import { DashboardService } from '../services/dashboard-service.js';
import { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { DeviceIdentity } from '../services/device-identity.js';
import { DeviceClock } from '../services/device-clock.js';
import { AuditService } from '../services/audit-service.js';
import { CredentialService } from '../services/credential-service.js';
import { NtpService } from '../services/ntp-service.js';
import { DEVICE_ADDRESS, SystemService } from '../services/system-service.js';
import { ExportService } from '../services/export-service.js';
import { OemService } from '../services/oem-service.js';
import { DeviceHardware, defaultSchedule, type Schedule } from '../services/device-hardware.js';
import { DiagnosticsService } from '../services/diagnostics-service.js';
import { syntheticPng } from '../services/image-utils.js';
import { MonitorHeartbeat } from '../services/monitor-heartbeat.js';
import { OnlineClientService } from '../services/online-client-service.js';
import { PushClientService } from '../services/push-client-service.js';
import { defaultDeviceHttp, type DeviceHttpFn } from '../services/device-http.js';
import { AccessControlService } from '../services/access-control-service.js';
import { MonitorNotifier } from '../services/monitor-notifier.js';
import { OperationModeService } from '../services/operation-mode-service.js';
import { CameraService } from '../services/camera-service.js';
import { FaceService } from '../services/face-service.js';
import { EnrollmentService } from '../services/enrollment-service.js';
import { FaceTemplateRepository } from '../repositories/face-template-repository.js';

import { RedirectService, type RedirectHttpFn } from '../services/redirect-service.js';

/**
 * Optional test seams for {@link buildContainer}. Production callers omit these
 * and receive the real undici-backed HTTP client, real retry timer, and a
 * disk-backed {@link PhotoStorage}.
 */
export interface BuildContainerOverrides {
  /** Injected HTTP client for the PushEngine (avoids real network in tests). */
  pushHttpPost?: HttpPostFn;
  /** Injected retry sleep for the PushEngine (no-op in tests). */
  pushSleep?: SleepFn;
  /**
   * Injected base clock (epoch ms). It feeds the shared {@link DeviceClock}, so
   * sessions, simulated access logs and the audit log all use it (plus any
   * offset set through `set_system_time.fcgi`).
   */
  now?: () => number;
  /** Injected HTTP client for `request_redirect.fcgi` (avoids real network in tests). */
  redirectHttp?: RedirectHttpFn;
  /** Injected HTTP client for online-mode events and Push polling. */
  deviceHttp?: DeviceHttpFn;
  /** Injected photo storage (in-memory in tests) instead of the disk-backed default. */
  photoStorage?: PhotoStorage;
  /** Injected storage of the device extras files (in-memory in tests) instead of `<dataDir>/assets/`. */
  assetStorage?: AssetStorage;
  /** Injected timer for the mocked hardware's real-time effects (relay auto-close notification). */
  hardwareSchedule?: Schedule;
  /** Injected timer for the standalone `device_is_alive` heartbeat (real by default). */
  heartbeatSchedule?: Schedule;
}

/**
 * The fully-wired object graph shared by the HTTP layer. Every route handler is
 * a thin translator over one of these services.
 */
export interface Container {
  /** Firmware line (V6/V7/V8): gates the endpoints and fields that exist on some lines only. */
  readonly firmwareLine: FirmwareLine;
  /** Face capacity tiers (Lite/Pro licences). */
  readonly capacity: CapacityService;
  /** SIP intercom, spoken messages, kiosk icons, streaming logo/video (mocked). */
  readonly extras: ExtrasService;
  /** Network settings and the Wi-Fi API (mocked, never applied to the host). */
  readonly network: NetworkService;
  readonly config: ConfigService;
  /** Device-level key/value state (credentials, clock offset, OEM, ...). */
  readonly deviceState: DeviceStateRepository;
  /** The reader's device id and serial: one mutable source, editable from the panel. */
  readonly identity: DeviceIdentity;
  /**
   * The emulated device clock. Anything that timestamps events (access logs,
   * decision engine, audit log) should read `clock.now()` rather than
   * `Date.now()`, so `set_system_time.fcgi` is honored.
   *
   * Deliberately NOT on this clock: configuration `updatedAt` and the
   * interception log timestamps. Those describe the emulator itself (host
   * time), not the emulated device, so they ignore the device-clock offset.
   */
  readonly clock: DeviceClock;
  readonly audit: AuditService;
  readonly credentials: CredentialService;
  readonly ntp: NtpService;
  readonly system: SystemService;
  readonly oem: OemService;
  readonly exports: ExportService;
  readonly redirect: RedirectService;
  readonly sessions: SessionService;
  readonly logger: InterceptionLogger;
  readonly pushEngine: PushEngine;
  readonly objectStore: ObjectStore;
  readonly users: UserRepository;
  readonly simulation: SimulationService;
  /** The mocked physical device: relays/doors, GPIO, screen, buzzer, HID reader, alarm. */
  readonly hardware: DeviceHardware;
  /** Mock network/log diagnostics (never performs real network I/O). */
  readonly diagnostics: DiagnosticsService;
  /** The single emitter of every Monitor notification (`/api/notifications/*`). */
  readonly notifier: MonitorNotifier;
  readonly operationMode: OperationModeService;
  /** Online mode: identification events to the server and contingency. */
  readonly online: OnlineClientService;
  /** Periodic `device_is_alive` of standalone mode. */
  readonly heartbeat: MonitorHeartbeat;
  /** Push mode: polls a server for commands. */
  readonly pushClient: PushClientService;
  /** A presented credential: local access decision, or the online server's. */
  readonly accessControl: AccessControlService;
  /** Mocked camera: calibration and snapshot images. */
  readonly camera: CameraService;
  /** Mocked face recognition: photos, templates, validation. */
  readonly face: FaceService;
  readonly faceTemplates: FaceTemplateRepository;
  /** Remote enrollment (`remote_enroll` & co). */
  readonly enrollment: EnrollmentService;
  // --- Admin Management Panel additions (task 6.2). ---
  readonly photos: PhotoStorage;
  readonly groups: GroupService;
  readonly portals: PortalService;
  readonly timeZones: TimeZoneService;
  readonly accessRules: AccessRuleService;
  readonly userAdmin: UserAdminService;
  readonly dashboard: DashboardService;
  /** Read-only repository backing the Access Logs view + Dashboard. */
  readonly accessLogs: AccessLogRepository;
}

/**
 * Instantiate the service/repository object graph from a ready database and the
 * resolved startup configuration.
 *
 * The device id and admin credentials come from {@link ResolvedConfig}; the
 * photo storage root comes from `resolved.dataDir`. The PushEngine and photo
 * storage use the injected test seams when supplied, otherwise their production
 * defaults.
 */
export function buildContainer(
  db: DrizzleDb,
  resolved: ResolvedConfig,
  overrides: BuildContainerOverrides = {},
): Container {
  const config = new ConfigService(db, {
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
  });
  const deviceState = new DeviceStateRepository(db);
  // One mutable source of the device id and serial, read by every service on each use.
  const identity = new DeviceIdentity(deviceState, {
    deviceId: resolved.deviceId,
    deviceSerial: resolved.deviceSerial,
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
    firmwareVersion: resolved.firmwareVersion,
    deviceIdLocked: resolved.deviceIdLocked,
    deviceSerialLocked: resolved.deviceSerialLocked,
    deviceSerialCustom: resolved.deviceSerialCustom,
    persistent: resolved.mode === 'persistent',
  });
  const clock = new DeviceClock(overrides.now, deviceState);
  const audit = new AuditService(db, clock.now);
  const credentials = new CredentialService(deviceState, {
    login: resolved.login,
    password: resolved.password,
  });
  const ntp = new NtpService(deviceState);
  // Sessions run on the host clock: moving the device clock (set_system_time) must not expire them (#167),
  // unless EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK=1 asks for the device clock.
  const sessions = new SessionService(
    db,
    resolved.sessionsFollowDeviceClock === true ? clock.now : (overrides.now ?? Date.now),
  );
  const logger = new InterceptionLogger(db);

  const pushEngine = new PushEngine({
    config,
    logger,
    httpPost: overrides.pushHttpPost,
    sleep: overrides.pushSleep,
  });

  // Photo storage: injected in-memory store in tests, else disk-backed under the
  // resolved data dir (Req 3.1, 13.3).
  const photos = overrides.photoStorage ?? createPhotoStorage(resolved.dataDir);

  const camera = new CameraService(clock.now);
  const notifier = new MonitorNotifier({
    push: pushEngine,
    config,
    identity,
    now: clock.now,
    photo: () => camera.accessPhoto(),
  });
  // Every write to access_logs / templates / cards / alarm_logs is reported to the Monitor.
  const objectStore = new ObjectStore(
    db,
    (changes) => {
      notifier.dao(changes);
    },
    () => notifier.wantsDao(),
  );
  audit.onRecord((entry) => {
    if (entry.category === 'usb') {
      notifier.usbDrive(entry.message);
    }
  });
  const users = new UserRepository(db, photos, clock.now, objectStore);

  const simulation = new SimulationService({
    notifier,
    pushEngine,
    users,
    identity,
    now: clock.now,
  });

  // Admin repositories over the same DrizzleDb.
  const groupRepository = new GroupRepository(db);
  const portalRepository = new PortalRepository(db);
  const timeZoneRepository = new TimeZoneRepository(db);
  const accessRuleRepository = new AccessRuleRepository(db);
  const accessLogs = new AccessLogRepository(db);

  // Admin services (validation + referential integrity).
  const faceTemplates = new FaceTemplateRepository(db);
  const userAdmin = new UserAdminService(users, groupRepository, photos, faceTemplates);
  const groups = new GroupService(groupRepository, users);
  const portals = new PortalService(portalRepository);
  const timeZones = new TimeZoneService(timeZoneRepository);
  const accessRules = new AccessRuleService(
    accessRuleRepository,
    groupRepository,
    timeZoneRepository,
    portalRepository,
  );
  const dashboard = new DashboardService(
    users,
    groupRepository,
    accessRuleRepository,
    portalRepository,
    accessLogs,
  );

  const hardware = new DeviceHardware({
    config,
    objects: objectStore,
    accessLogs: users,
    notifier,
    now: clock.now,
    identity,
    deviceModel: resolved.deviceModel,
    schedule: overrides.hardwareSchedule,
  });
  // `system` is built below; licensing only calls it later, when a request arrives.
  const capacity: CapacityService = new CapacityService({
    state: deviceState,
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
    // Licensing wipes the data and reboots, like a factory reset that keeps the configuration.
    wipeAndReboot: (): Promise<void> => system.factoryReset({ keep_all_config: true }),
  });
  const face = new FaceService({
    users,
    userAdmin,
    store: objectStore,
    templates: faceTemplates,
    config,
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
    capacity,
    now: clock.now,
  });
  const operationMode = new OperationModeService({ notifier, config, now: clock.now });
  const deviceHttp = overrides.deviceHttp ?? defaultDeviceHttp;
  const online = new OnlineClientService({
    config,
    store: objectStore,
    users,
    photos,
    camera,
    hardware,
    notifier,
    operationMode,
    logger,
    http: deviceHttp,
    schedule: overrides.hardwareSchedule ?? defaultSchedule,
    identity,
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
    now: clock.now,
  });
  const heartbeat = new MonitorHeartbeat({
    config,
    push: pushEngine,
    schedule: overrides.heartbeatSchedule ?? defaultSchedule,
    identity,
    now: clock.now,
  });
  const pushClient = new PushClientService({
    config,
    sessions,
    logger,
    http: deviceHttp,
    schedule: overrides.hardwareSchedule ?? defaultSchedule,
    identity,
    strictPeriod: resolved.pushStrictPeriod === true,
  });
  const enrollment = new EnrollmentService({
    onFaceTemplate: (userId, template) => {
      online.faceTemplateCreated(userId, template).catch(() => undefined);
    },
    onFaceImage: (userId, image) => {
      online.faceCreated(userId, image).catch(() => undefined);
    },
    notifier,
    config,
    face,
    users,
    store: objectStore,
    identity,
    deviceModel: resolved.deviceModel,
    schedule: overrides.hardwareSchedule ?? defaultSchedule,
    // The camera's idle frame is a 1x1 blank; an automatic capture needs a face-sized frame.
    autoCapture: () => syntheticPng(320, 320, 1),
  });
  const accessControl = new AccessControlService({
    config,
    store: objectStore,
    users,
    timeZones: timeZoneRepository,
    face,
    photos,
    camera,
    hardware,
    notifier,
    operationMode,
    online,
    schedule: overrides.hardwareSchedule ?? defaultSchedule,
    identity,
    deviceModel: resolved.deviceModel,
    now: clock.now,
  });
  const extras = new ExtrasService({
    config,
    notifier,
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
    sipEnabled: () => capacity.sipEnabled(),
    now: clock.now,
    // Persistent mode keeps the files in the data volume; ephemeral mode starts empty every run.
    storage:
      overrides.assetStorage ?? createAssetStorage(resolved.dataDir, { fresh: resolved.mode === 'ephemeral' }),
  });
  const network = new NetworkService({
    state: deviceState,
    firmwareLine: resolved.firmwareLine,
    defaults: DEVICE_ADDRESS,
  });
  const system: SystemService = new SystemService({
    db,
    config,
    sessions,
    clock,
    audit,
    state: deviceState,
    credentials,
    objectStore,
    photos,
    hardware,
    peripherals: [camera, enrollment, operationMode, online, pushClient, accessControl, extras],
    capacity,
    network,
    identity,
    info: {
      deviceModel: resolved.deviceModel,
      firmwareVersion: resolved.firmwareVersion,
      firmwareLine: resolved.firmwareLine,
      webServerPort: resolved.port,
    },
  });
  const oem = new OemService(deviceState, config, resolved.firmwareVersion);
  const redirect = new RedirectService(
    db,
    { identity, address: DEVICE_ADDRESS.ip },
    overrides.redirectHttp,
  );
  const exports = new ExportService({
    store: objectStore,
    audit,
    now: clock.now,
    identity,
    ...(resolved.afdEmployer === undefined ? {} : { employer: resolved.afdEmployer }),
  });
  const diagnostics = new DiagnosticsService({
    config,
    audit,
    reachable: () => hardware.connectionReachable(),
    now: clock.now,
  });
  audit.record('boot', 'System boot');

  return {
    firmwareLine: resolved.firmwareLine,
    capacity,
    extras,
    network,
    config,
    deviceState,
    identity,
    clock,
    audit,
    credentials,
    ntp,
    system,
    oem,
    exports,
    redirect,
    sessions,
    logger,
    pushEngine,
    objectStore,
    users,
    simulation,
    hardware,
    diagnostics,
    notifier,
    operationMode,
    online,
    heartbeat,
    pushClient,
    accessControl,
    camera,
    face,
    faceTemplates,
    enrollment,
    photos,
    groups,
    portals,
    timeZones,
    accessRules,
    userAdmin,
    dashboard,
    accessLogs,
  };
}

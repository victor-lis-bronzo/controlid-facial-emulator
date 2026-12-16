/**
 * Bootstrap / StateMode selector for the Control-iD Facial Emulator.
 *
 * Resolves startup configuration from the environment, selects the state mode
 * (ephemeral vs persistent), verifies the persistent volume, opens the store,
 * and seeds the documented configuration defaults — all BEFORE the server would
 * bind a port (Req 9.4). This module is deliberately free of any HTTP/Fastify
 * concern (that lives in the composition root / `main.ts`, task 14.1) and does
 * not itself bind a port.
 *
 * Behavior grounded in the design's "Bootstrap / StateMode selector",
 * "Configuration and Deployment → Environment variables", the Error Handling
 * table, and Requirements 9.3–9.6 and 10.4:
 *
 *   - `EMULATOR_STATE_MODE` (persistent|ephemeral; default ephemeral with a
 *     warning when unset/unknown — Req 9.6).
 *   - `EMULATOR_DB_PATH` (default `/data/emulator.sqlite`).
 *   - `EMULATOR_PORT` (default 8080; 1–65535; invalid → fatal startup error,
 *     Req 10.4).
 *   - `EMULATOR_DEVICE_ID` (default: a generated synthetic integer id; validated
 *     as an integer when set).
 *   - `EMULATOR_LOGIN` / `EMULATOR_PASSWORD` (default `admin`; ≤ 64 chars).
 *   - `EMULATOR_DEVICE_MODEL` (`idface` | `idface-max`; default `idface`; any
 *     other value is a fatal startup error). Scopes the configuration catalog
 *     and drives `system_information.fcgi`.
 *   - `EMULATOR_DEVICE_SERIAL` / `EMULATOR_FIRMWARE_VERSION` (optional fake
 *     serial number / `major.minor.patch` firmware for `system_information`).
 *
 * A persistent volume that is missing or unwritable aborts startup with a clear
 * error so the caller can exit non-zero without listening (Req 9.5, 10.4).
 *
 * See design.md → "Bootstrap / StateMode selector" and "Error Handling".
 */
import { access, constants, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createDb, type DrizzleDb } from '../db/connection.js';
import { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { ConfigService } from '../services/config-service.js';
import { DEVICE_MODELS, type DeviceModel } from '../shared/config-catalog.js';
import {
  DEVICE_ID_STATE_KEY,
  DEVICE_SERIAL_CUSTOM_STATE_KEY,
  DEVICE_SERIAL_STATE_KEY,
  isValidSerial,
} from '../services/device-identity.js';
import { firmwareLineOf, serialPrefix, type FirmwareLine } from '../shared/firmware-line.js';

/** The two supported storage modes. */
export type StateMode = 'ephemeral' | 'persistent';

/**
 * The environment shape read at startup. Structurally identical to
 * `NodeJS.ProcessEnv` (a string-keyed map of optional string values), declared
 * locally so the module does not depend on the ambient `NodeJS` namespace and
 * accepts `process.env` directly.
 */
export type EmulatorEnv = Record<string, string | undefined>;

/** Documented default SQLite file path for persistent mode. */
export const DEFAULT_DB_PATH = '/data/emulator.sqlite';
/** Documented default listen port. */
export const DEFAULT_PORT = 8080;
/** Documented default admin credentials (mirror the device defaults). */
export const DEFAULT_LOGIN = 'admin';
export const DEFAULT_PASSWORD = 'admin';
/** Maximum length for the admin login/password (Req 2.1 field bound). */
export const MAX_CREDENTIAL_LENGTH = 64;
/** Valid TCP port range. */
const MIN_PORT = 1;
const MAX_PORT = 65535;

/**
 * A fully-resolved, validated startup configuration. `warnings` collects any
 * non-fatal advisories (e.g. defaulting to ephemeral, Req 9.6) so the caller can
 * surface them however it likes.
 */
export interface ResolvedConfig {
  mode: StateMode;
  dbPath: string;
  /**
   * Root data directory under which the `photos/` subfolder is created
   * (Req 13.3). Derived from `EMULATOR_DATA_DIR` when set; otherwise in
   * persistent mode it is the directory of `dbPath` (the mounted volume, so
   * stored photos survive restarts alongside the SQLite file), and in ephemeral
   * mode it is a writable per-run temp directory (the default `dbPath` parent
   * `/data` is the persistent volume mountpoint and is neither present nor
   * writable for the non-root runtime user when no volume is mounted, which is
   * exactly the ephemeral case).
   */
  dataDir: string;
  port: number;
  deviceId: number;
  login: string;
  password: string;
  /**
   * `EMULATOR_PUSH_STRICT_PERIOD=1`: in Push mode always wait `push_request_period` between polls,
   * even right after a command ran (issue #146). Off by default.
   */
  pushStrictPeriod?: boolean;
  /** `EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK=1`: sessions expire on the device clock (`set_system_time`). Off by default. */
  sessionsFollowDeviceClock?: boolean;
  /** Employer data of the AFD header (`EMULATOR_AFD_EMPLOYER_*`); absent = the zeroed header. */
  afdEmployer?: AfdEmployer;
  /** Emulated hardware (`EMULATOR_DEVICE_MODEL`). */
  deviceModel: DeviceModel;
  /** Fake serial number reported by `system_information.fcgi`. */
  deviceSerial: string;
  /** `EMULATOR_DEVICE_ID` fixes the device id: read-only in the panel and never stored. */
  deviceIdLocked?: boolean;
  /** `EMULATOR_DEVICE_SERIAL` fixes the serial: read-only in the panel and never stored. */
  deviceSerialLocked?: boolean;
  /** The serial was typed by hand in the panel (restored from Device State), so it no longer follows the id. */
  deviceSerialCustom?: boolean;
  /** Fake firmware version (`major.minor.patch`) reported by `system_information.fcgi`. */
  firmwareVersion: string;
  /** Firmware line (V6/V7/V8) derived from {@link firmwareVersion}. */
  firmwareLine: FirmwareLine;
  warnings: string[];
}

/** Default firmware version reported per model (mock; the docs give no canonical value). */
export const DEFAULT_FIRMWARE: Record<DeviceModel, string> = {
  idface: '6.24.0',
  'idface-max': '7.14.0',
};

/**
 * Thrown when startup configuration is invalid and the process must abort with a
 * non-zero exit code without listening (Req 10.4, 9.5). The message names the
 * specific offending item.
 */
export class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapError';
    // Restore prototype chain for reliable `instanceof` across transpilation.
    Object.setPrototypeOf(this, BootstrapError.prototype);
  }
}

/**
 * Resolve the state mode from the environment (Req 9.6).
 *
 * - `persistent` / `ephemeral` (case-insensitive) are honored.
 * - Unset or unknown values default to `ephemeral` and produce a warning
 *   describing that the default was applied.
 */
export function resolveMode(env: EmulatorEnv): {
  mode: StateMode;
  warning?: string;
} {
  const raw = env.EMULATOR_STATE_MODE;

  if (raw === undefined || raw.trim() === '') {
    return {
      mode: 'ephemeral',
      warning:
        'EMULATOR_STATE_MODE is not set; defaulting to ephemeral state mode.',
    };
  }

  const normalized = raw.trim().toLowerCase();
  if (normalized === 'persistent' || normalized === 'ephemeral') {
    return { mode: normalized };
  }

  return {
    mode: 'ephemeral',
    warning: `EMULATOR_STATE_MODE has an unrecognized value "${raw}"; defaulting to ephemeral state mode.`,
  };
}

/**
 * Generate a synthetic device id when `EMULATOR_DEVICE_ID` is unset. The device
 * emits this id in webhook payloads; any positive integer is acceptable for
 * fidelity, so a random 6–7 digit value is used.
 */
function generateDeviceId(): number {
  // Range keeps it within a device-like 6–7 digit id and safely integral.
  return 100000 + Math.floor(Math.random() * 900000);
}

/**
 * Parse and validate the full startup configuration from the environment.
 *
 * Fatal problems (invalid port, non-integer device id, over-length credentials)
 * throw {@link BootstrapError} so the caller can exit non-zero (Req 10.4).
 * Non-fatal advisories (mode defaulting) are collected in `warnings`.
 */
export function resolveConfig(env: EmulatorEnv): ResolvedConfig {
  const warnings: string[] = [];

  const { mode, warning } = resolveMode(env);
  if (warning !== undefined) {
    warnings.push(warning);
  }

  const dbPathRaw = env.EMULATOR_DB_PATH;
  const dbPath =
    dbPathRaw !== undefined && dbPathRaw.trim() !== ''
      ? dbPathRaw.trim()
      : DEFAULT_DB_PATH;

  // Data dir for stored photos (Req 13.3):
  //   1. explicit EMULATOR_DATA_DIR when set;
  //   2. else, in persistent mode, the DB file's directory — the mounted volume,
  //      so photos persist alongside the SQLite file across restarts;
  //   3. else, in ephemeral mode, a writable per-run temp directory. The default
  //      persistent `dbPath` parent (`/data`) is a volume mountpoint that is not
  //      present/writable for the non-root user when no volume is mounted, so
  //      deriving the ephemeral photo dir from it breaks photo upload. Ephemeral
  //      storage is discardable by definition, so a temp dir is the right home.
  const dataDirRaw = env.EMULATOR_DATA_DIR;
  const dataDir =
    dataDirRaw !== undefined && dataDirRaw.trim() !== ''
      ? dataDirRaw.trim()
      : mode === 'persistent'
        ? dirname(dbPath)
        : join(tmpdir(), 'controlid-emulator-data');

  const port = parsePort(env.EMULATOR_PORT);
  const deviceId = parseDeviceId(env.EMULATOR_DEVICE_ID);
  const login = parseCredential('EMULATOR_LOGIN', env.EMULATOR_LOGIN, DEFAULT_LOGIN);
  const password = parseCredential(
    'EMULATOR_PASSWORD',
    env.EMULATOR_PASSWORD,
    DEFAULT_PASSWORD,
  );

  const deviceModel = parseDeviceModel(env.EMULATOR_DEVICE_MODEL);
  const firmwareVersion = parseFirmware(env.EMULATOR_FIRMWARE_VERSION, deviceModel);
  const firmwareLine = firmwareLineOf(firmwareVersion, deviceModel);
  const deviceSerial = parseSerial(env.EMULATOR_DEVICE_SERIAL, deviceModel, firmwareLine, deviceId);

  return {
    mode,
    dbPath,
    dataDir,
    port,
    deviceId,
    deviceIdLocked: isSet(env.EMULATOR_DEVICE_ID),
    deviceSerialLocked: isSet(env.EMULATOR_DEVICE_SERIAL),
    login,
    password,
    pushStrictPeriod: /^(1|true|yes)$/i.test((env.EMULATOR_PUSH_STRICT_PERIOD ?? '').trim()),
    sessionsFollowDeviceClock: /^(1|true|yes)$/i.test((env.EMULATOR_SESSIONS_FOLLOW_DEVICE_CLOCK ?? '').trim()),
    afdEmployer: parseAfdEmployer(env),
    deviceModel,
    deviceSerial,
    firmwareVersion,
    firmwareLine,
    warnings,
  };
}

function isSet(raw: string | undefined): boolean {
  return raw !== undefined && raw.trim() !== '';
}

/** Parse/validate `EMULATOR_DEVICE_MODEL`; default `idface`. */
function parseDeviceModel(raw: string | undefined): DeviceModel {
  if (raw === undefined || raw.trim() === '') {
    return 'idface';
  }
  const normalized = raw.trim().toLowerCase().replace(/[\s_]+/g, '-');
  const model = DEVICE_MODELS.find((m) => m === normalized);
  if (model === undefined) {
    throw new BootstrapError(
      `Invalid EMULATOR_DEVICE_MODEL "${raw}": expected one of ${DEVICE_MODELS.join(', ')}.`,
    );
  }
  return model;
}

/** Employer data written in the AFD header. `document` is a CNPJ (14 digits) or a CPF (11). */
export interface AfdEmployer {
  document: string;
  cei: string;
  name: string;
}

/** `EMULATOR_AFD_EMPLOYER_ID` / `_CEI` / `_NAME`; `undefined` when none is set. */
function parseAfdEmployer(env: Record<string, string | undefined>): AfdEmployer | undefined {
  const id = (env.EMULATOR_AFD_EMPLOYER_ID ?? '').trim();
  const cei = (env.EMULATOR_AFD_EMPLOYER_CEI ?? '').trim();
  // The header is fixed-width and CRC'd as latin1: accents are folded to ASCII (INDÚSTRIA -> INDUSTRIA)
  // so each character stays one byte, and anything else non-printable is refused.
  const name = (env.EMULATOR_AFD_EMPLOYER_NAME ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim();
  if (id === '' && cei === '' && name === '') {
    return undefined;
  }
  const digits = (raw: string): string => raw.replace(/[.\-/\s]/g, '');
  const document = digits(id);
  if (document !== '' && !/^(\d{11}|\d{14})$/.test(document)) {
    throw new BootstrapError(
      `Invalid EMULATOR_AFD_EMPLOYER_ID "${id}": expected a CPF (11 digits) or a CNPJ (14 digits).`,
    );
  }
  const ceiDigits = digits(cei);
  if (!/^\d{0,12}$/.test(ceiDigits)) {
    throw new BootstrapError(`Invalid EMULATOR_AFD_EMPLOYER_CEI "${cei}": expected up to 12 digits.`);
  }
  if (name.length > 150) {
    throw new BootstrapError('Invalid EMULATOR_AFD_EMPLOYER_NAME: at most 150 characters.');
  }
  if (!/^[\x20-\x7E]*$/.test(name)) {
    throw new BootstrapError(
      'Invalid EMULATOR_AFD_EMPLOYER_NAME: only printable ASCII (accents are folded; no control characters).',
    );
  }
  return { document, cei: ceiDigits, name };
}

/** `EMULATOR_DEVICE_SERIAL` when set; otherwise the docs' serial prefix for the model/line plus the device id. */
function parseSerial(
  raw: string | undefined,
  model: DeviceModel,
  line: FirmwareLine,
  deviceId: number,
): string {
  if (raw !== undefined && raw.trim() !== '') {
    return raw.trim();
  }
  return `${serialPrefix(model, line)}${String(deviceId).padStart(10, '0')}`;
}

/** `EMULATOR_FIRMWARE_VERSION` when set (`major.minor.patch`); otherwise the model default. */
function parseFirmware(raw: string | undefined, model: DeviceModel): string {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_FIRMWARE[model];
  }
  const version = raw.trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new BootstrapError(
      `Invalid EMULATOR_FIRMWARE_VERSION "${raw}": expected major.minor.patch (e.g. 7.14.0).`,
    );
  }
  return version;
}

/** Parse/validate `EMULATOR_PORT`; default 8080; must be an integer in 1–65535. */
function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_PORT;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new BootstrapError(
      `Invalid EMULATOR_PORT "${raw}": port must be an integer between ${String(MIN_PORT)} and ${String(MAX_PORT)}.`,
    );
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new BootstrapError(
      `Invalid EMULATOR_PORT "${raw}": port must be an integer between ${String(MIN_PORT)} and ${String(MAX_PORT)}.`,
    );
  }
  return port;
}

/** Parse/validate `EMULATOR_DEVICE_ID`; default synthetic; must be an integer when set. */
function parseDeviceId(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return generateDeviceId();
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new BootstrapError(
      `Invalid EMULATOR_DEVICE_ID "${raw}": device id must be a positive integer.`,
    );
  }
  const deviceId = Number(trimmed);
  if (!Number.isInteger(deviceId) || deviceId <= 0) {
    throw new BootstrapError(
      `Invalid EMULATOR_DEVICE_ID "${raw}": device id must be a positive integer.`,
    );
  }
  return deviceId;
}

/** Parse/validate an admin credential; default when unset; must be ≤ 64 chars. */
function parseCredential(
  name: string,
  raw: string | undefined,
  fallback: string,
): string {
  if (raw === undefined) {
    return fallback;
  }
  if (raw.length > MAX_CREDENTIAL_LENGTH) {
    throw new BootstrapError(
      `Invalid ${name}: must be at most ${String(MAX_CREDENTIAL_LENGTH)} characters.`,
    );
  }
  return raw;
}

/**
 * Verify that the persistent SQLite file at `path` can be created and written
 * (Req 9.5). The parent directory (typically a mounted volume) must already
 * exist and be writable; a missing volume dir is a fatal condition and is NOT
 * created for the caller. When the parent exists and is writable, the file
 * itself is opened for append to confirm write access (creating it if absent,
 * which is reasonable).
 *
 * @throws BootstrapError when the parent directory is missing or unwritable, or
 *   when the file cannot be opened for writing.
 */
export async function ensureVolumeWritable(path: string): Promise<void> {
  const parent = dirname(path);

  // The parent directory (mounted volume) must already exist and be writable.
  try {
    await access(parent, constants.W_OK);
  } catch {
    throw new BootstrapError(
      `Persistent mode requires a writable storage volume, but the directory "${parent}" is missing or not writable. Mount a writable volume for the database path "${path}".`,
    );
  }

  // Confirm the DB file itself can be opened for writing (create if absent).
  try {
    const handle = await open(path, 'a');
    await handle.close();
  } catch {
    throw new BootstrapError(
      `Persistent mode cannot open the database file "${path}" for writing. Verify the mounted volume is writable.`,
    );
  }
}

/**
 * Open the storage backend for the resolved configuration, applying the selected
 * mode (Req 9.4). Ephemeral opens an in-memory DB; persistent verifies the
 * volume first (Req 9.5) then opens the file. `createTables` is invoked by
 * `createDb`.
 *
 * @throws BootstrapError (via {@link ensureVolumeWritable}) when a persistent
 *   volume is missing/unwritable.
 */
export async function openStore(resolved: ResolvedConfig): Promise<DrizzleDb> {
  if (resolved.mode === 'ephemeral') {
    return createDb({ mode: 'ephemeral' });
  }
  await ensureVolumeWritable(resolved.dbPath);
  return createDb({ mode: 'persistent', filePath: resolved.dbPath });
}

/**
 * Seed the documented configuration defaults when the store has never been
 * written (Req 9.3). `ConfigService.get` already merges defaults on read, so
 * seeding only inserts the defaults of modules that have no stored row yet;
 * modules with persisted values are left untouched.
 */
export async function initDefaultsIfEmpty(config: ConfigService): Promise<void> {
  for (const module of config.modules()) {
    // Persists the module's documented defaults only when it was never
    // written, so existing (persisted) values are preserved.
    await config.seedDefaults(module);
  }
}

/** The ready-to-serve result of a successful {@link bootstrap}. */
export interface BootstrapResult {
  resolved: ResolvedConfig;
  db: DrizzleDb;
}

/** Optional hooks for {@link bootstrap} (used mainly for testing). */
export interface BootstrapOptions {
  /** Sink for warnings; defaults to `console.warn`. */
  onWarning?: (message: string) => void;
}

export { DEVICE_ID_STATE_KEY };

/**
 * In persistent mode, reuse the identity stored by an earlier start instead of drawing a new
 * one, and store the generated device id the first time. `EMULATOR_DEVICE_ID` /
 * `EMULATOR_DEVICE_SERIAL` always win and are never stored. A stored serial typed by hand in
 * the panel is kept; otherwise the serial follows the device id.
 */
export function adoptPersistedDeviceId(
  resolved: ResolvedConfig,
  env: EmulatorEnv,
  db: DrizzleDb,
): ResolvedConfig {
  if (resolved.mode !== 'persistent') {
    return resolved;
  }
  const idFixed = isSet(env.EMULATOR_DEVICE_ID);
  const serialFixed = isSet(env.EMULATOR_DEVICE_SERIAL);
  const state = new DeviceStateRepository(db);

  let deviceId = resolved.deviceId;
  if (!idFixed) {
    const saved = state.get(DEVICE_ID_STATE_KEY);
    if (saved === undefined || !/^\d+$/.test(saved) || Number(saved) <= 0) {
      state.set(DEVICE_ID_STATE_KEY, String(resolved.deviceId));
    } else {
      deviceId = Number(saved);
    }
  }

  let deviceSerial = resolved.deviceSerial;
  let deviceSerialCustom = false;
  if (!serialFixed) {
    const savedSerial = state.get(DEVICE_SERIAL_STATE_KEY);
    if (
      state.get(DEVICE_SERIAL_CUSTOM_STATE_KEY) === '1' &&
      savedSerial !== undefined &&
      isValidSerial(savedSerial)
    ) {
      deviceSerial = savedSerial;
      deviceSerialCustom = true;
    } else {
      deviceSerial = parseSerial(undefined, resolved.deviceModel, resolved.firmwareLine, deviceId);
    }
  }
  return { ...resolved, deviceId, deviceSerial, deviceSerialCustom };
}

/**
 * Top-level orchestration (Req 9.3, 9.4, 9.5, 10.4).
 *
 * Resolves and validates the configuration (collecting warnings), opens the
 * store applying the selected mode BEFORE any port would be bound, and seeds the
 * documented defaults when the store is empty. Fatal validation problems throw a
 * {@link BootstrapError} with a specific message so the caller can exit non-zero
 * without listening. This function neither imports Fastify nor binds a port.
 */
export async function bootstrap(
  env: EmulatorEnv,
  options: BootstrapOptions = {},
): Promise<BootstrapResult> {
  const emitWarning =
    options.onWarning ??
    ((message: string) => {
      console.warn(message);
    });

  // Resolve + validate configuration. Fatal problems throw BootstrapError.
  const initial = resolveConfig(env);

  for (const warning of initial.warnings) {
    emitWarning(warning);
  }

  // Apply the selected storage mode (verifying the volume for persistent) BEFORE
  // the server would bind — the store must be ready first (Req 9.4).
  const db = await openStore(initial);

  // A generated device id is kept across restarts in persistent mode (issue #145).
  const resolved = adoptPersistedDeviceId(initial, env, db);

  // Seed documented defaults when the store is empty (Req 9.3).
  const configService = new ConfigService(db, {
    deviceModel: resolved.deviceModel,
    firmwareLine: resolved.firmwareLine,
  });
  await initDefaultsIfEmpty(configService);

  return { resolved, db };
}

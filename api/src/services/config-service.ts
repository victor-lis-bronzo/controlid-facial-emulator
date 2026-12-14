/**
 * ConfigService — configuration persistence for the Control-iD Facial Emulator.
 *
 * Stores configuration per module as a JSON blob in the `config` table (module
 * primary key, serialized `Record<string, unknown>`, ISO 8601 UTC `updatedAt`).
 *
 * What is recognized, its default, and how each value is validated is NOT coded
 * here: it comes from the data-driven parameter catalog
 * (`shared/config-catalog.ts`), filtered to the emulated device model (iDFace or
 * iDFace Max). Reads merge the persisted store over the documented defaults so
 * every recognized key always resolves to a value (Req 3.4). Writes are
 * all-or-nothing: the entire patch is validated before anything is persisted,
 * and a {@link ValidationError} naming the rejected key is thrown when any
 * module, key, or value is invalid — leaving the store unchanged (Req 3.2).
 * Successful writes merge each module patch over the currently-stored values
 * with last-write-wins replace semantics (Req 3.6); values are stored
 * normalized to the catalog type.
 *
 * This is a pure service over the DB — no Fastify/HTTP concerns live here.
 *
 * See design.md → "Components and Interfaces → ConfigService",
 * "Data Models → config", and Correctness Properties 1, 6, 8.
 */
import { eq } from 'drizzle-orm';
import type { DrizzleDb } from '../db/connection.js';
import { config } from '../db/schema.js';
import {
  catalogFor,
  defaultsFor,
  DEFAULT_LINE,
  type ConfigPatch,
  type DeviceModel,
  type FirmwareLine,
  type MonitorConfig,
  type ParamSpec,
} from '../shared/index.js';
import { normalizeParam } from './param-validation.js';

/**
 * Thrown when a configuration write is rejected. Carries the offending
 * `module`/`key` so callers (and the `.fcgi` layer) can report exactly which
 * value failed validation (Req 3.2).
 */
export class ValidationError extends Error {
  /** The module the rejected key belongs to (e.g. `'monitor'`). */
  readonly module: string;
  /** The rejected configuration key, or `undefined` when the module itself is unknown. */
  readonly key?: string;

  constructor(message: string, module: string, key?: string) {
    super(message);
    this.name = 'ValidationError';
    this.module = module;
    this.key = key;
    // Restore prototype chain for reliable `instanceof` across transpilation.
    Object.setPrototypeOf(this, ValidationError.prototype);
  }
}

/** The recognized keys of the `monitor` module (exactly the MonitorConfig keys). */
const MONITOR_KEYS: readonly (keyof MonitorConfig)[] = [
  'request_timeout',
  'hostname',
  'port',
  'path',
  'alive_interval',
  'enable_photo_upload',
  'infer',
  'inform_access_event_id',
];

/** Options for {@link ConfigService}. */
export interface ConfigServiceOptions {
  /** Emulated hardware; scopes which catalog rows apply. Default: `idface`. */
  deviceModel?: DeviceModel;
  /** Firmware line; gates the rows that exist only on some lines. Default: the model's. */
  firmwareLine?: FirmwareLine;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/**
 * Reads and writes emulator configuration, filling documented defaults for
 * unset keys and validating every write all-or-nothing against the catalog.
 */
export class ConfigService {
  readonly deviceModel: DeviceModel;
  readonly firmwareLine: FirmwareLine;
  private readonly catalog: Map<string, Map<string, ParamSpec>>;
  private readonly defaults: Record<string, Record<string, string | number>>;

  constructor(
    private readonly db: DrizzleDb,
    options: ConfigServiceOptions = {},
  ) {
    this.deviceModel = options.deviceModel ?? 'idface';
    this.firmwareLine = options.firmwareLine ?? DEFAULT_LINE[this.deviceModel];
    this.catalog = catalogFor(this.deviceModel, this.firmwareLine);
    this.defaults = defaultsFor(this.deviceModel, this.firmwareLine);
  }

  /**
   * Return the stored values for `module` merged over the documented defaults.
   * Unset recognized keys fall back to the module's default (Req 3.4); persisted
   * values take precedence. When `keys` is supplied, only those keys are
   * returned.
   *
   * @throws ValidationError when `module` is not a recognized module.
   */
  async get(module: string, keys?: string[]): Promise<Record<string, unknown>> {
    const defaults = this.defaults[module];
    if (!this.catalog.has(module) || defaults === undefined) {
      throw new ValidationError(
        `Unrecognized configuration module: ${module}`,
        module,
      );
    }

    const stored = await this.readModule(module);
    const known = this.catalog.get(module) as Map<string, ParamSpec>;
    const merged: Record<string, unknown> = { ...defaults };
    for (const [key, value] of Object.entries(stored)) {
      if (known.has(key)) {
        merged[key] = value;
      }
    }

    if (keys === undefined) {
      return merged;
    }

    const selected: Record<string, unknown> = {};
    for (const key of keys) {
      if (Object.hasOwn(merged, key)) {
        selected[key] = merged[key];
      }
    }
    return selected;
  }

  /**
   * Validate and persist a configuration patch, all-or-nothing (Req 3.2).
   *
   * Every module, key, and value is validated first. If any module or key is
   * unrecognized (or not available on this device model), a read-only key is
   * written, or any value fails type/range validation, a
   * {@link ValidationError} identifying the rejected key is thrown and NOTHING
   * is written. On success, each module patch is merged over the currently
   * stored module values (last-write-wins, Req 3.6) and persisted with a fresh
   * `updatedAt`.
   */
  async set(patch: ConfigPatch): Promise<void> {
    const normalized = this.validate(patch, false);
    await this.persist(normalized);
  }

  /**
   * Like {@link set} but allowed to write read-only keys (e.g.
   * `general.oem_approved_fw`, which only `set_oem_approved_fw.fcgi` may change).
   * For internal callers only.
   */
  async writeInternal(patch: ConfigPatch): Promise<void> {
    const normalized = this.validate(patch, true);
    await this.persist(normalized);
  }

  /** Validate every entry; returns the normalized patch. Throws on the first failure. */
  private validate(
    patch: ConfigPatch,
    allowReadOnly: boolean,
  ): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [module, modulePatch] of Object.entries(patch)) {
      const keys = this.catalog.get(module);
      if (keys === undefined) {
        throw new ValidationError(
          `Unrecognized configuration module: ${module}`,
          module,
        );
      }
      if (modulePatch === null || typeof modulePatch !== 'object' || Array.isArray(modulePatch)) {
        throw new ValidationError(
          `Invalid value for module ${module}: must be an object of parameters`,
          module,
        );
      }
      const normalizedModule: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(modulePatch)) {
        const spec = keys.get(key);
        if (spec === undefined) {
          throw new ValidationError(
            `Unrecognized configuration key: ${module}.${key}`,
            module,
            key,
          );
        }
        if (spec.readOnly !== undefined && !allowReadOnly) {
          throw new ValidationError(
            `Invalid value for ${module}.${key}: ${spec.readOnly}`,
            module,
            key,
          );
        }
        const result = normalizeParam(spec, value);
        if (!result.ok) {
          throw new ValidationError(
            `Invalid value for ${module}.${key}: ${result.reason}`,
            module,
            key,
          );
        }
        normalizedModule[key] = result.value;
      }
      out[module] = normalizedModule;
    }
    return out;
  }

  private async persist(patch: Record<string, Record<string, unknown>>): Promise<void> {
    const now = new Date().toISOString();
    for (const [module, modulePatch] of Object.entries(patch)) {
      const stored = await this.readModule(module);
      const nextValues: Record<string, unknown> = { ...stored, ...modulePatch };
      const json = JSON.stringify(nextValues);
      this.db
        .insert(config)
        .values({ module, json, updatedAt: now })
        .onConflictDoUpdate({
          target: config.module,
          set: { json, updatedAt: now },
        })
        .run();
    }
  }

  /**
   * Return a deep clone of the documented defaults for every recognized module
   * (for the emulated device model).
   */
  getDefaults(): Record<string, Record<string, unknown>> {
    return JSON.parse(JSON.stringify(this.defaults)) as Record<string, Record<string, unknown>>;
  }

  /** Names of the recognized modules on this device model. */
  modules(): string[] {
    return [...this.catalog.keys()];
  }

  /**
   * Persist the module's defaults when the module has never been written (Req
   * 9.3). Existing values are never touched.
   */
  async seedDefaults(module: string): Promise<void> {
    const defaults = this.defaults[module];
    if (defaults === undefined || Object.keys(await this.readModule(module)).length > 0) {
      return;
    }
    this.db
      .insert(config)
      .values({ module, json: JSON.stringify(defaults), updatedAt: new Date().toISOString() })
      .onConflictDoNothing()
      .run();
  }

  /** Drop every stored value: all modules read as their documented defaults again. */
  async resetToDefaults(): Promise<void> {
    this.db.delete(config).run();
    for (const module of this.modules()) {
      await this.seedDefaults(module);
    }
  }

  /**
   * Resolve the Push_Target base URL from the `monitor` block (Req 5.1, 5.5).
   *
   * When `hostname`, `port`, and `path` are all present and non-empty, composes
   * `<scheme>://<hostname>:<port>/<path>` (`http` unless the hostname starts with `https://`) — stripping any leading slash from `path`
   * and any trailing slash from the result. Returns `null` when any of the three
   * is empty ("no target configured").
   */
  async resolvePushTarget(): Promise<string | null> {
    const monitor = await this.get('monitor');
    const hostname = monitor.hostname;
    const port = monitor.port;
    const path = monitor.path;

    if (
      !isString(hostname) ||
      !isString(port) ||
      !isString(path) ||
      hostname === '' ||
      port === '' ||
      path === ''
    ) {
      return null;
    }

    const cleanPath = path.replace(/^\/+/, '').replace(/\/+$/, '');
    // `https://host` (or an explicit `http://`) in the hostname picks the scheme; bare hosts stay http.
    const scheme = /^(https?):\/\//i.exec(hostname);
    const host = scheme === null ? hostname : hostname.slice(scheme[0].length);
    const url = `${scheme === null ? 'http' : scheme[1].toLowerCase()}://${host}:${port}/${cleanPath}`;
    return url.replace(/\/+$/, '');
  }

  /** Read and parse the stored JSON blob for a module (empty object when unset). */
  private async readModule(module: string): Promise<Record<string, unknown>> {
    const rows = await this.db
      .select()
      .from(config)
      .where(eq(config.module, module))
      .all();
    const row = rows[0];
    if (!row) {
      return {};
    }
    const parsed: unknown = JSON.parse(row.json);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as Record<string, unknown>;
  }
}

/** Re-export the recognized monitor keys for test generators. */
export { MONITOR_KEYS };

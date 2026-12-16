/**
 * SystemService — the "Sistema" endpoints: system information, reboot, factory
 * reset, system time, administrators and the update-mode / master passwords.
 *
 * Pure over its collaborators (no HTTP). Hardware is mocked per ADR 0002: a
 * reboot only invalidates sessions, restarts the uptime and writes a `boot`
 * audit entry; nothing is dispatched to the monitor.
 */
import type { DeviceIdentityView } from './device-identity.js';
import { randomBytes } from 'node:crypto';
import { users as usersTable } from '../db/schema.js';
import type { DrizzleDb } from '../db/connection.js';
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { ValidationError } from '../repositories/errors.js';
import type { ObjectStore } from '../repositories/object-store.js';
import type { PhotoStorage } from '../repositories/photo-storage.js';
import type { DeviceModel } from '../shared/index.js';
import type { FirmwareLine } from '../shared/firmware-line.js';
import type { AuditService } from './audit-service.js';
import type { ConfigService } from './config-service.js';
import type { CredentialService } from './credential-service.js';
import type { DeviceClock } from './device-clock.js';
import { NTP_SERVERS_KEY } from './ntp-service.js';
import { generateSalt, hashPassword, hashWithSalt } from './password-hash.js';
import type { SessionService } from './session-service.js';

const RECOVERY_PASSWORD_KEY = 'recovery_password';
const MASTER_PASSWORD_KEY = 'master_password';
/** Master password before anyone sets one (mock; the docs do not state it). */
const DEFAULT_MASTER_PASSWORD = 'admin';

const MODEL_INFO: Record<
  DeviceModel,
  { name: string; twoNames: string; faces: number; users: number }
> = {
  idface: { name: 'iDFace', twoNames: 'iDFace', faces: 10000, users: 10000 },
  'idface-max': { name: 'iDFace', twoNames: 'iDFace Max', faces: 100000, users: 100000 },
};

export interface SystemInfoSource {
  deviceModel: DeviceModel;
  firmwareVersion: string;
  firmwareLine: FirmwareLine;
  webServerPort: number;
}

export interface SystemServiceDeps {
  db: DrizzleDb;
  config: ConfigService;
  sessions: SessionService;
  clock: DeviceClock;
  audit: AuditService;
  /** The reader's identity (device id and serial), read on every call. */
  identity: DeviceIdentityView;
  state: DeviceStateRepository;
  credentials: CredentialService;
  objectStore: ObjectStore;
  photos: PhotoStorage;
  info: SystemInfoSource;
  /** Face capacity tiers (`biometrics`); absent = the model's fixed Lite figures. */
  capacity?: { maxFaces(): number; maxPossibleFaces(): number; resetMode(): void };
  /** Saved network settings (`set_system_network`) shown in `network`. */
  network?: { overrides(): Record<string, unknown> };
  /** The mocked hardware: a reboot drops its relay timers, a factory reset clears it. */
  hardware?: { onReboot(): void; reset(): void };
  /** Other mocked parts of the device (camera, enrollment, operation mode) that a reboot / reset touches. */
  peripherals?: { onReboot(): void; reset(): void }[];
}

export interface FactoryResetOptions {
  keep_network_info?: unknown;
  keep_all_config?: unknown;
  keep_osdp_info?: unknown;
}

/** Mock network identity of the emulated device (also what redirect compares against). */
const IDCLOUD_CODE_KEY = 'idcloud_code';

export const DEVICE_ADDRESS = {
  ip: '192.168.0.129',
  netmask: '255.255.255.0',
  gateway: '192.168.0.1',
  primaryDns: '8.8.8.8',
  secondaryDns: '8.8.4.4',
} as const;

function requireIntField(
  input: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
): number {
  const value = input[field];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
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

function optionalBool(options: FactoryResetOptions, field: keyof FactoryResetOptions): boolean {
  const value = options[field];
  if (value === undefined) {
    return false;
  }
  if (typeof value !== 'boolean') {
    throw new ValidationError(`Field '${field}' must be a boolean.`, field);
  }
  return value;
}

/** Milliseconds for `ddmmaaaa` + optional `hhmm` (UTC), or `null` when unset. */
function dstInstant(date: unknown, time: unknown): number | null {
  if (typeof date !== 'string' || !/^\d{8}$/.test(date)) {
    return null;
  }
  const t = typeof time === 'string' && /^\d{4}$/.test(time) ? time : '0000';
  return Date.UTC(
    Number(date.slice(4)),
    Number(date.slice(2, 4)) - 1,
    Number(date.slice(0, 2)),
    Number(t.slice(0, 2)),
    Number(t.slice(2)),
  );
}

export class SystemService {
  constructor(private readonly deps: SystemServiceDeps) {}

  /** `system_information.fcgi`. */
  async information(): Promise<Record<string, unknown>> {
    const { clock, config, info, identity } = this.deps;
    const model = MODEL_INFO[info.deviceModel];
    const general = await config.get('general');

    const now = clock.now();
    const start = dstInstant(
      general.daylight_savings_time_start,
      general.daylight_savings_time_start_time,
    );
    const end = dstInstant(general.daylight_savings_time_end, general.daylight_savings_time_end_time);
    const dstActive = start !== null && end !== null && now >= start && now < end;

    const uptime = Math.floor(clock.uptimeMs() / 1000);
    const idHex = identity.deviceId.toString(16).padStart(6, '0').slice(-6);
    const auth = {
      enabled: false,
      login: '',
      eap_auth: 0,
      inner_auth: 0,
      has_certificate: false,
      uses_certificate: false,
      has_tls_private_key: false,
      has_tls_certificate: false,
    };

    return {
      uptime: {
        days: Math.floor(uptime / 86400),
        hours: Math.floor(uptime / 3600) % 24,
        minutes: Math.floor(uptime / 60) % 60,
        seconds: uptime % 60,
      },
      time: Math.floor(now / 1000),
      daylight_savings_time_active: dstActive,
      memory: {
        disk: { free: 805_306_368, total: 1_073_741_824 },
        ram: { free: 268_435_456, total: 536_870_912 },
      },
      license: { users: model.users, device: 1, type: 0 },
      biometrics: {
        max_num_records: this.deps.capacity?.maxFaces() ?? model.faces,
        max_possible_num_records: this.deps.capacity?.maxPossibleFaces() ?? model.faces,
      },
      network: {
        mac: `00:14:2D:${idHex.slice(0, 2)}:${idHex.slice(2, 4)}:${idHex.slice(4, 6)}`.toUpperCase(),
        ip: DEVICE_ADDRESS.ip,
        netmask: DEVICE_ADDRESS.netmask,
        gateway: DEVICE_ADDRESS.gateway,
        web_server_port: info.webServerPort,
        ssl_enabled: false,
        dhcp_enabled: false,
        ten_mbps: false,
        primary_dns: DEVICE_ADDRESS.primaryDns,
        secondary_dns: DEVICE_ADDRESS.secondaryDns,
        custom_hostname_enabled: false,
        device_hostname: 'controlid',
        self_signed_certificate: true,
        auth802_1x: auth,
        // V6 only.
        ...(info.firmwareLine === 'V6' ? { auto_dns_enabled: true } : {}),
        // V8 only (Wi-Fi).
        ...(info.firmwareLine === 'V8' ?
          {
            ip_wifi: '',
            netmask_wifi: '',
            gateway_wifi: '',
            dhcp_enabled_wifi: true,
            auth802_1x_wifi: auth,
          }
        : {}),
        ...(this.deps.network?.overrides() ?? {}),
      },
      serial: identity.deviceSerial,
      version: info.firmwareVersion,
      device_id: String(identity.deviceId),
      secbox_version: '',
      iDCloud_code: this.deps.state.get(IDCLOUD_CODE_KEY) ?? '',
      online: general.online === 1,
      online_available: true,
      device_name: model.name,
      device_two_names: model.twoNames,
    };
  }

  /** `change_idcloud_code.fcgi`: a new (mock) iDCloud verification code. */
  changeIdCloudCode(): void {
    this.deps.state.set(IDCLOUD_CODE_KEY, randomBytes(4).toString('hex').toUpperCase());
  }

  /** `reboot.fcgi` / `GET /reboot`: sessions end and uptime restarts. */
  async reboot(): Promise<void> {
    await this.deps.sessions.revokeAll();
    this.deps.clock.markBoot();
    this.deps.hardware?.onReboot();
    this.deps.peripherals?.forEach((p) => {
      p.onReboot();
    });
    this.deps.audit.record('boot', 'System rebooted');
  }

  /** `reboot_recovery.fcgi`: like a reboot, flagged as an update-mode boot. */
  async rebootRecovery(): Promise<void> {
    await this.deps.sessions.revokeAll();
    this.deps.clock.markBoot();
    this.deps.hardware?.onReboot();
    this.deps.peripherals?.forEach((p) => {
      p.onReboot();
    });
    this.deps.audit.record('boot', 'System rebooted in update (recovery) mode');
  }

  /**
   * `reset_to_factory_default.fcgi`: wipes all user data (objects, custom
   * objects, photos, logs). Unless `keep_all_config`, the configuration, web
   * credentials, NTP servers and recovery/master passwords also return to their
   * defaults. The OEM code survives, as documented. Always ends sessions.
   */
  async factoryReset(options: FactoryResetOptions): Promise<void> {
    const keepAllConfig = optionalBool(options, 'keep_all_config');
    const keepNetwork = optionalBool(options, 'keep_network_info');
    optionalBool(options, 'keep_osdp_info');
    const { db, objectStore, photos, config, state, credentials } = this.deps;

    // Order: database first (one transaction), photo files afterwards. A failure
    // while deleting files then leaves orphan files, never users pointing at
    // missing images.
    const userIds = db.select({ id: usersTable.id }).from(usersTable).all();
    objectStore.wipeData();
    this.deps.hardware?.reset();
    this.deps.peripherals?.forEach((p) => {
      p.reset();
    });
    this.deps.audit.clear();
    for (const { id } of userIds) {
      await photos.delete(id);
    }

    if (!keepAllConfig) {
      const approved = (await config.get('general', ['oem_approved_fw'])).oem_approved_fw;
      await config.resetToDefaults();
      if (typeof approved === 'string' && approved !== '') {
        // The OEM code is preserved, so is the firmware it approved.
        await config.writeInternal({ general: { oem_approved_fw: approved } });
      }
      state.deleteMany([IDCLOUD_CODE_KEY, NTP_SERVERS_KEY, RECOVERY_PASSWORD_KEY, MASTER_PASSWORD_KEY]);
      if (!keepNetwork) {
        // The saved network and Wi-Fi settings (`set_system_network`, `set_wifi_settings`).
        state.deleteMany(['network', 'wifi']);
      }
      this.deps.capacity?.resetMode();
      credentials.resetToFactory();
      this.deps.clock.reset();
    }

    await this.deps.sessions.revokeAll();
    this.deps.clock.markBoot();
    this.deps.audit.record('boot', 'Factory reset');
  }

  /** `set_system_time.fcgi`: shifts the shared device clock (wall time read as UTC). */
  setSystemTime(input: Record<string, unknown>): void {
    const day = requireIntField(input, 'day', 1, 31);
    const month = requireIntField(input, 'month', 1, 12);
    const year = requireIntField(input, 'year', 1970, 2099);
    const hour = requireIntField(input, 'hour', 0, 23);
    const minute = requireIntField(input, 'minute', 0, 59);
    const second = requireIntField(input, 'second', 0, 59);
    const ms = Date.UTC(year, month - 1, day, hour, minute, second);
    if (new Date(ms).getUTCDate() !== day) {
      throw new ValidationError(
        `Invalid date: ${String(day)}/${String(month)}/${String(year)} does not exist.`,
        'day',
      );
    }
    this.deps.clock.set(ms);
    this.deps.audit.record('time', `System time changed to ${new Date(ms).toISOString()}`);
  }

  /** `delete_admins.fcgi`: removes every user with the administrator role. */
  async deleteAdmins(): Promise<number> {
    const { changes } = await this.deps.objectStore.destroy('user_roles', { role: '1' });
    return changes;
  }

  /** `recovery_password.fcgi`: set / remove / query the update-mode password. */
  recoveryPassword(input: Record<string, unknown>): { enabled: boolean } {
    const { state } = this.deps;
    if (input.password !== undefined) {
      const password = input.password;
      if (typeof password !== 'string' || !/^\d{6}$/.test(password) || password === '001818') {
        throw new ValidationError('Invalid recovery password (6 digits expected)', 'password');
      }
      const salt = generateSalt();
      state.set(
        RECOVERY_PASSWORD_KEY,
        JSON.stringify({ salt, hash: hashWithSalt(password, salt) }),
      );
    } else if (input.enabled !== undefined) {
      if (input.enabled !== false) {
        throw new ValidationError(
          'Invalid enabled (only false is accepted, use password to enable)',
          'enabled',
        );
      }
      state.delete(RECOVERY_PASSWORD_KEY);
    }
    return { enabled: state.get(RECOVERY_PASSWORD_KEY) !== undefined };
  }

  /**
   * `master_password.fcgi`: with `password`, sets a new master password and
   * returns `undefined`; without, returns the current hash and salt.
   */
  masterPassword(input: Record<string, unknown>): { hash: string; salt: string } | undefined {
    const { state } = this.deps;
    if (input.password !== undefined) {
      const password = input.password;
      if (typeof password !== 'string' || password === '' || password.length > 64) {
        throw new ValidationError(
          "Field 'password' must be a non-empty string of at most 64 characters.",
          'password',
        );
      }
      const hashed = hashPassword(password);
      state.set(MASTER_PASSWORD_KEY, JSON.stringify({ hash: hashed.password, salt: hashed.salt }));
      return undefined;
    }
    let raw = state.get(MASTER_PASSWORD_KEY);
    if (raw === undefined) {
      const hashed = hashPassword(DEFAULT_MASTER_PASSWORD);
      raw = JSON.stringify({ hash: hashed.password, salt: hashed.salt });
      state.set(MASTER_PASSWORD_KEY, raw);
    }
    return JSON.parse(raw) as { hash: string; salt: string };
  }
}

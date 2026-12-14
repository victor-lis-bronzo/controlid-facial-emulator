/**
 * Network settings of the emulated reader (#175): `set_system_network`, `check_ip_conflict` and
 * the Wi-Fi API (firmware V8 only). Values are kept in `device_state` and shown by
 * `system_information`, but never applied to the host or the container.
 */
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { ValidationError } from '../repositories/errors.js';
import { NotFoundError } from '../routes/errors.js';
import type { FirmwareLine } from './../shared/firmware-line.js';

const NETWORK_KEY = 'network';
const WIFI_KEY = 'wifi';

/** `set_system_network` results on V8 (docs). */
export const NETWORK_RESULT = {
  invalidIp: 0,
  invalidNetmask: 1,
  invalidGateway: 2,
  invalidPort: 3,
  failure: 4,
  success: 5,
  sslFailure: 6,
  ipUnavailable: 7,
} as const;

/** `set_wifi_settings` results (docs). */
const WIFI_RESULT = { connected: 0, wrongPassword: 1, notFound: 2, timeout: 3, unknown: 4 } as const;

/** The networks the mocked scan finds (`psk` is what the emulator accepts, `''` = open). */
const WIFI_NETWORKS = [
  { ssid: 'Corporativa', bssid: 'a1:b2:c3:d4:e5:f6', freq: 5180, signal: -45, psk: 'senha123' },
  { ssid: 'Visitantes', bssid: 'a1:b2:c3:d4:e5:f7', freq: 2412, signal: -72, psk: '' },
];

const WIFI_SOURCES = ['internal', 'usb', 'disabled'] as const;
type WifiSource = (typeof WIFI_SOURCES)[number];

interface WifiState {
  source: WifiSource;
  ssid: string;
  psk: string;
  connected: boolean;
}

const EMPTY_WIFI: WifiState = { source: 'disabled', ssid: '', psk: '', connected: false };

function ipv4(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(value) &&
    value.split('.').every((part) => Number(part) <= 255)
  );
}

function netmask(value: unknown): value is string {
  if (!ipv4(value)) {
    return false;
  }
  const bits = value
    .split('.')
    .map((part) => Number(part).toString(2).padStart(8, '0'))
    .join('');
  return /^1*0*$/.test(bits);
}

function boolField(input: Record<string, unknown>, key: string): boolean | undefined {
  const value = input[key];
  if (value === undefined) {
    return undefined;
  }
  if (value === true || value === 'true' || value === 1 || value === '1') {
    return true;
  }
  if (value === false || value === 'false' || value === 0 || value === '0') {
    return false;
  }
  throw new ValidationError(`Field '${key}' must be a boolean.`, key);
}

export interface NetworkDeps {
  state: DeviceStateRepository;
  firmwareLine: FirmwareLine;
  /** The values the device boots with (`system_information.network`). */
  defaults: { ip: string; netmask: string; gateway: string; primaryDns: string; secondaryDns: string };
}

export class NetworkService {
  constructor(private readonly deps: NetworkDeps) {}

  private stored(): Record<string, unknown> {
    const raw = this.deps.state.get(NETWORK_KEY);
    return raw === undefined ? {} : (JSON.parse(raw) as Record<string, unknown>);
  }

  private wifi(): WifiState {
    const raw = this.deps.state.get(WIFI_KEY);
    return raw === undefined ? { ...EMPTY_WIFI } : (JSON.parse(raw) as WifiState);
  }

  private requireWifi(): void {
    if (this.deps.firmwareLine !== 'V8') {
      throw new NotFoundError(`The Wi-Fi API is not available on firmware ${this.deps.firmwareLine}.`);
    }
  }

  /** What `system_information.network` overrides with the saved settings. */
  overrides(): Record<string, unknown> {
    const out = { ...this.stored() };
    if (this.deps.firmwareLine === 'V8') {
      const wifi = this.wifi();
      out.ip_wifi = wifi.connected ? '192.168.1.50' : '';
    }
    return out;
  }

  private fail(code: number, message: string, field: string): { result: number } {
    if (this.deps.firmwareLine === 'V8') {
      return { result: code };
    }
    throw new ValidationError(message, field);
  }

  /** `set_system_network.fcgi`: nothing is returned, except `{ result }` on V8. */
  setNetwork(input: Record<string, unknown>): { result: number } | Record<string, never> {
    const current = this.stored();
    const next: Record<string, unknown> = { ...current };
    const text = (key: string, valid: (v: unknown) => v is string, code: number): { result: number } | null => {
      if (input[key] === undefined) {
        return null;
      }
      if (!valid(input[key])) {
        return this.fail(code, `Field '${key}' is not valid.`, key);
      }
      next[key] = input[key];
      return null;
    };
    const failure =
      text('ip', ipv4, NETWORK_RESULT.invalidIp) ??
      text('netmask', netmask, NETWORK_RESULT.invalidNetmask) ??
      text('gateway', ipv4, NETWORK_RESULT.invalidGateway) ??
      text('primary_dns', ipv4, NETWORK_RESULT.failure) ??
      text('secondary_dns', ipv4, NETWORK_RESULT.failure);
    if (failure !== null) {
      return failure;
    }
    if (input.web_server_port !== undefined) {
      const port = input.web_server_port;
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        return this.fail(NETWORK_RESULT.invalidPort, "Field 'web_server_port' must be 1-65535.", 'web_server_port');
      }
      next.web_server_port = port;
    }
    for (const key of [
      'ssl_enabled',
      'self_signed_certificate',
      'dhcp_enabled',
      'ten_mbps',
      'custom_hostname_enabled',
      ...(this.deps.firmwareLine === 'V6' ? ['auto_dns_enabled'] : []),
    ]) {
      const value = boolField(input, key);
      if (value !== undefined) {
        next[key] = value;
      }
    }
    if (input.device_hostname !== undefined) {
      if (typeof input.device_hostname !== 'string' || input.device_hostname.length > 63) {
        throw new ValidationError("Field 'device_hostname' must be a string of at most 63 characters.", 'device_hostname');
      }
      next.device_hostname = input.device_hostname;
    }
    this.deps.state.set(NETWORK_KEY, JSON.stringify(next));
    return this.deps.firmwareLine === 'V8' ? { result: NETWORK_RESULT.success } : {};
  }

  /** `check_ip_conflict.fcgi`: only the other interface's own address can conflict (mock). */
  checkIpConflict(input: Record<string, unknown>): { conflict: boolean } {
    if (!ipv4(input.ip)) {
      throw new ValidationError("Field 'ip' must be an IPv4 address.", 'ip');
    }
    const wired = String(this.stored().ip ?? this.deps.defaults.ip);
    return { conflict: String(input.interface) !== '1' && input.ip === wired };
  }

  // --- Wi-Fi (V8) -----------------------------------------------------------------

  setWifiSource(input: Record<string, unknown>): void {
    this.requireWifi();
    if (typeof input.source !== 'string' || !(WIFI_SOURCES as readonly string[]).includes(input.source)) {
      throw new ValidationError(`Field 'source' must be one of ${WIFI_SOURCES.join(', ')}.`, 'source');
    }
    const source = input.source as WifiSource;
    if (source === this.wifi().source) {
      return; // Same source: the current connection stays.
    }
    this.deps.state.set(WIFI_KEY, JSON.stringify({ ...EMPTY_WIFI, source }));
  }

  wifiScan(): { networks: { ssid: string; bssid: string; freq: number; signal: number }[] } {
    this.requireWifi();
    return {
      networks:
        this.wifi().source === 'disabled' ?
          []
        : WIFI_NETWORKS.map(({ psk: _psk, ...network }) => network),
    };
  }

  setWifiSettings(input: Record<string, unknown>): { result: number } {
    this.requireWifi();
    if (typeof input.ssid !== 'string' || input.ssid === '') {
      throw new ValidationError("Field 'ssid' is required.", 'ssid');
    }
    if (input.psk !== undefined && typeof input.psk !== 'string') {
      throw new ValidationError("Field 'psk' must be a string.", 'psk');
    }
    const state = this.wifi();
    if (state.source === 'disabled') {
      return { result: WIFI_RESULT.unknown };
    }
    const network = WIFI_NETWORKS.find((n) => n.ssid === input.ssid);
    if (network === undefined) {
      return { result: WIFI_RESULT.notFound };
    }
    const psk = typeof input.psk === 'string' ? input.psk : '';
    if (network.psk !== psk) {
      return { result: WIFI_RESULT.wrongPassword };
    }
    this.deps.state.set(WIFI_KEY, JSON.stringify({ ...state, ssid: network.ssid, psk, connected: true }));
    return { result: WIFI_RESULT.connected };
  }

  wifiData(): Record<string, unknown> {
    this.requireWifi();
    const state = this.wifi();
    return {
      available_adapters: ['internal'],
      ssid: state.ssid,
      psk: state.psk,
      priority: state.connected ? 'wireless' : 'wired',
      status: state.connected ? 'connected' : 'not_connected',
      connected_ssid: state.connected ? state.ssid : '',
      source: state.source,
    };
  }

  forgetWifi(): void {
    this.requireWifi();
    this.deps.state.set(WIFI_KEY, JSON.stringify({ ...this.wifi(), ssid: '', psk: '', connected: false }));
  }
}

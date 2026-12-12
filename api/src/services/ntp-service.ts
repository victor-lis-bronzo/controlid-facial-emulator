/**
 * NtpService — the NTP server addresses behind `get_ntp_server.fcgi`,
 * `set_ntp_server.fcgi` and `get_ntp_server_status.fcgi`.
 *
 * (The `ntp` configuration module — `enabled` and `timezone` — lives in the
 * config catalog; these endpoints manage the server addresses.) The emulator
 * performs no real NTP exchange: the status is "reachable" whenever a primary
 * server is configured (documented divergence).
 */
import type { DeviceStateRepository } from '../repositories/device-state-repository.js';
import { ValidationError } from './config-service.js';

/** Device-state key holding the NTP servers. */
export const NTP_SERVERS_KEY = 'ntp_servers';

/** Factory primary server (mock; the docs only show an example). */
export const DEFAULT_NTP_SERVER = 'pool.ntp.org';

export interface NtpServers {
  server1: string;
  server2?: string;
}

const HOST = /^[^\s/]{1,253}$/;

function requireHost(field: string, value: unknown): string {
  if (typeof value !== 'string' || !HOST.test(value)) {
    throw new ValidationError(
      `Invalid value for ${field}: must be a host name or address (1-253 chars, no spaces)`,
      'ntp',
      field,
    );
  }
  return value;
}

export class NtpService {
  constructor(private readonly state: DeviceStateRepository) {}

  get(): NtpServers {
    const raw = this.state.get(NTP_SERVERS_KEY);
    return raw === undefined ? { server1: DEFAULT_NTP_SERVER } : (JSON.parse(raw) as NtpServers);
  }

  /** `server1` is required; `server2` is optional (absent/empty removes it). */
  set(input: Record<string, unknown>): void {
    const servers: NtpServers = { server1: requireHost('server1', input.server1) };
    const second = input.server2;
    if (second !== undefined && second !== null && second !== '') {
      servers.server2 = requireHost('server2', second);
    }
    this.state.set(NTP_SERVERS_KEY, JSON.stringify(servers));
  }

  /** Mock connectivity check: reachable when a primary server is configured. */
  status(): boolean {
    return this.get().server1 !== '';
  }
}

/**
 * DiagnosticsService — the "Ferramentas de diagnóstico" endpoints and
 * `check_port_availability`.
 *
 * Everything here is deterministic mock output. NOTHING performs real network
 * I/O (no ping, no DNS, no socket): these endpoints take a caller-chosen host
 * name, so a real implementation would let any API client probe the network the
 * emulator runs in (SSRF). The host names are validated and echoed back in the
 * text a real device prints, nothing more.
 *
 * Logs: `get_ac_log` is the audit log rendered as text; the WPA logs are fixed
 * mock text; the OpenVPN log reports the documented "no log file" error, since
 * the emulator never runs a VPN client.
 */
import { ValidationError } from '../repositories/errors.js';
import { AUDIT_CATEGORIES, type AuditService } from './audit-service.js';
import type { ConfigService } from './config-service.js';
import { DEVICE_ADDRESS } from './system-service.js';

/** Documentation address block (RFC 5737): what every host name "resolves" to. */
const MOCK_RESOLVED_IP = '203.0.113.10';
const HOST = /^[A-Za-z0-9]([A-Za-z0-9._:-]{0,251}[A-Za-z0-9])?$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Reader-style failure carrying the documented message. */
export class DiagnosticsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiagnosticsError';
    Object.setPrototypeOf(this, DiagnosticsError.prototype);
  }
}

function host(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HOST.test(value)) {
    throw new ValidationError(`Field '${field}' must be an IP address or host name.`, field);
  }
  return value;
}

export interface DiagnosticsDeps {
  config: Pick<ConfigService, 'get'>;
  audit: Pick<AuditService, 'list'>;
  /** Internet reachability reported by `connection_test` (controllable by the control panel). */
  reachable: () => boolean;
  /** Device clock, epoch ms (log timestamps). */
  now: () => number;
}

export class DiagnosticsService {
  constructor(private readonly deps: DiagnosticsDeps) {}

  connectionTest(): { connection_result: boolean } {
    return { connection_result: this.deps.reachable() };
  }

  /** `ping_test.fcgi`: BusyBox-style output, four replies, no packet ever sent. */
  pingTest(input: Record<string, unknown>): { output: string } {
    const dst = host(input.dst, 'dst');
    const ip = IPV4.test(dst) ? dst : MOCK_RESOLVED_IP;
    const times = ['12.4', '11.8', '12.1', '13.1'];
    const lines = [`PING ${dst} (${ip}): 56 data bytes`];
    times.forEach((time, seq) => {
      lines.push(`64 bytes from ${ip}: seq=${String(seq)} ttl=56 time=${time} ms`);
    });
    lines.push(
      '',
      `--- ${dst} ping statistics ---`,
      '4 packets transmitted, 4 packets received, 0% packet loss',
      'round-trip min/avg/max = 11.8/12.4/13.1 ms',
      '',
    );
    return { output: lines.join('\n') };
  }

  /** `nslookup_test.fcgi`: answers from the (never contacted) `dns` server. */
  nslookupTest(input: Record<string, unknown>): { output_ns: string } {
    const dst = host(input.dst, 'dst');
    const dns = input.dns === undefined ? DEVICE_ADDRESS.primaryDns : host(input.dns, 'dns');
    return {
      output_ns: [
        `Server:\t\t${dns}`,
        `Address:\t${dns}#53`,
        '',
        'Non-authoritative answer:',
        `Name:\t${dst}`,
        `Address: ${MOCK_RESOLVED_IP}`,
        '',
        '',
      ].join('\n'),
    };
  }

  /** `get_ac_log.fcgi`: the audit log as plain text. */
  acLog(): string {
    const entries = this.deps.audit.list(AUDIT_CATEGORIES, 500);
    return entries
      .map((e) => `${new Date(e.time).toISOString().slice(0, 19).replace('T', ' ')} [${e.category}] ${e.message}`)
      .join('\n')
      .concat(entries.length > 0 ? '\n' : '');
  }

  /** `get_wpa_log.fcgi` / `get_wpasupplicant_log.fcgi`: fixed mock text. */
  wpaLog(): string {
    const stamp = new Date(this.deps.now()).toISOString().slice(0, 19).replace('T', ' ');
    return [
      `${stamp} wpa_supplicant: Successfully initialized wpa_supplicant`,
      `${stamp} wpa_supplicant: wlan0: Interface disabled (no wireless network configured)`,
      '',
    ].join('\n');
  }

  /** `get_openvpn_log.fcgi`: the emulator never runs a VPN client, so there is no log. */
  openvpnLog(): string {
    throw new DiagnosticsError('There is no OpenVPN log file available');
  }

  /**
   * `check_port_availability.fcgi`: does `[initial_port, final_port]` collide
   * with a service port configured on the device? Checked in the documented
   * order: WEB, RTSP, SIP, SIP Outbound, ONVIF.
   */
  async checkPortAvailability(input: Record<string, unknown>): Promise<{ status: string }> {
    const initial = portField(input, 'initial_port');
    const final = portField(input, 'final_port');
    if (final < initial) {
      throw new ValidationError("'final_port' must not be lower than 'initial_port'.", 'final_port');
    }
    const onvif = await this.deps.config.get('onvif');
    const pjsip = await this.deps.config.get('pjsip');
    const outbound = Number(pjsip.server_outbound_port) || 0;
    const outboundRange = Number(pjsip.server_outbound_port_range) || 0;
    const services: [string, [number, number][]][] = [
      ['WEB', [[80, 80], [443, 443]]],
      ['RTSP', [[Number(onvif.rtsp_port), Number(onvif.rtsp_port)]]],
      ['SIP', [[Number(pjsip.server_port), Number(pjsip.server_port)]]],
      ['SIP Outbound', outbound > 0 ? [[outbound, outbound + outboundRange]] : []],
      ['ONVIF', [[Number(onvif.onvif_port), Number(onvif.onvif_port)], [8080, 8080]]],
    ];
    for (const [name, ranges] of services) {
      if (ranges.some(([from, to]) => initial <= to && final >= from)) {
        return { status: name };
      }
    }
    return { status: 'OK' };
  }
}

function portField(input: Record<string, unknown>, field: string): number {
  const raw = input[field];
  const value =
    typeof raw === 'number' ? raw
    : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim())
    : NaN;
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new ValidationError(`Field '${field}' must be a port between 1 and 65535.`, field);
  }
  return value;
}

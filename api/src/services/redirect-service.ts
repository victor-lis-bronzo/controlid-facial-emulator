/**
 * RedirectService — `request_redirect.fcgi`: forwards an `.fcgi` call to
 * another device and relays its answer (status, content type and body).
 *
 * The target is chosen by `device_id` (a row of the local `devices` table) or
 * by `address` + `login` + `password`. The service logs in on the target
 * (`/login.fcgi`), then calls `/<command>.fcgi?session=...` with the original
 * body. The HTTP client is injectable so tests never touch the network.
 *
 * For `device_id` the `devices` table holds no credentials, so the emulator logs
 * in with the factory `admin`/`admin` (documented divergence).
 */
import type { DeviceIdentityView } from './device-identity.js';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { eq } from 'drizzle-orm';
import { request } from 'undici';
import type { DrizzleDb } from '../db/connection.js';
import { devices } from '../db/schema.js';
import { ValidationError } from '../repositories/errors.js';

/** One outbound request made on behalf of a redirect. */
export interface RedirectHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

export interface RedirectHttpResponse {
  statusCode: number;
  contentType: string | undefined;
  body: Buffer;
}

export type RedirectHttpFn = (req: RedirectHttpRequest) => Promise<RedirectHttpResponse>;

const REDIRECT_TIMEOUT_MS = 10_000;
/** Largest target response relayed (bytes); bigger answers are refused. */
export const MAX_REDIRECT_RESPONSE_BYTES = 10 * 1024 * 1024;

/**
 * Default outbound client. undici's `request` never follows HTTP redirects
 * unless a redirect interceptor is installed (none is), so a target cannot
 * bounce the call to an address that was not validated. The response is read
 * with a hard size cap.
 */
const defaultHttp: RedirectHttpFn = async (req) => {
  const response = await request(req.url, {
    method: 'POST',
    headers: req.headers,
    body: req.body,
    headersTimeout: REDIRECT_TIMEOUT_MS,
    bodyTimeout: REDIRECT_TIMEOUT_MS,
  });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    const buf = Buffer.from(chunk as Uint8Array);
    size += buf.length;
    if (size > MAX_REDIRECT_RESPONSE_BYTES) {
      response.body.destroy();
      throw new Error(
        `response larger than ${String(MAX_REDIRECT_RESPONSE_BYTES)} bytes`,
      );
    }
    chunks.push(buf);
  }
  const contentType = response.headers['content-type'];
  return {
    statusCode: response.statusCode,
    contentType: Array.isArray(contentType) ? contentType[0] : contentType,
    body: Buffer.concat(chunks),
  };
};

/** Resolve a host name to its addresses (injectable for tests). */
export type RedirectResolver = (host: string) => Promise<string[]>;

const defaultResolver: RedirectResolver = async (host) =>
  (await lookup(host, { all: true })).map((a) => a.address);

const HOST_PATTERN = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;

/** Loopback, link-local, unspecified or multicast addresses (v4 and v6). */
function isForbiddenAddress(address: string): boolean {
  const lower = address.toLowerCase();
  if (isIP(lower) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped !== null) {
      return isForbiddenAddress(mapped[1] as string);
    }
    return lower === '::' || lower === '::1' || /^fe[89ab]/.test(lower) || lower.startsWith('ff');
  }
  const [a, b] = address.split('.').map(Number) as [number, number];
  return a === 127 || a === 0 || (a === 169 && b === 254) || a >= 224;
}

/** The addresses of this host's own network interfaces. */
function ownAddresses(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const entry of list ?? []) {
      out.add(entry.address.toLowerCase());
    }
  }
  return out;
}

/** The target device could not be reached or refused the login. */
export class RedirectUpstreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedirectUpstreamError';
  }
}

export interface RedirectInput {
  /** Query-string parameters of the redirect request (including routing fields). */
  query: Record<string, unknown>;
  /** Raw request body, relayed verbatim. */
  body: string;
  /** Content type of the original request, preserved. */
  contentType: string | undefined;
}

const ROUTING_FIELDS = new Set(['command', 'device_id', 'address', 'login', 'password', 'session']);

export class RedirectService {
  constructor(
    private readonly db: DrizzleDb,
    private readonly self: { identity: Pick<DeviceIdentityView, 'deviceId'>; address: string },
    private readonly http: RedirectHttpFn = defaultHttp,
    private readonly resolve: RedirectResolver = defaultResolver,
    private readonly own: () => Set<string> = ownAddresses,
  ) {}

  async forward(input: RedirectInput): Promise<RedirectHttpResponse> {
    const { query } = input;
    const command = query.command;
    if (typeof command !== 'string' || !/^[A-Za-z0-9_]+$/.test(command)) {
      throw new ValidationError(
        "Missing or invalid query parameter: 'command' (endpoint name without .fcgi).",
        'command',
      );
    }

    const target = this.resolveTarget(query);
    const base = `http://${await this.safeAuthority(target.address)}`;

    const session = await this.login(base, target.login, target.password);

    const extra = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (!ROUTING_FIELDS.has(key) && typeof value === 'string') {
        extra.set(key, value);
      }
    }
    extra.set('session', session);

    try {
      return await this.http({
        url: `${base}/${command}.fcgi?${extra.toString()}`,
        headers: input.contentType === undefined ? {} : { 'content-type': input.contentType },
        body: input.body,
      });
    } catch (error) {
      throw new RedirectUpstreamError(
        `Could not reach the target device: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private resolveTarget(query: Record<string, unknown>): {
    address: string;
    login: string;
    password: string;
  } {
    if (query.device_id !== undefined) {
      const id = Number(query.device_id);
      if (typeof query.device_id !== 'string' || !Number.isInteger(id) || id <= 0) {
        throw new ValidationError("Query parameter 'device_id' must be a positive integer.", 'device_id');
      }
      if (id === this.self.identity.deviceId) {
        throw new ValidationError('Cannot redirect a request to this same device.', 'device_id');
      }
      const row = this.db.select().from(devices).where(eq(devices.id, id)).all()[0];
      if (row === undefined) {
        throw new ValidationError(`Device ${String(id)} does not exist in the devices table.`, 'device_id');
      }
      return { address: row.ip, login: 'admin', password: 'admin' };
    }

    const missing = ['address', 'login', 'password'].filter(
      (f) => typeof query[f] !== 'string' || query[f] === '',
    );
    if (missing.length > 0) {
      throw new ValidationError(
        `Provide 'device_id', or 'address', 'login' and 'password' (missing: ${missing.join(', ')}).`,
        missing[0],
      );
    }
    return {
      address: query.address as string,
      login: query.login as string,
      password: query.password as string,
    };
  }

  /**
   * Validate the target address and return the `host[:port]` to connect to.
   * Only `host` or `host:port` (letters, digits, dots, hyphens; or an IP) is
   * accepted, so nothing can add a path, query, fragment or user-info to the
   * URL. Loopback, link-local, unspecified and multicast addresses, and every
   * address of this host (including the mock device address), are refused, as
   * are host names resolving to any of them. A host name is connected to
   * through the address it was validated as (no second resolution).
   */
  private async safeAuthority(raw: string): Promise<string> {
    const bracketed = /^\[([0-9A-Fa-f:.]+)\](:\d{1,5})?$/.exec(raw);
    let host: string;
    let port = '';
    if (bracketed !== null) {
      host = bracketed[1] as string;
      port = bracketed[2] ?? '';
    } else if (HOST_PATTERN.test(raw)) {
      const colon = raw.indexOf(':');
      host = colon === -1 ? raw : raw.slice(0, colon);
      port = colon === -1 ? '' : raw.slice(colon);
    } else {
      throw new ValidationError(
        "Invalid 'address': expected an IP or host name with an optional port.",
        'address',
      );
    }
    if (port !== '' && (Number(port.slice(1)) < 1 || Number(port.slice(1)) > 65535)) {
      throw new ValidationError("Invalid 'address': port out of range.", 'address');
    }
    if (host === '' || host.startsWith('.') || host.endsWith('.') || host.includes('..')) {
      throw new ValidationError("Invalid 'address': malformed host.", 'address');
    }

    let addresses: string[];
    if (isIP(host) !== 0) {
      addresses = [host];
    } else {
      try {
        addresses = await this.resolve(host);
      } catch {
        throw new ValidationError(`Could not resolve host '${host}'.`, 'address');
      }
      if (addresses.length === 0) {
        throw new ValidationError(`Could not resolve host '${host}'.`, 'address');
      }
    }
    const own = this.own();
    for (const address of addresses) {
      if (
        isForbiddenAddress(address) ||
        address === this.self.address ||
        own.has(address.toLowerCase())
      ) {
        throw new ValidationError(
          'Cannot redirect a request to this device or to a loopback / link-local address.',
          'address',
        );
      }
    }
    const chosen = addresses[0] as string;
    return `${isIP(chosen) === 6 ? `[${chosen}]` : chosen}${port}`;
  }

  private async login(base: string, login: string, password: string): Promise<string> {
    let response: RedirectHttpResponse;
    try {
      response = await this.http({
        url: `${base}/login.fcgi`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ login, password }),
      });
    } catch (error) {
      throw new RedirectUpstreamError(
        `Could not reach the target device: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    let session: unknown;
    try {
      session = (JSON.parse(response.body.toString('utf8')) as { session?: unknown }).session;
    } catch {
      session = undefined;
    }
    if (response.statusCode !== 200 || typeof session !== 'string') {
      throw new RedirectUpstreamError(
        `The target device refused the login (HTTP ${String(response.statusCode)}).`,
      );
    }
    return session;
  }
}

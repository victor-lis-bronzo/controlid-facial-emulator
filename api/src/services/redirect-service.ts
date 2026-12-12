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

const defaultHttp: RedirectHttpFn = async (req) => {
  const response = await request(req.url, {
    method: 'POST',
    headers: req.headers,
    body: req.body,
    headersTimeout: REDIRECT_TIMEOUT_MS,
    bodyTimeout: REDIRECT_TIMEOUT_MS,
  });
  const contentType = response.headers['content-type'];
  return {
    statusCode: response.statusCode,
    contentType: Array.isArray(contentType) ? contentType[0] : contentType,
    body: Buffer.from(await response.body.arrayBuffer()),
  };
};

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
    private readonly self: { deviceId: number; address: string },
    private readonly http: RedirectHttpFn = defaultHttp,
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
    const base = `http://${target.address}`;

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
      if (id === this.self.deviceId) {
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
    const address = query.address as string;
    if (address === this.self.address) {
      throw new ValidationError('Cannot redirect a request to this same device.', 'address');
    }
    return { address, login: query.login as string, password: query.password as string };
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

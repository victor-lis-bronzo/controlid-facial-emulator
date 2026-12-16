/**
 * Shared harness for the Phase 3 / 4 integration tests (enrollment, face,
 * camera, Monitor): a booted test app with a controllable device clock, a
 * recording push client and `call` / `post` / `get` helpers.
 *
 * NOTE: imported only by `*.test.ts` files.
 */
import { buildTestApp, login, type TestApp } from './test-helpers.js';
import type { HttpPostFn } from '../services/push-engine.js';
import type { ResolvedConfig } from '../composition/bootstrap.js';

export interface Res {
  status: number;
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  raw: string;
  rawBytes: Buffer;
  type: string;
}

export interface Pushed {
  url: string;
  endpoint: string;
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export class DeviceHarness {
  app!: TestApp;
  token = '';
  clock = 1_700_000_000_000;
  pushed: Pushed[] = [];
  /** Status the monitor target answers (a non-2xx makes the engine retry). */
  pushStatus = 200;
  /** Timeouts (ms) the engine used, one per attempt. */
  pushTimeouts: number[] = [];

  /** Resolved-device overrides for this harness (e.g. a V6 iDFace). */
  constructor(private readonly resolved?: Partial<ResolvedConfig>) {}

  async boot(): Promise<this> {
    const push: HttpPostFn = async (url, body, timeoutMs) => {
      this.pushTimeouts.push(timeoutMs);
      this.pushed.push({
        url,
        endpoint: url.split('/').pop() ?? '',
        body: JSON.parse(body) as Pushed['body'],
      });
      return { statusCode: this.pushStatus };
    };
    this.app = await buildTestApp({
      now: () => this.clock,
      pushHttpPost: push,
      resolved: this.resolved,
    });
    this.token = await login(this.app.app);
    return this;
  }

  async close(): Promise<void> {
    await this.app.close();
  }

  /** Point the monitor at a fake target. */
  async configureMonitor(extra: Record<string, unknown> = {}): Promise<void> {
    await this.post('/set_configuration.fcgi', {
      monitor: { hostname: '192.168.0.20', port: '8000', path: 'api/notifications', ...extra },
    });
  }

  /** Notifications pushed so far to `endpoint` (after letting pending ones finish). */
  async pushesTo(endpoint: string): Promise<Pushed[]> {
    await this.app.container.notifier.flush();
    return this.pushed.filter((p) => p.endpoint === endpoint);
  }

  async call(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    payload?: unknown,
    options: { session?: boolean; contentType?: string; raw?: Buffer } = {},
  ): Promise<Res> {
    const withSession = options.session ?? true;
    const url = withSession ? `${path}${path.includes('?') ? '&' : '?'}session=${this.token}` : path;
    const res = await this.app.app.inject({
      method,
      url,
      ...(options.raw === undefined ?
        payload === undefined ? {} : { payload: payload as object }
      : { payload: options.raw }),
      headers: { 'content-type': options.contentType ?? 'application/json' },
    });
    let body: Res['body'] = {};
    try {
      body = res.json();
    } catch {
      /* binary / text */
    }
    return {
      status: res.statusCode,
      body,
      raw: res.body,
      rawBytes: res.rawPayload,
      type: String(res.headers['content-type'] ?? ''),
    };
  }

  post = (path: string, payload: unknown = {}): Promise<Res> => this.call('POST', path, payload);
  get = (path: string): Promise<Res> => this.call('GET', path);
  /** A control-panel call (no session). */
  panel = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, payload?: unknown): Promise<Res> =>
    this.call(method, path, payload, { session: false });
  /** POST binary data (`application/octet-stream`). */
  binary = (path: string, bytes: Buffer): Promise<Res> =>
    this.call('POST', path, undefined, { contentType: 'application/octet-stream', raw: bytes });

  /** Create a user through the documented object API; returns its id. */
  async createUser(name = 'Brian Cox'): Promise<number> {
    const res = await this.post('/create_objects.fcgi', {
      object: 'users',
      values: [{ name, registration: '' }],
    });
    return res.body.ids[0] as number;
  }
}

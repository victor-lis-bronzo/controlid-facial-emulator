/**
 * Shared test helpers for the route integration tests.
 *
 * NOTE: This module is imported only by `*.test.ts` files. It builds a real
 * Fastify app over an ephemeral (`:memory:`) DB with a non-network PushEngine
 * client and a no-op retry sleep, so integration tests never trigger the real
 * push timeout or the 4×5 s retry sleeps.
 */
import type { FastifyInstance } from 'fastify';
import { createDb, type DrizzleDb } from '../db/connection.js';
import { buildContainer, type Container } from '../composition/container.js';
import { buildApp } from '../composition/app.js';
import type { ResolvedConfig } from '../composition/bootstrap.js';
import type { Schedule } from '../services/device-hardware.js';
import type { HttpPostFn } from '../services/push-engine.js';
import type { RedirectHttpFn } from '../services/redirect-service.js';
import type { AssetStorage } from '../repositories/asset-storage.js';
import { InMemoryAssetStorage } from '../repositories/asset-storage-memory.js';
import type {
  PhotoMime,
  PhotoStorage,
  StoredPhoto,
} from '../repositories/photo-storage.js';

/** A fixed resolved config for tests (ephemeral, admin/admin). */
export const TEST_RESOLVED: ResolvedConfig = {
  mode: 'ephemeral',
  dbPath: ':memory:',
  // Tests inject an in-memory PhotoStorage, so this dir is never written to (same for assets).
  dataDir: '.',
  port: 0,
  deviceId: 478435,
  login: 'admin',
  password: 'admin',
  deviceModel: 'idface-max',
  deviceSerial: '0X010000478435',
  firmwareVersion: '7.14.0',
  firmwareLine: 'V7',
  warnings: [],
};

/**
 * A manual {@link Schedule} for the mocked hardware: timers never fire by
 * themselves, tests fire them with {@link ManualSchedule.fireAll}.
 */
export class ManualSchedule {
  private readonly entries = new Set<{ fn: () => void; ms: number }>();

  readonly schedule: Schedule = (fn, ms) => {
    const entry = { fn, ms };
    this.entries.add(entry);
    return () => {
      this.entries.delete(entry);
    };
  };

  /** Delays (ms) of the timers currently armed. */
  pending(): number[] {
    return [...this.entries].map((e) => e.ms);
  }

  /** Fire only the armed timers with this delay (ms), leaving the others armed. */
  async fireDelay(ms: number): Promise<void> {
    for (const entry of [...this.entries].filter((e) => e.ms === ms)) {
      this.entries.delete(entry);
      entry.fn();
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  /** Fire every armed timer once (timers armed meanwhile stay armed). */
  async fireAll(): Promise<void> {
    const due = [...this.entries];
    for (const entry of due) {
      this.entries.delete(entry);
      entry.fn();
    }
    // Let the async settle / re-arm chain of each timer finish.
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** A test harness bundling the app, its container, and a cleanup closer. */
export interface TestApp {
  app: FastifyInstance;
  container: Container;
  db: DrizzleDb;
  /** The hardware timers (never real): fire them with `timers.fireAll()`. */
  timers: ManualSchedule;
  /** The standalone `device_is_alive` heartbeat timer (never real). */
  heartbeatTimers: ManualSchedule;
  close(): Promise<void>;
}

/** Options for {@link buildTestApp}. */
export interface BuildTestAppOptions {
  /** Injected push client; defaults to an always-200 no-network client. */
  pushHttpPost?: HttpPostFn;
  /** Injected base clock (epoch ms), shared by sessions, access logs and the audit log. */
  now?: () => number;
  /** Injected HTTP client for request_redirect.fcgi. */
  redirectHttp?: RedirectHttpFn;
  /** Env passed to static-asset resolution (defaults to an empty env). */
  env?: Record<string, string | undefined>;
  /**
   * Injected photo storage; defaults to a fresh {@link InMemoryPhotoStorage} so
   * photo-upload tests never touch disk and each app starts with no photos.
   */
  photoStorage?: PhotoStorage;
  /** Injected storage of the device extras files; defaults to a fresh in-memory one. */
  assetStorage?: AssetStorage;
  /** Overrides of the resolved device settings (model, firmware line, serial...). */
  resolved?: Partial<ResolvedConfig>;
}

/**
 * An in-memory {@link PhotoStorage} for tests. Keeps bytes + MIME in a `Map`
 * keyed by user id so `save`/`read`/`delete` mirror the disk implementation's
 * observable behavior (overwrite on re-upload, idempotent delete, `null` when
 * absent) without any filesystem I/O.
 */
export class InMemoryPhotoStorage implements PhotoStorage {
  private readonly photos = new Map<number, { bytes: Buffer; mime: PhotoMime }>();

  async save(userId: number, bytes: Buffer, mime: PhotoMime): Promise<StoredPhoto> {
    this.photos.set(userId, { bytes, mime });
    const ext = mime === 'image/png' ? 'png' : 'jpg';
    return { relativePath: `photos/${String(userId)}.${ext}`, mime };
  }

  async read(userId: number): Promise<{ bytes: Buffer; mime: PhotoMime } | null> {
    return this.photos.get(userId) ?? null;
  }

  async delete(userId: number): Promise<void> {
    this.photos.delete(userId);
  }
}

/**
 * Build a ready-to-inject app over an ephemeral DB. The PushEngine uses an
 * injected client (default: instant 200) and a no-op sleep so dispatch never
 * blocks on real timers or network.
 */
export async function buildTestApp(
  options: BuildTestAppOptions = {},
): Promise<TestApp> {
  const db = createDb({ mode: 'ephemeral' });
  const timers = new ManualSchedule();
  const heartbeatTimers = new ManualSchedule();
  const resolved: ResolvedConfig = { ...TEST_RESOLVED, ...options.resolved };
  const container = buildContainer(db, resolved, {
    pushHttpPost: options.pushHttpPost ?? (async () => ({ statusCode: 200 })),
    pushSleep: async () => {},
    now: options.now,
    redirectHttp: options.redirectHttp,
    photoStorage: options.photoStorage ?? new InMemoryPhotoStorage(),
    assetStorage: options.assetStorage ?? new InMemoryAssetStorage(),
    hardwareSchedule: timers.schedule,
    heartbeatSchedule: heartbeatTimers.schedule,
  });
  const app = await buildApp(container, resolved, { env: options.env ?? {} });

  return {
    app,
    container,
    db,
    timers,
    heartbeatTimers,
    async close(): Promise<void> {
      container.hardware.dispose();
      await app.close();
      db.$client.close();
    },
  };
}

/**
 * Perform a login and return the issued session token. Fails the returned
 * promise if login does not succeed.
 */
export async function login(app: FastifyInstance): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/login.fcgi',
    payload: { login: 'admin', password: 'admin' },
    headers: { 'content-type': 'application/json' },
  });
  const parsed = response.json() as { session?: string };
  if (typeof parsed.session !== 'string') {
    throw new Error(`login failed: ${response.statusCode} ${response.body}`);
  }
  return parsed.session;
}

/**
 * Alias of {@link login} for the admin integration tests: obtain a valid
 * session token (via `POST /login.fcgi`) that authorizes `/api/admin`
 * mutations, which read the token from `?session=<token>` exactly as the
 * `.fcgi` surface does.
 */
export async function loginSession(app: FastifyInstance): Promise<string> {
  return login(app);
}

/** A minimal valid JPEG buffer (magic bytes FF D8 FF + padding). */
export function jpegBytes(size = 16): Buffer {
  const buf = Buffer.alloc(size, 0);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  return buf;
}

/** A minimal valid PNG buffer (magic bytes 89 50 4E 47 + padding). */
export function pngBytes(size = 16): Buffer {
  const buf = Buffer.alloc(size, 0);
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  return buf;
}

/**
 * Build a raw multipart/form-data body with a single `file` part, plus
 * optional extra plain-text fields (e.g. `user_id`). `app.inject` sends the
 * provided payload+headers verbatim, so callers hand-assemble the body to
 * exercise `@fastify/multipart` end-to-end.
 */
export function multipartFile(
  bytes: Buffer,
  filename: string,
  contentType: string,
  extraFields: Record<string, string> = {},
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = '----adminTestBoundary1234567890';
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(extraFields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
          `${value}\r\n`,
        'utf8',
      ),
    );
  }
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  const payload = Buffer.concat([...parts, head, bytes, tail]);
  return {
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

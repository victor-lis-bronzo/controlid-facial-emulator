/**
 * `logout.fcgi` / `change_login.fcgi` integration tests (issue #108), plus the
 * query-string `session_is_valid.fcgi` form shown in the official docs.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildTestApp, TEST_RESOLVED, login, type TestApp } from '../test-helpers.js';
import { createDb } from '../../db/connection.js';
import { buildContainer } from '../../composition/container.js';
import { buildApp } from '../../composition/app.js';

let harness: TestApp | undefined;
const cleanups: (() => void)[] = [];

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

const json = { 'content-type': 'application/json' };

async function post(
  app: FastifyInstance,
  url: string,
  payload: unknown = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await app.inject({ method: 'POST', url, payload: payload as object, headers: json });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function tryLogin(app: FastifyInstance, loginName: string, password: string): Promise<number> {
  return (await post(app, '/login.fcgi', { login: loginName, password })).status;
}

describe('logout.fcgi', () => {
  it('invalidates the session token; session_is_valid then reports false', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);

    const before = await post(harness.app, `/session_is_valid.fcgi?session=${token}`);
    expect(before.body).toEqual({ session_is_valid: true });

    const out = await post(harness.app, `/logout.fcgi?session=${token}`);
    expect(out.status).toBe(200);

    const after = await post(harness.app, `/session_is_valid.fcgi?session=${token}`);
    expect(after.body).toEqual({ session_is_valid: false });

    // Protected routes now reject the token.
    const protectedCall = await post(harness.app, `/get_configuration.fcgi?session=${token}`, {
      monitor: ['port'],
    });
    expect(protectedCall.status).toBe(401);
  });

  it('only ends the current session, not other sessions', async () => {
    harness = await buildTestApp();
    const first = await login(harness.app);
    const second = await login(harness.app);
    await post(harness.app, `/logout.fcgi?session=${first}`);
    const still = await post(harness.app, `/session_is_valid.fcgi?session=${second}`);
    expect(still.body).toEqual({ session_is_valid: true });
  });

  it('requires a valid session (401 without one)', async () => {
    harness = await buildTestApp();
    expect((await post(harness.app, '/logout.fcgi')).status).toBe(401);
  });

  it('is POST-only (405 for GET)', async () => {
    harness = await buildTestApp();
    const res = await harness.app.inject({ method: 'GET', url: '/logout.fcgi' });
    expect(res.statusCode).toBe(405);
  });
});

describe('change_login.fcgi', () => {
  it('new credentials log in; the old ones stop working', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);

    const res = await post(harness.app, `/change_login.fcgi?session=${token}`, {
      login: 'WalterWhite',
      password: 'Heisenberg',
    });
    expect(res.status).toBe(200);

    expect(await tryLogin(harness.app, 'WalterWhite', 'Heisenberg')).toBe(200);
    expect(await tryLogin(harness.app, 'admin', 'admin')).toBe(401);
    expect(await tryLogin(harness.app, 'WalterWhite', 'wrong')).toBe(401);
    expect(await tryLogin(harness.app, 'admin', 'Heisenberg')).toBe(401);
  });

  it('does not store the clear-text password', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    await post(harness.app, `/change_login.fcgi?session=${token}`, {
      login: 'someone',
      password: 'a-very-secret-pass',
    });
    const stored = harness.container.deviceState.get('web_credentials') ?? '';
    expect(stored).not.toContain('a-very-secret-pass');
  });

  it('400 naming the missing field, and nothing changes', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    const noPassword = await post(harness.app, `/change_login.fcgi?session=${token}`, {
      login: 'x',
    });
    expect(noPassword.status).toBe(400);
    expect(String(noPassword.body['error-description'])).toContain('password');
    const noLogin = await post(harness.app, `/change_login.fcgi?session=${token}`, {
      password: 'x',
    });
    expect(noLogin.status).toBe(400);
    expect(String(noLogin.body['error-description'])).toContain('login');
    expect(await tryLogin(harness.app, 'admin', 'admin')).toBe(200);
  });

  it('400 for over-long credentials (64 char bound, like the env vars)', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    const res = await post(harness.app, `/change_login.fcgi?session=${token}`, {
      login: 'x'.repeat(65),
      password: 'x',
    });
    expect(res.status).toBe(400);
  });

  it('requires a valid session', async () => {
    harness = await buildTestApp();
    const res = await post(harness.app, '/change_login.fcgi', { login: 'a', password: 'b' });
    expect(res.status).toBe(401);
    expect(await tryLogin(harness.app, 'admin', 'admin')).toBe(200);
  });

  it('persists across restarts in persistent mode (same database file)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emu-login-'));
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const filePath = join(dir, 'emulator.sqlite');

    const boot = async (): Promise<{ app: FastifyInstance; close: () => Promise<void> }> => {
      const db = createDb({ mode: 'persistent', filePath });
      const container = buildContainer(db, TEST_RESOLVED, { pushSleep: async () => {} });
      const app = await buildApp(container, TEST_RESOLVED, { env: {} });
      return {
        app,
        close: async () => {
          await app.close();
          db.$client.close();
        },
      };
    };

    const first = await boot();
    const token = await login(first.app);
    await post(first.app, `/change_login.fcgi?session=${token}`, {
      login: 'persisted',
      password: 'pw-1',
    });
    await first.close();

    const second = await boot();
    expect(await tryLogin(second.app, 'persisted', 'pw-1')).toBe(200);
    expect(await tryLogin(second.app, 'admin', 'admin')).toBe(401);
    await second.close();
  });
});

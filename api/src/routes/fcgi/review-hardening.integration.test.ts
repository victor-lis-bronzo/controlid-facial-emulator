/**
 * Hardening tests from the PR review: factory reset vs the clock offset,
 * request_redirect address validation, secrets in the interception log,
 * credential change vs other sessions, export file-name / column validation.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { buildTestApp, login, type BuildTestAppOptions, type TestApp } from '../test-helpers.js';
import type {
  RedirectHttpRequest,
  RedirectHttpResponse,
} from '../../services/redirect-service.js';

let harness: TestApp | undefined;

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

const json = { 'content-type': 'application/json' };

async function boot(options: BuildTestAppOptions = {}): Promise<{ h: TestApp; token: string }> {
  const h = await buildTestApp(options);
  harness = h;
  return { h, token: await login(h.app) };
}

async function post(
  h: TestApp,
  path: string,
  token: string,
  payload: unknown = {},
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const res = await h.app.inject({
    method: 'POST',
    url: `${path}${path.includes('?') ? '&' : '?'}session=${token}`,
    payload: payload as object,
    headers: json,
  });
  let body: Record<string, unknown> = {};
  try {
    body = res.json() as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { status: res.statusCode, body, text: res.body };
}

describe('factory reset and the device clock', () => {
  it('clears the clock offset (and keep_all_config keeps it)', async () => {
    const host = Date.UTC(2026, 0, 1, 0, 0, 0);
    const { h, token } = await boot({ now: () => host });
    const setTime = {
      day: 10,
      month: 12,
      year: 1983,
      hour: 21,
      minute: 30,
      second: 0,
    };
    await post(h, '/set_system_time.fcgi', token, setTime);
    expect(h.container.clock.now()).toBe(Date.UTC(1983, 11, 10, 21, 30, 0));

    const kept = await post(h, '/reset_to_factory_default.fcgi', token, { keep_all_config: true });
    expect(kept.status).toBe(200);
    expect(h.container.clock.now()).toBe(Date.UTC(1983, 11, 10, 21, 30, 0));

    const fresh = await login(h.app);
    const reset = await post(h, '/reset_to_factory_default.fcgi', fresh);
    expect(reset.status).toBe(200);
    expect(h.container.clock.now()).toBe(host);
    expect(h.container.deviceState.get('clock_offset_ms')).toBeUndefined();
  });
});

describe('change_login.fcgi and other sessions', () => {
  it('ends the other sessions and keeps the caller session', async () => {
    const { h, token } = await boot();
    const other = await login(h.app);
    const res = await post(h, '/change_login.fcgi', token, { login: 'boss', password: 'pw' });
    expect(res.status).toBe(200);
    const check = async (t: string): Promise<boolean> =>
      (await post(h, '/session_is_valid.fcgi', t)).body.session_is_valid === true;
    expect(await check(token)).toBe(true);
    expect(await check(other)).toBe(false);
  });
});

describe('request_redirect.fcgi address validation', () => {
  function stub(): {
    calls: RedirectHttpRequest[];
    http: (req: RedirectHttpRequest) => Promise<RedirectHttpResponse>;
  } {
    const calls: RedirectHttpRequest[] = [];
    return {
      calls,
      http: async (req) => {
        calls.push(req);
        return {
          statusCode: 200,
          contentType: 'application/json',
          body: Buffer.from(JSON.stringify({ session: 'S' })),
        };
      },
    };
  }

  const redirect = (address: string): string =>
    `/request_redirect.fcgi?command=x&login=a&password=b&address=${encodeURIComponent(address)}`;

  it('rejects addresses that could inject a path, query, fragment or user-info', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    for (const address of [
      '10.0.0.5/evil',
      '10.0.0.5?x=1',
      'evil.example@10.0.0.5',
      '10.0.0.5#frag',
      '10.0.0.5:80/x',
      'a b',
      '10.0.0.5:99999',
      '..',
      'host..name',
      '',
    ]) {
      const res = await post(h, redirect(address), token);
      expect(res.status, address).toBe(400);
    }
    expect(s.calls).toHaveLength(0);
  });

  it('rejects loopback, link-local, unspecified, the mock device address and localhost', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    for (const address of [
      '127.0.0.1',
      '127.1.2.3:8080',
      '0.0.0.0',
      '169.254.169.254',
      '[::1]',
      '[fe80::1]',
      '[::ffff:127.0.0.1]',
      '192.168.0.129',
      'localhost',
    ]) {
      const res = await post(h, redirect(address), token);
      expect(res.status, address).toBe(400);
    }
    expect(s.calls).toHaveLength(0);
  });

  it('also refuses a devices-table row pointing at a loopback address', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    const { ids } = await h.container.objectStore.create('devices', [
      { name: 'Self', ip: '127.0.0.1' },
    ]);
    const res = await post(
      h,
      `/request_redirect.fcgi?command=x&device_id=${String(ids[0])}`,
      token,
    );
    expect(res.status).toBe(400);
    expect(s.calls).toHaveLength(0);
  });

  it('accepts a plain IP or host:port and connects only to host[:port]', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    const res = await post(h, redirect('10.20.30.40:8081'), token);
    expect(res.status).toBe(200);
    expect(new URL(s.calls[0]?.url ?? '').host).toBe('10.20.30.40:8081');
    expect(new URL(s.calls[1]?.url ?? '').host).toBe('10.20.30.40:8081');
  });
});

describe('secrets in the interception log', () => {
  it('redacts credentials, licenses and device secrets but leaves other bodies intact', async () => {
    const { h, token } = await boot();
    await post(h, '/change_login.fcgi', token, { login: 'boss', password: 'S3CRET-PW' });
    const t2 = (
      (
        await h.app.inject({
          method: 'POST',
          url: '/login.fcgi',
          payload: { login: 'boss', password: 'S3CRET-PW' },
          headers: json,
        })
      ).json() as { session: string }
    ).session;
    await post(h, '/master_password.fcgi', t2, { password: 'MASTER-PW' });
    await post(h, '/recovery_password.fcgi', t2, { password: '482913' });
    await post(h, '/set_oem_code.fcgi', t2, { oem_code: 'OEM-SECRET', license: 'LICENSE1234' });
    await post(h, '/set_configuration.fcgi', t2, {
      onvif: { password: 'ONVIF-PW' },
      general: { beep_enabled: '0' },
    });
    await post(h, '/export_object.fcgi', t2, { object: 'users', columns: ['id'] });

    const log = await h.app.inject({ method: 'GET', url: '/api/interception' });
    const text = log.body;
    for (const secret of [
      'S3CRET-PW',
      'MASTER-PW',
      '482913',
      'OEM-SECRET',
      'LICENSE1234',
      'ONVIF-PW',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).toContain('[REDACTED]');
    // Non-secret fields on the same requests, and unrelated requests, are intact.
    expect(text).toContain('boss');
    expect(text).toContain('beep_enabled');
    expect(text).toContain('export_object.fcgi');
    expect(text).toContain('columns');
  });
});

describe('exports hardening', () => {
  it('report_generate with a non-latin1 file_name does not fail; header stays ASCII', async () => {
    const { h, token } = await boot();
    await h.container.objectStore.create('users', [{ registration: '1', name: 'A' }]);
    const res = await h.app.inject({
      method: 'POST',
      url: `/report_generate.fcgi?session=${token}`,
      payload: { object: 'users', file_name: 'relatório-日本語.csv' },
      headers: json,
    });
    expect(res.statusCode).toBe(200);
    const disposition = String(res.headers['content-disposition']);
    expect(/^[\x20-\x7e]*$/.test(disposition)).toBe(true);
    expect(disposition).toContain('.csv');
  });

  it('unknown column names are a 400 in export_object, export_objects and report_generate', async () => {
    const { h, token } = await boot();
    const bad = await post(h, '/export_object.fcgi', token, {
      object: 'users',
      columns: ['id', 'nope'],
    });
    expect(bad.status).toBe(400);
    expect(String(bad.body['error-description'])).toContain('nope');
    expect(
      (
        await post(h, '/export_objects.fcgi', token, {
          objects: [{ object: 'users', columns: ['nope'] }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await post(h, '/report_generate.fcgi', token, {
          object: 'users',
          columns: [{ type: 'object_field', object: 'users', field: 'nope' }],
        })
      ).status,
    ).toBe(400);
  });
});

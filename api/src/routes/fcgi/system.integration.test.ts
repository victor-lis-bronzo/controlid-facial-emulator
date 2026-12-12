/**
 * "Sistema" endpoints integration tests (issue #114): system_information,
 * reboot, factory reset, system time, admins, recovery/master passwords,
 * request_redirect and the OEM endpoints.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  buildTestApp,
  login,
  TEST_RESOLVED,
  type BuildTestAppOptions,
  type TestApp,
} from '../test-helpers.js';
import type { RedirectHttpRequest, RedirectHttpResponse } from '../../services/redirect-service.js';

let harness: TestApp | undefined;

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

const json = { 'content-type': 'application/json' };

interface Res {
  status: number;
  body: Record<string, unknown>;
}

async function post(h: TestApp, path: string, token: string, payload: unknown = {}): Promise<Res> {
  const res = await h.app.inject({
    method: 'POST',
    url: `${path}${path.includes('?') ? '&' : '?'}session=${token}`,
    payload: payload as object,
    headers: json,
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function get(h: TestApp, path: string, token: string): Promise<Res> {
  const res = await h.app.inject({ method: 'GET', url: `${path}?session=${token}` });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

async function valid(h: TestApp, token: string): Promise<boolean> {
  const res = await post(h, '/session_is_valid.fcgi', token);
  return res.body.session_is_valid === true;
}

async function boot(options: BuildTestAppOptions = {}): Promise<{ h: TestApp; token: string }> {
  const h = await buildTestApp(options);
  harness = h;
  return { h, token: await login(h.app) };
}

describe('system_information.fcgi', () => {
  it('returns the documented shape for the selected model', async () => {
    const { h, token } = await boot();
    const { status, body } = await post(h, '/system_information.fcgi', token);
    expect(status).toBe(200);

    expect(Object.keys(body)).toEqual(
      expect.arrayContaining([
        'uptime',
        'time',
        'daylight_savings_time_active',
        'memory',
        'license',
        'biometrics',
        'network',
        'serial',
        'version',
        'device_id',
        'secbox_version',
        'iDCloud_code',
        'online',
        'online_available',
        'device_name',
        'device_two_names',
      ]),
    );
    expect(Object.keys(body.uptime as object).sort()).toEqual(['days', 'hours', 'minutes', 'seconds']);
    expect(Object.keys((body.memory as Record<string, object>).disk).sort()).toEqual(['free', 'total']);
    expect(Object.keys((body.memory as Record<string, object>).ram).sort()).toEqual(['free', 'total']);
    expect(Object.keys(body.license as object).sort()).toEqual(['device', 'type', 'users']);
    expect(Object.keys(body.biometrics as object).sort()).toEqual([
      'max_num_records',
      'max_possible_num_records',
    ]);
    expect(Object.keys(body.network as object)).toEqual(
      expect.arrayContaining([
        'mac',
        'ip',
        'netmask',
        'gateway',
        'web_server_port',
        'ssl_enabled',
        'dhcp_enabled',
        'ten_mbps',
        'primary_dns',
        'secondary_dns',
        'custom_hostname_enabled',
        'device_hostname',
        'self_signed_certificate',
        'auth802_1x',
      ]),
    );
    expect(body.serial).toBe(TEST_RESOLVED.deviceSerial);
    expect(body.version).toBe(TEST_RESOLVED.firmwareVersion);
    expect(body.device_id).toBe(String(TEST_RESOLVED.deviceId));
    expect(body.device_name).toBe('iDFace');
    expect(body.device_two_names).toBe('iDFace Max');
    expect(body.online).toBe(false);
    expect(body.daylight_savings_time_active).toBe(false);
  });

  it('reports the online flag and daylight saving state from configuration + device clock', async () => {
    const { h, token } = await boot();
    await post(h, '/set_system_time.fcgi', token, {
      day: 1,
      month: 12,
      year: 2026,
      hour: 12,
      minute: 0,
      second: 0,
    });
    await post(h, '/set_configuration.fcgi', token, {
      general: {
        online: '1',
        daylight_savings_time_start: '18102026',
        daylight_savings_time_end: '21022027',
      },
    });
    const info = (await post(h, '/system_information.fcgi', token)).body;
    expect(info.online).toBe(true);
    expect(info.daylight_savings_time_active).toBe(true);
  });
});

describe('set_system_time.fcgi / device clock', () => {
  it('changes the device time reported by system_information and used by access logs', async () => {
    let host = Date.UTC(2026, 0, 1, 0, 0, 0);
    const { h, token } = await boot({ now: () => host });

    const set = await post(h, '/set_system_time.fcgi', token, {
      day: 10,
      month: 12,
      year: 1983,
      hour: 21,
      minute: 30,
      second: 0,
    });
    expect(set.status).toBe(200);
    const expected = Date.UTC(1983, 11, 10, 21, 30, 0) / 1000;
    expect((await post(h, '/system_information.fcgi', token)).body.time).toBe(expected);

    // The clock keeps ticking from the new time.
    host += 5_000;
    expect((await post(h, '/system_information.fcgi', token)).body.time).toBe(expected + 5);

    // A simulated access is stamped with the device clock.
    const { ids } = await h.container.objectStore.create('users', [{ registration: '1', name: 'A' }]);
    const sim = await h.app.inject({
      method: 'POST',
      url: '/api/simulate/authorized',
      payload: { userId: ids[0] },
      headers: json,
    });
    expect(sim.statusCode).toBe(200);
    const logs = await h.container.objectStore.load('access_logs');
    expect(logs).toHaveLength(1);
    expect(logs[0]?.time).toBe(String(expected + 5));
    // ...and so is a log appended by the repository without an explicit time.
    host += 1_000;
    const appended = await h.container.users.appendAccessLog({ event: '6', device_id: '1' });
    expect(appended.time).toBe(String(expected + 6));
  });

  it('rejects out-of-range values and impossible dates naming the field; clock unchanged', async () => {
    const host = Date.UTC(2026, 0, 1);
    const { h, token } = await boot({ now: () => host });
    const valid = { day: 1, month: 1, year: 2020, hour: 0, minute: 0, second: 0 };
    for (const [field, value] of [
      ['month', 13],
      ['hour', 24],
      ['minute', 60],
      ['second', -1],
      ['year', '2020'],
      ['day', 1.5],
    ] as const) {
      const res = await post(h, '/set_system_time.fcgi', token, { ...valid, [field]: value });
      expect(res.status, field).toBe(400);
      expect(String(res.body['error-description'])).toContain(field);
    }
    const feb30 = await post(h, '/set_system_time.fcgi', token, { ...valid, day: 30, month: 2 });
    expect(feb30.status).toBe(400);
    const missing = await post(h, '/set_system_time.fcgi', token, {});
    expect(missing.status).toBe(400);
    expect((await post(h, '/system_information.fcgi', token)).body.time).toBe(host / 1000);
  });

  it('exposes one shared injectable Clock in the container', async () => {
    const { h } = await boot({ now: () => 1_000_000 });
    expect(h.container.clock.now()).toBe(1_000_000);
    h.container.clock.set(2_000_000);
    expect(h.container.clock.now()).toBe(2_000_000);
  });
});

describe('reboot', () => {
  it('reboot.fcgi invalidates every session and restarts uptime; emits no push traffic', async () => {
    let host = 1_000_000_000_000;
    const { h } = await boot({ now: () => host });

    host += 3 * 3600_000 + 5 * 60_000 + 7_000;
    // Sessions last an hour on the device clock, so log in after the time passed.
    const token = await login(h.app);
    const other = await login(h.app);
    expect((await post(h, '/system_information.fcgi', token)).body.uptime).toEqual({
      days: 0,
      hours: 3,
      minutes: 5,
      seconds: 7,
    });
    expect(await valid(h, other)).toBe(true);

    const res = await post(h, '/reboot.fcgi', token);
    expect(res.status).toBe(200);

    expect(await valid(h, token)).toBe(false);
    expect(await valid(h, other)).toBe(false);

    const fresh = await login(h.app);
    expect((await post(h, '/system_information.fcgi', fresh)).body.uptime).toEqual({
      days: 0,
      hours: 0,
      minutes: 0,
      seconds: 0,
    });

    // Nothing was dispatched to a monitor target.
    expect((await h.container.logger.query()).filter((r) => r.direction === 'outbound')).toEqual([]);
    // A boot entry was written to the audit log.
    expect(h.container.audit.list(['boot']).map((e) => e.message)).toContain('System rebooted');
  });

  it('GET /reboot needs no session but is refused until url_reboot_enabled is 1', async () => {
    const { h, token } = await boot();
    const refused = await h.app.inject({ method: 'GET', url: '/reboot' });
    expect(refused.statusCode).toBe(403);

    await post(h, '/set_configuration.fcgi', token, { general: { url_reboot_enabled: '1' } });
    const ok = await h.app.inject({ method: 'GET', url: '/reboot' });
    expect(ok.statusCode).toBe(200);
    expect(await valid(h, token)).toBe(false);
  });

  it('reboot_recovery.fcgi behaves as a reboot flagged as update mode', async () => {
    const { h, token } = await boot();
    expect((await post(h, '/reboot_recovery.fcgi', token)).status).toBe(200);
    expect(await valid(h, token)).toBe(false);
    expect(h.container.audit.list(['boot']).map((e) => e.message)).toContain(
      'System rebooted in update (recovery) mode',
    );
  });

  it('requires a session', async () => {
    const { h } = await boot();
    for (const path of ['/reboot.fcgi', '/reboot_recovery.fcgi', '/reset_to_factory_default.fcgi']) {
      const res = await h.app.inject({ method: 'POST', url: path, payload: {}, headers: json });
      expect(res.statusCode, path).toBe(401);
    }
  });
});

describe('reset_to_factory_default.fcgi', () => {
  async function seed(h: TestApp, token: string): Promise<void> {
    await h.container.objectStore.create('users', [{ registration: '1', name: 'Alice' }]);
    await h.container.objectStore.create('groups', [{ name: 'Staff' }]);
    await h.container.objectStore.create('access_logs', [
      { time: '1', event: '7', device_id: '1', user_id: '1' },
    ]);
    await post(h, '/object_add.fcgi', token, {
      object: 'visits',
      name: 'Visits',
      fields: [{ column_name: 'who', name: 'Who', type: 'TEXT', constraint: 'NONE' }],
    });
    expect((await post(h, '/object_metadata.fcgi', token, { filter: 'custom' })).body).toHaveProperty(
      'visits',
    );
    await post(h, '/set_configuration.fcgi', token, {
      general: { beep_enabled: '0' },
      monitor: { hostname: 'h', port: '1', path: 'p' },
    });
    await post(h, '/change_login.fcgi', token, { login: 'boss', password: 'pw' });
    await post(h, '/set_ntp_server.fcgi', token, { server1: 'ntp.example' });
    await post(h, '/recovery_password.fcgi', token, { password: '482913' });
  }

  it('wipes user data and restores configuration, credentials and NTP defaults', async () => {
    const { h, token } = await boot();
    await seed(h, token);
    await post(h, '/set_oem_code.fcgi', token, { oem_code: 'CID', license: 'ABCDE12345' });

    const res = await post(h, '/reset_to_factory_default.fcgi', token);
    expect(res.status).toBe(200);

    // Session ended; the web credentials are back to admin/admin.
    expect(await valid(h, token)).toBe(false);
    const login2 = await h.app.inject({
      method: 'POST',
      url: '/login.fcgi',
      payload: { login: 'boss', password: 'pw' },
      headers: json,
    });
    expect(login2.statusCode).toBe(401);
    const fresh = await login(h.app);

    // Data is gone.
    expect(await h.container.objectStore.load('users')).toEqual([]);
    expect(await h.container.objectStore.load('groups')).toEqual([]);
    expect(await h.container.objectStore.load('access_logs')).toEqual([]);
    const meta = await post(h, '/object_metadata.fcgi', fresh, { filter: 'custom' });
    expect(meta.body).toEqual({});

    // Configuration, NTP and the recovery password are back to defaults.
    expect(
      (await post(h, '/get_configuration.fcgi', fresh, { general: ['beep_enabled'], monitor: ['hostname'] }))
        .body,
    ).toEqual({ general: { beep_enabled: '1' }, monitor: { hostname: '' } });
    expect((await get(h, '/get_ntp_server.fcgi', fresh)).body).toEqual({ server1: 'pool.ntp.org' });
    expect((await post(h, '/recovery_password.fcgi', fresh)).body).toEqual({ enabled: false });

    // The OEM code is preserved.
    expect((await get(h, '/get_oem_code.fcgi', fresh)).body).toEqual({ oem_code: 'CID' });
  });

  it('keep_all_config keeps configuration and credentials but still wipes data', async () => {
    const { h, token } = await boot();
    await seed(h, token);
    const res = await post(h, '/reset_to_factory_default.fcgi', token, { keep_all_config: true });
    expect(res.status).toBe(200);

    expect(await h.container.objectStore.load('users')).toEqual([]);
    const login2 = await h.app.inject({
      method: 'POST',
      url: '/login.fcgi',
      payload: { login: 'boss', password: 'pw' },
      headers: json,
    });
    expect(login2.statusCode).toBe(200);
    const fresh = (login2.json() as { session: string }).session;
    expect(
      (await post(h, '/get_configuration.fcgi', fresh, { general: ['beep_enabled'] })).body,
    ).toEqual({ general: { beep_enabled: '0' } });
    expect((await get(h, '/get_ntp_server.fcgi', fresh)).body).toEqual({ server1: 'ntp.example' });
  });

  it('keep_network_info / keep_osdp_info are accepted; non-boolean flags are a 400 and change nothing', async () => {
    const { h, token } = await boot();
    await h.container.objectStore.create('users', [{ registration: '1', name: 'Alice' }]);
    const bad = await post(h, '/reset_to_factory_default.fcgi', token, { keep_network_info: 'yes' });
    expect(bad.status).toBe(400);
    expect(String(bad.body['error-description'])).toContain('keep_network_info');
    expect(await h.container.objectStore.load('users')).toHaveLength(1);

    const ok = await post(h, '/reset_to_factory_default.fcgi', token, {
      keep_network_info: true,
      keep_osdp_info: false,
    });
    expect(ok.status).toBe(200);
  });
});

describe('delete_admins.fcgi', () => {
  it('removes every administrator role and leaves other users and the web login alone', async () => {
    const { h, token } = await boot();
    await h.container.objectStore.create('users', [
      { registration: '1', name: 'Admin 1' },
      { registration: '2', name: 'Admin 2' },
      { registration: '3', name: 'Regular' },
    ]);
    await h.container.objectStore.create('user_roles', [
      { user_id: 1, role: '1' },
      { user_id: 2, role: '1' },
    ]);
    const res = await post(h, '/delete_admins.fcgi', token);
    expect(res.status).toBe(200);
    expect(await h.container.objectStore.load('user_roles')).toEqual([]);
    expect(await h.container.objectStore.load('users')).toHaveLength(3);
    expect(await valid(h, token)).toBe(true);
  });
});

describe('recovery_password.fcgi', () => {
  it('sets, queries, and removes the update-mode password; the password is never returned', async () => {
    const { h, token } = await boot();
    expect((await post(h, '/recovery_password.fcgi', token, {})).body).toEqual({ enabled: false });

    const set = await post(h, '/recovery_password.fcgi', token, { password: '482913' });
    expect(set.body).toEqual({ enabled: true });
    expect(JSON.stringify(set.body)).not.toContain('482913');
    expect(h.container.deviceState.get('recovery_password') ?? '').not.toContain('482913');
    expect((await post(h, '/recovery_password.fcgi', token, {})).body).toEqual({ enabled: true });

    expect((await post(h, '/recovery_password.fcgi', token, { enabled: false })).body).toEqual({
      enabled: false,
    });
    // Removing when none is set is not an error.
    expect((await post(h, '/recovery_password.fcgi', token, { enabled: false })).status).toBe(200);
  });

  it('password wins when both are sent', async () => {
    const { h, token } = await boot();
    const res = await post(h, '/recovery_password.fcgi', token, { password: '123456', enabled: false });
    expect(res.body).toEqual({ enabled: true });
  });

  it('rejects invalid passwords and enabled values with the documented messages', async () => {
    const { h, token } = await boot();
    for (const password of ['12345', '1234567', 'abcdef', '001818', 482913]) {
      const res = await post(h, '/recovery_password.fcgi', token, { password });
      expect(res.status, String(password)).toBe(400);
      expect(res.body['error-description']).toBe('Invalid recovery password (6 digits expected)');
    }
    const res = await post(h, '/recovery_password.fcgi', token, { enabled: true });
    expect(res.status).toBe(400);
    expect(res.body['error-description']).toBe(
      'Invalid enabled (only false is accepted, use password to enable)',
    );
    expect((await post(h, '/recovery_password.fcgi', token, {})).body).toEqual({ enabled: false });
  });
});

describe('master_password.fcgi', () => {
  it('returns hash and salt; setting a new password changes them and returns nothing', async () => {
    const { h, token } = await boot();
    const first = await post(h, '/master_password.fcgi', token, {});
    expect(first.status).toBe(200);
    expect(typeof first.body.hash).toBe('string');
    expect(typeof first.body.salt).toBe('string');
    // Stable across reads.
    expect((await post(h, '/master_password.fcgi', token, {})).body).toEqual(first.body);

    const set = await post(h, '/master_password.fcgi', token, { password: 'novasenha123' });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({});
    const second = await post(h, '/master_password.fcgi', token, {});
    expect(second.body.hash).not.toBe(first.body.hash);
    expect(JSON.stringify(second.body)).not.toContain('novasenha123');
  });

  it('rejects an empty or non-string password', async () => {
    const { h, token } = await boot();
    expect((await post(h, '/master_password.fcgi', token, { password: '' })).status).toBe(400);
    expect((await post(h, '/master_password.fcgi', token, { password: 5 })).status).toBe(400);
  });
});

describe('request_redirect.fcgi', () => {
  function stub(): {
    calls: RedirectHttpRequest[];
    http: (req: RedirectHttpRequest) => Promise<RedirectHttpResponse>;
  } {
    const calls: RedirectHttpRequest[] = [];
    return {
      calls,
      http: async (req) => {
        calls.push(req);
        if (req.url.endsWith('/login.fcgi')) {
          return {
            statusCode: 200,
            contentType: 'application/json',
            body: Buffer.from(JSON.stringify({ session: 'TARGETSESSION' })),
          };
        }
        return {
          statusCode: 200,
          contentType: 'text/csv; charset=utf-8',
          body: Buffer.from('a,b\r\n1,2\r\n'),
        };
      },
    };
  }

  it('by address: logs in on the target, relays command, query and body, preserves the response', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    const res = await h.app.inject({
      method: 'POST',
      url: `/request_redirect.fcgi?session=${token}&command=load_all&address=192.168.0.10&login=u&password=p&extra=1`,
      payload: '{"x":1}',
      headers: json,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.body).toBe('a,b\r\n1,2\r\n');

    expect(s.calls).toHaveLength(2);
    expect(s.calls[0]?.url).toBe('http://192.168.0.10/login.fcgi');
    expect(JSON.parse(s.calls[0]?.body ?? '')).toEqual({ login: 'u', password: 'p' });
    const forwarded = new URL(s.calls[1]?.url ?? '');
    expect(forwarded.host).toBe('192.168.0.10');
    expect(forwarded.pathname).toBe('/load_all.fcgi');
    expect(forwarded.searchParams.get('session')).toBe('TARGETSESSION');
    expect(forwarded.searchParams.get('extra')).toBe('1');
    expect(forwarded.searchParams.has('login')).toBe(false);
    expect(forwarded.searchParams.has('address')).toBe(false);
    expect(s.calls[1]?.body).toBe('{"x":1}');
    expect(s.calls[1]?.headers['content-type']).toContain('application/json');
  });

  it('by device_id: resolves the address from the devices table', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    const { ids } = await h.container.objectStore.create('devices', [
      { name: 'Door 2', ip: '10.0.0.7' },
    ]);
    const res = await h.app.inject({
      method: 'POST',
      url: `/request_redirect.fcgi?session=${token}&command=load_objects&device_id=${String(ids[0])}`,
      payload: { object: 'users' },
      headers: json,
    });
    expect(res.statusCode).toBe(200);
    expect(s.calls[0]?.url).toBe('http://10.0.0.7/login.fcgi');
  });

  it('validates parameters: command, target mode, self-redirect, unknown device', async () => {
    const s = stub();
    const { h, token } = await boot({ redirectHttp: s.http });
    const url = (q: string): string => `/request_redirect.fcgi?${q}`;

    expect((await post(h, url('address=1.1.1.1&login=a&password=b'), token)).status).toBe(400);
    expect((await post(h, url('command=x'), token)).status).toBe(400);
    const partial = await post(h, url('command=x&address=1.1.1.1&login=a'), token);
    expect(partial.status).toBe(400);
    expect(String(partial.body['error-description'])).toContain('password');
    const self = await post(h, url(`command=x&device_id=${String(TEST_RESOLVED.deviceId)}`), token);
    expect(self.status).toBe(400);
    const selfIp = await post(h, url('command=x&address=192.168.0.129&login=a&password=b'), token);
    expect(selfIp.status).toBe(400);
    expect((await post(h, url('command=x&device_id=999'), token)).status).toBe(400);
    expect(s.calls).toHaveLength(0);
  });

  it('502 when the target is unreachable or refuses the login', async () => {
    const { h, token } = await boot({
      redirectHttp: async () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const down = await post(h, '/request_redirect.fcgi?command=x&address=1.1.1.1&login=a&password=b', token);
    expect(down.status).toBe(502);
    expect(String(down.body['error-description'])).toContain('ECONNREFUSED');
    await h.close();

    const { h: h2, token: t2 } = await boot({
      redirectHttp: async () => ({ statusCode: 401, contentType: undefined, body: Buffer.from('{}') }),
    });
    const refused = await post(h2, '/request_redirect.fcgi?command=x&address=1.1.1.1&login=a&password=b', t2);
    expect(refused.status).toBe(502);
  });
});

describe('OEM code endpoints', () => {
  it('get_oem_code is empty by default; set_oem_code takes effect immediately', async () => {
    const { h, token } = await boot();
    expect((await get(h, '/get_oem_code.fcgi', token)).body).toEqual({ oem_code: '' });
    const set = await post(h, '/set_oem_code.fcgi', token, { oem_code: 'MYOEM', license: 'ABCDE12345' });
    expect(set.status).toBe(200);
    expect((await get(h, '/get_oem_code.fcgi', token)).body).toEqual({ oem_code: 'MYOEM' });
  });

  it('rejects a bad license and line breaks with the documented messages; code unchanged', async () => {
    const { h, token } = await boot();
    const bad = await post(h, '/set_oem_code.fcgi', token, { oem_code: 'X', license: 'short' });
    expect(bad.status).toBe(400);
    expect(bad.body['error-description']).toBe('Invalid license and OEM code');
    const lines = await post(h, '/set_oem_code.fcgi', token, { oem_code: 'A\nB', license: 'ABCDE12345' });
    expect(lines.body['error-description']).toBe('Invalid OEM code: line breaks are not allowed');
    expect((await post(h, '/set_oem_code.fcgi', token, { license: 'ABCDE12345' })).status).toBe(400);
    expect((await get(h, '/get_oem_code.fcgi', token)).body).toEqual({ oem_code: '' });
  });

  it('set_oem_approved_fw: needs a linked code, enforces major/downgrade rules, shows in get_configuration', async () => {
    const { h, token } = await boot(); // firmware 7.14.0
    const body = (approved_fw: string): Record<string, unknown> => ({
      oem_code: 'MYOEM',
      license: 'ABCDE12345',
      approved_fw,
    });

    const unlinked = await post(h, '/set_oem_approved_fw.fcgi', token, body('7.14.0'));
    expect(unlinked.status).toBe(400);
    expect(String(unlinked.body['error-description'])).toContain('invalid OEM code/license');

    await post(h, '/set_oem_code.fcgi', token, { oem_code: 'MYOEM', license: 'ABCDE12345' });

    const mismatch = await post(h, '/set_oem_approved_fw.fcgi', token, {
      ...body('7.14.0'),
      oem_code: 'OTHER',
    });
    expect(String(mismatch.body['error-description'])).toContain('does not match');

    const badFormat = await post(h, '/set_oem_approved_fw.fcgi', token, body('7.14'));
    expect(String(badFormat.body['error-description'])).toContain('Invalid firmware version');
    const otherMajor = await post(h, '/set_oem_approved_fw.fcgi', token, body('8.0.0'));
    expect(String(otherMajor.body['error-description'])).toContain('same major version');
    const downgrade = await post(h, '/set_oem_approved_fw.fcgi', token, body('7.9.0'));
    expect(String(downgrade.body['error-description'])).toContain('not an approved OEM downgrade target');

    const versions = (await post(h, '/get_oem_downgrade_approved_versions.fcgi', token)).body.versions as string[];
    expect(versions).toEqual(['7.12.0', '7.13.2']);

    for (const v of ['7.14.0', '7.13.2', '7.15.1']) {
      const ok = await post(h, '/set_oem_approved_fw.fcgi', token, body(v));
      expect(ok.status, v).toBe(200);
      expect(ok.body).toEqual({});
      expect(
        (await post(h, '/get_configuration.fcgi', token, { general: ['oem_approved_fw'] })).body,
      ).toEqual({ general: { oem_approved_fw: v } });
    }

    // Empty string removes the restriction; removing the OEM code clears it too.
    await post(h, '/set_oem_approved_fw.fcgi', token, body(''));
    expect(
      (await post(h, '/get_configuration.fcgi', token, { general: ['oem_approved_fw'] })).body,
    ).toEqual({ general: { oem_approved_fw: '' } });
    await post(h, '/set_oem_approved_fw.fcgi', token, body('7.14.0'));
    await post(h, '/set_oem_code.fcgi', token, { oem_code: '', license: 'ABCDE12345' });
    expect(
      (await post(h, '/get_configuration.fcgi', token, { general: ['oem_approved_fw'] })).body,
    ).toEqual({ general: { oem_approved_fw: '' } });
  });
});

describe('route methods', () => {
  it('answer 405 for wrong methods on the new system routes', async () => {
    const { h } = await boot();
    for (const [method, path] of [
      ['GET', '/system_information.fcgi'],
      ['GET', '/reboot.fcgi'],
      ['POST', '/reboot'],
      ['GET', '/set_system_time.fcgi'],
      ['POST', '/get_oem_code.fcgi'],
      ['GET', '/request_redirect.fcgi'],
    ] as const) {
      const res = await h.app.inject({ method, url: path });
      expect(res.statusCode, `${method} ${path}`).toBe(405);
    }
  });
});

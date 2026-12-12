/**
 * `get/set_configuration.fcgi` over the full catalog and the NTP endpoints
 * (issue #113), end to end through Fastify.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { buildTestApp, login, type TestApp } from '../test-helpers.js';

let harness: TestApp | undefined;

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

const json = { 'content-type': 'application/json' };

async function call(
  h: TestApp,
  method: 'GET' | 'POST',
  path: string,
  token: string,
  payload?: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await h.app.inject({
    method,
    url: `${path}?session=${token}`,
    ...(payload === undefined ? {} : { payload: payload as object, headers: json }),
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown> };
}

describe('get_configuration / set_configuration catalog', () => {
  it('returns documented defaults for modules beyond monitor (stringified)', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    const res = await call(harness, 'POST', '/get_configuration.fcgi', token, {
      general: ['beep_enabled', 'auto_reboot_days', 'keep_user_image'],
      face_id: ['max_identified_duration', 'mask_detection_enabled'],
      onvif: ['rtsp_port', 'rtsp_codec'],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      general: { beep_enabled: '1', auto_reboot_days: '1111111', keep_user_image: '1' },
      face_id: { max_identified_duration: '30000', mask_detection_enabled: '0' },
      onvif: { rtsp_port: '554', rtsp_codec: 'mjpeg' },
    });
  });

  it('applies the documented example: enable beep, disable SSH', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    const set = await call(harness, 'POST', '/set_configuration.fcgi', token, {
      general: { beep_enabled: '1', ssh_enabled: '0' },
    });
    expect(set.status).toBe(200);
    const get = await call(harness, 'POST', '/get_configuration.fcgi', token, {
      general: ['beep_enabled', 'ssh_enabled'],
    });
    expect(get.body).toEqual({ general: { beep_enabled: '1', ssh_enabled: '0' } });
  });

  it('writes several modules at once and reads them back', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    await call(harness, 'POST', '/set_configuration.fcgi', token, {
      ntp: { enabled: '1', timezone: 'UTC+3' },
      buzzer: { audio_message_authorized: 'disabled', audio_message_volume_gain: '2' },
      identifier: { custom_auth_message: 'Seja bem-vindo', enable_custom_auth_message: 1 },
    });
    const get = await call(harness, 'POST', '/get_configuration.fcgi', token, {
      ntp: ['enabled', 'timezone'],
      buzzer: ['audio_message_authorized', 'audio_message_volume_gain'],
      identifier: ['custom_auth_message', 'enable_custom_auth_message'],
    });
    expect(get.body).toEqual({
      ntp: { enabled: '1', timezone: 'UTC+3' },
      buzzer: { audio_message_authorized: 'disabled', audio_message_volume_gain: '2' },
      identifier: { custom_auth_message: 'Seja bem-vindo', enable_custom_auth_message: '1' },
    });
  });

  it('400 naming the key for an invalid module, key or value; the store is unchanged', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);

    const badModule = await call(harness, 'POST', '/set_configuration.fcgi', token, {
      catra: { anti_passback: '1' },
    });
    expect(badModule.status).toBe(400);
    expect(String(badModule.body['error-description'])).toContain('catra');

    const badKey = await call(harness, 'POST', '/set_configuration.fcgi', token, {
      general: { beep_enabled: '0', made_up_key: '1' },
    });
    expect(badKey.status).toBe(400);
    expect(String(badKey.body['error-description'])).toContain('made_up_key');

    const badValue = await call(harness, 'POST', '/set_configuration.fcgi', token, {
      general: { beep_enabled: '0' },
      led_white: { brightness: 101 },
    });
    expect(badValue.status).toBe(400);
    expect(String(badValue.body['error-description'])).toContain('led_white.brightness');

    const get = await call(harness, 'POST', '/get_configuration.fcgi', token, {
      general: ['beep_enabled'],
      led_white: ['brightness'],
    });
    expect(get.body).toEqual({ general: { beep_enabled: '1' }, led_white: { brightness: '100' } });
  });

  it('refuses to set oem_approved_fw (use set_oem_approved_fw)', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    const res = await call(harness, 'POST', '/set_configuration.fcgi', token, {
      general: { oem_approved_fw: '7.14.0' },
    });
    expect(res.status).toBe(400);
    expect(String(res.body['error-description'])).toContain(
      'Use the set_oem_approved_fw command to change this parameter',
    );
  });

  it('records configuration changes in the audit log without values', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    await call(harness, 'POST', '/set_configuration.fcgi', token, {
      onvif: { rtsp_password: 'hunter2' },
    });
    const entries = harness.container.audit.list(['config']);
    expect(entries.map((e) => e.message).join('\n')).toContain('onvif.rtsp_password');
    expect(entries.map((e) => e.message).join('\n')).not.toContain('hunter2');
  });
});

describe('NTP server endpoints', () => {
  it('returns a primary server by default, then what was set (server2 only when set)', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);

    const initial = await call(harness, 'GET', '/get_ntp_server.fcgi', token);
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({ server1: 'pool.ntp.org' });

    const set = await call(harness, 'POST', '/set_ntp_server.fcgi', token, {
      server1: 'pool.ntp.org',
      server2: 'time.google.com',
    });
    expect(set.status).toBe(200);
    expect((await call(harness, 'GET', '/get_ntp_server.fcgi', token)).body).toEqual({
      server1: 'pool.ntp.org',
      server2: 'time.google.com',
    });

    await call(harness, 'POST', '/set_ntp_server.fcgi', token, { server1: 'a.example' });
    expect((await call(harness, 'GET', '/get_ntp_server.fcgi', token)).body).toEqual({
      server1: 'a.example',
    });
  });

  it('server1 is required and must look like a host; nothing changes on 400', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    const missing = await call(harness, 'POST', '/set_ntp_server.fcgi', token, {
      server2: 'time.google.com',
    });
    expect(missing.status).toBe(400);
    expect(String(missing.body['error-description'])).toContain('server1');

    const spaces = await call(harness, 'POST', '/set_ntp_server.fcgi', token, {
      server1: 'ok.example',
      server2: 'bad host',
    });
    expect(spaces.status).toBe(400);
    expect(String(spaces.body['error-description'])).toContain('server2');
    expect((await call(harness, 'GET', '/get_ntp_server.fcgi', token)).body).toEqual({
      server1: 'pool.ntp.org',
    });
  });

  it('get_ntp_server_status returns { server_status: boolean }', async () => {
    harness = await buildTestApp();
    const token = await login(harness.app);
    expect((await call(harness, 'GET', '/get_ntp_server_status.fcgi', token)).body).toEqual({
      server_status: true,
    });
  });

  it('requires a session and the documented methods', async () => {
    harness = await buildTestApp();
    expect((await harness.app.inject({ method: 'GET', url: '/get_ntp_server.fcgi' })).statusCode).toBe(401);
    expect((await harness.app.inject({ method: 'POST', url: '/get_ntp_server.fcgi' })).statusCode).toBe(405);
    expect((await harness.app.inject({ method: 'GET', url: '/set_ntp_server.fcgi' })).statusCode).toBe(405);
  });
});

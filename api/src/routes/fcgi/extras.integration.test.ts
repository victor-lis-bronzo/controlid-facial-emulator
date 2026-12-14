/**
 * SIP intercom (#173), spoken messages / kiosk icons / streaming (#174) and network / Wi-Fi (#175).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { syntheticPng } from '../../services/image-utils.js';

const IDFACE_V6 = { deviceModel: 'idface', firmwareVersion: '6.24.0', firmwareLine: 'V6' } as const;
const MAX_V7 = { deviceModel: 'idface-max', firmwareVersion: '7.14.0', firmwareLine: 'V7' } as const;
const MAX_V8 = { deviceModel: 'idface-max', firmwareVersion: '8.7.0', firmwareLine: 'V8' } as const;

const open: DeviceHarness[] = [];
async function boot(resolved: ConstructorParameters<typeof DeviceHarness>[0] = MAX_V7): Promise<DeviceHarness> {
  const h = await new DeviceHarness(resolved).boot();
  open.push(h);
  return h;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((h) => h.close()));
});

const png = (): Buffer => syntheticPng(200, 200, 1);
const wav = (n = 10): Buffer => Buffer.alloc(n, 1);
const jpeg = (): Buffer => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const svg = (body = ''): Buffer => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${body}><rect/></svg>`);
const MB2 = 2 * 1024 * 1024;

describe('SIP intercom', () => {
  it('is not available on a Lite iDFace', async () => {
    const h = await boot(IDFACE_V6);
    expect((await h.post('/make_sip_call.fcgi', { target: '503' })).status).toBe(400);
    expect((await h.post('/get_sip_status.fcgi')).status).toBe(400);
  });

  it('reports the SIP status and starts / ends a call, notifying the monitor', async () => {
    const h = await boot();
    await h.configureMonitor();
    expect((await h.post('/get_sip_status.fcgi')).body).toEqual({ status: -1, in_call: false });
    await h.post('/set_configuration.fcgi', { pjsip: { enabled: '1', server_ip: 'sip.test' } });
    expect((await h.post('/get_sip_status.fcgi')).body).toEqual({ status: 200, in_call: false });
    expect((await h.post('/make_sip_call.fcgi', { target: '503' })).status).toBe(200);
    expect((await h.post('/get_sip_status.fcgi')).body.in_call).toBe(true);
    expect(await h.pushesTo('sip_call')).toHaveLength(1);
    await h.post('/finalize_sip_call.fcgi');
    expect((await h.post('/get_sip_status.fcgi')).body.in_call).toBe(false);
    expect((await h.post('/make_sip_call.fcgi', {})).status).toBe(400);
    expect((await h.post('/make_sip_conference.fcgi', {})).status).toBe(200);
  });

  it('stores the audio message in chunks and the phone icon', async () => {
    const h = await boot();
    expect((await h.post('/has_pjsip_audio_message.fcgi')).body).toEqual({ file_exists: false });
    await h.binary('/set_pjsip_audio_message.fcgi?current=1&total=2', wav(5));
    expect((await h.post('/has_pjsip_audio_message.fcgi')).body).toEqual({ file_exists: false });
    await h.binary('/set_pjsip_audio_message.fcgi?current=2&total=2', wav(3));
    expect((await h.post('/has_pjsip_audio_message.fcgi')).body).toEqual({ file_exists: true });
    const got = await h.post('/get_pjsip_audio_message.fcgi');
    expect(got.type).toContain('audio/wav');
    expect(got.rawBytes.length).toBe(8);
    expect((await h.binary('/set_pjsip_audio_message.fcgi?current=3&total=2', wav())).status).toBe(400);

    expect((await h.get('/get_phone_icon.fcgi')).status).toBe(404);
    expect((await h.binary('/set_phone_icon.fcgi', Buffer.from('nope'))).status).toBe(400);
    expect((await h.binary('/set_phone_icon.fcgi', png())).status).toBe(200);
    expect((await h.get('/get_phone_icon.fcgi')).type).toContain('image/png');
    await h.post('/remove_phone_icon.fcgi');
    expect((await h.get('/get_phone_icon.fcgi')).status).toBe(404);
  });
});

describe('chunked upload limits', () => {
  it('accepts a chunk of exactly 2 MB and rejects one over MAX_CHUNK_BYTES', async () => {
    const h = await boot();
    const ok = await h.binary('/set_pjsip_audio_message.fcgi?current=1&total=2', Buffer.alloc(MB2, 1));
    expect(ok.status).toBe(200);
    expect((await h.binary('/set_pjsip_audio_message.fcgi?current=2&total=2', wav(4))).status).toBe(200);
    expect((await h.post('/get_pjsip_audio_message.fcgi')).rawBytes.length).toBe(MB2 + 4);
    const over = await h.binary('/set_pjsip_audio_message.fcgi?current=1&total=2', Buffer.alloc(MB2 + 1, 1));
    expect(over.status).toBe(413);
  });

  it('takes 2 MB chunks on every upload route', async () => {
    const h = await boot();
    const big = Buffer.alloc(MB2, 1);
    expect((await h.binary('/set_audio_access_message.fcgi?event=authorized&current=1&total=3', big)).status).toBe(200);
    expect((await h.binary('/send_video.fcgi?current=1&total=10', big)).status).toBe(200);
  });

  it('rejects a total that exceeds the size limit and a file larger than it', async () => {
    const h = await boot();
    // 5 MB audio limit -> at most 3 chunks of 2 MB.
    expect((await h.binary('/set_pjsip_audio_message.fcgi?current=1&total=4', wav())).status).toBe(400);
    const big = Buffer.alloc(MB2, 1);
    expect((await h.binary('/set_pjsip_audio_message.fcgi?current=1&total=3', big)).status).toBe(200);
    expect((await h.binary('/set_pjsip_audio_message.fcgi?current=2&total=3', big)).status).toBe(200);
    expect((await h.binary('/set_pjsip_audio_message.fcgi?current=3&total=3', big)).status).toBe(400);
    expect((await h.post('/has_pjsip_audio_message.fcgi')).body).toEqual({ file_exists: false });
  });
});

describe('spoken access messages', () => {
  it('uploads per event and reports which exist', async () => {
    const h = await boot(IDFACE_V6);
    expect((await h.post('/has_audio_access_messages.fcgi')).body).toEqual({
      not_identified: false,
      authorized: false,
      not_authorized: false,
      use_mask: false,
    });
    expect((await h.binary('/set_audio_access_message.fcgi?event=authorized&current=1&total=1', wav())).status).toBe(200);
    expect((await h.post('/has_audio_access_messages.fcgi')).body.authorized).toBe(true);
    expect((await h.post('/get_audio_access_message.fcgi', { event: 'authorized' })).rawBytes.length).toBe(10);
    expect((await h.post('/get_audio_access_message.fcgi', { event: 'use_mask' })).status).toBe(404);
    expect((await h.binary('/set_audio_access_message.fcgi?event=bogus&current=1&total=1', wav())).status).toBe(400);
  });
});

describe('kiosk icons', () => {
  it('lists, uploads (max 4), reads and deletes', async () => {
    const h = await boot();
    expect((await h.get('/get_kiosk_icons_list.fcgi')).body).toEqual({ icons: [], max_files: 4 });
    const content: Record<string, Buffer> = { 'a.png': png(), 'b.svg': svg(), 'c.jpg': jpeg(), 'd.jpeg': jpeg() };
    for (const [name, bytes] of Object.entries(content)) {
      expect((await h.binary(`/set_kiosk_icon.fcgi?filename=${name}`, bytes)).body).toEqual({ success: true, filename: name });
    }
    expect((await h.binary('/set_kiosk_icon.fcgi?filename=e.png', png())).status).toBe(400);
    expect((await h.binary('/set_kiosk_icon.fcgi?filename=a.png', png())).status).toBe(200); // replace
    expect((await h.binary('/set_kiosk_icon.fcgi?filename=x.gif', png())).status).toBe(400);
    expect((await h.get('/get_kiosk_icons_list.fcgi')).body.icons).toHaveLength(4);
    expect((await h.get('/get_kiosk_icon.fcgi?filename=b.svg')).type).toContain('image/svg+xml');
    expect((await h.get('/get_kiosk_icon.fcgi?filename=zz.png')).status).toBe(404);
    expect((await h.call('POST', '/delete_kiosk_icon.fcgi?filename=a.png', {})).body).toEqual({ success: true });
  });

  it('serves icons as inert files (nosniff + sandboxed CSP)', async () => {
    const h = await boot();
    await h.binary('/set_kiosk_icon.fcgi?filename=b.svg', svg());
    await h.binary('/set_phone_icon.fcgi', png());
    await h.binary('/set_streaming_logo.fcgi', png());
    for (const path of ['/get_kiosk_icon.fcgi?filename=b.svg', '/get_phone_icon.fcgi', '/get_streaming_logo.fcgi']) {
      const res = await h.app.app.inject({ method: 'GET', url: `${path}${path.includes('?') ? '&' : '?'}session=${h.token}` });
      expect(res.statusCode).toBe(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    }
  });

  it('validates the content of an icon against its extension', async () => {
    const h = await boot();
    const set = (name: string, bytes: Buffer): Promise<{ status: number }> =>
      h.binary(`/set_kiosk_icon.fcgi?filename=${name}`, bytes);
    expect((await set('a.png', jpeg())).status).toBe(400);
    expect((await set('a.png', Buffer.from('nope'))).status).toBe(400);
    expect((await set('a.jpg', png())).status).toBe(400);
    expect((await set('a.jpeg', Buffer.from('nope'))).status).toBe(400);
    expect((await set('a.svg', png())).status).toBe(400);
    expect((await set('a.svg', Buffer.from('<html></html>'))).status).toBe(400);
    expect((await set('a.svg', Buffer.from('<svg><script>alert(1)</script></svg>'))).status).toBe(400);
    expect((await set('a.svg', Buffer.from('<svg><SCRIPT src=x></SCRIPT></svg>'))).status).toBe(400);
    expect((await set('a.svg', svg('onload="alert(1)"'))).status).toBe(400);
    expect((await set('a.svg', Buffer.from("<svg><rect onclick = 'x()'/></svg>"))).status).toBe(400);
    expect((await set('a.svg', svg())).status).toBe(200);
    expect((await h.get('/get_kiosk_icons_list.fcgi')).body.icons).toEqual([{ filename: 'a.svg' }]);
  });

  it('exists on the iDFace Max and on any V8, not on an iDFace V6', async () => {
    expect((await (await boot(IDFACE_V6)).get('/get_kiosk_icons_list.fcgi')).status).toBe(404);
    expect((await (await boot(MAX_V8)).get('/get_kiosk_icons_list.fcgi')).status).toBe(200);
  });
});

describe('streaming', () => {
  it('stores and removes the logo (PNG only)', async () => {
    const h = await boot(IDFACE_V6);
    expect((await h.get('/get_streaming_logo.fcgi')).status).toBe(404);
    expect((await h.binary('/set_streaming_logo.fcgi', Buffer.from('x'))).status).toBe(400);
    expect((await h.binary('/set_streaming_logo.fcgi', png())).status).toBe(200);
    expect((await h.get('/get_streaming_logo.fcgi')).type).toContain('image/png');
    await h.post('/remove_streaming_logo.fcgi');
    expect((await h.get('/get_streaming_logo.fcgi')).status).toBe(404);
  });

  it('custom videos exist on V7/V8 only', async () => {
    const v6 = await boot(IDFACE_V6);
    expect((await v6.binary('/send_video.fcgi?current=1&total=1', wav())).status).toBe(404);
    expect((await v6.post('/set_custom_video.fcgi', { custom_video_enabled: 1 })).status).toBe(404);
    const v7 = await boot();
    expect((await v7.binary('/send_video.fcgi?current=1&total=1', wav())).status).toBe(200);
    expect((await v7.post('/set_custom_video.fcgi', { custom_video_enabled: 1, video_name: 'a.mp4' })).status).toBe(200);
    expect((await v7.post('/set_custom_video.fcgi', { custom_video_enabled: 5 })).status).toBe(400);
    expect((await v7.post('/remove_custom_video.fcgi')).status).toBe(200);
  });
});

describe('network', () => {
  const NET = {
    ip: '192.168.0.33',
    netmask: '255.255.255.0',
    gateway: '192.168.0.1',
    custom_hostname_enabled: true,
    device_hostname: 'ControlID',
    web_server_port: 80,
    ssl_enabled: false,
    self_signed_certificate: true,
    primary_dns: '1.1.1.1',
    secondary_dns: '1.1.4.4',
  };
  const network = async (h: DeviceHarness): Promise<Record<string, unknown>> =>
    (await h.post('/system_information.fcgi')).body.network;

  it('saves the settings (no return) and shows them in system_information', async () => {
    const h = await boot();
    const res = await h.post('/set_system_network.fcgi', NET);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
    expect(await network(h)).toMatchObject({
      ip: '192.168.0.33',
      primary_dns: '1.1.1.1',
      custom_hostname_enabled: true,
      device_hostname: 'ControlID',
      web_server_port: 80,
    });
  });

  it('rejects an invalid address on V6/V7 with 400 and answers a result code on V8', async () => {
    expect((await (await boot()).post('/set_system_network.fcgi', { ...NET, ip: '999.1.1.1' })).status).toBe(400);
    const v8 = await boot(MAX_V8);
    expect((await v8.post('/set_system_network.fcgi', NET)).body).toEqual({ result: 5 });
    expect((await v8.post('/set_system_network.fcgi', { ...NET, ip: 'x' })).body).toEqual({ result: 0 });
    expect((await v8.post('/set_system_network.fcgi', { ...NET, netmask: '255.0.255.0' })).body).toEqual({ result: 1 });
    expect((await v8.post('/set_system_network.fcgi', { ...NET, gateway: '1.1' })).body).toEqual({ result: 2 });
    expect((await v8.post('/set_system_network.fcgi', { ...NET, web_server_port: 70000 })).body).toEqual({ result: 3 });
  });

  it('a factory reset forgets the saved network unless keep_network_info', async () => {
    const h = await boot();
    await h.post('/set_system_network.fcgi', NET);
    await h.post('/reset_to_factory_default.fcgi', { keep_network_info: true });
    const login = await h.app.app.inject({ method: 'POST', url: '/login.fcgi', payload: { login: 'admin', password: 'admin' } });
    h.token = (login.json() as { session: string }).session;
    expect((await network(h)).ip).toBe('192.168.0.33');
    await h.post('/reset_to_factory_default.fcgi', {});
    const again = await h.app.app.inject({ method: 'POST', url: '/login.fcgi', payload: { login: 'admin', password: 'admin' } });
    h.token = (again.json() as { session: string }).session;
    expect((await network(h)).ip).toBe('192.168.0.129');
  });

  it('check_ip_conflict', async () => {
    const h = await boot();
    expect((await h.post('/check_ip_conflict.fcgi', { interface: '1', ip: '192.168.0.129' })).body).toEqual({ conflict: false });
    expect((await h.post('/check_ip_conflict.fcgi', { interface: '2', ip: '192.168.0.129' })).body).toEqual({ conflict: true });
    expect((await h.post('/check_ip_conflict.fcgi', { interface: 1, ip: '192.168.0.129' })).body).toEqual({ conflict: false });
    expect((await h.post('/check_ip_conflict.fcgi', { interface: 2, ip: '192.168.0.129' })).body).toEqual({ conflict: true });
    expect((await h.post('/check_ip_conflict.fcgi', { ip: 'bad' })).status).toBe(400);
  });

  it('snmp_agent.snmp_enabled is configurable', async () => {
    const h = await boot();
    expect((await h.post('/set_configuration.fcgi', { snmp_agent: { snmp_enabled: '1' } })).status).toBe(200);
    expect((await h.post('/get_configuration.fcgi', { snmp_agent: ['snmp_enabled'] })).body).toEqual({ snmp_agent: { snmp_enabled: '1' } });
  });
});

describe('Wi-Fi (V8 only)', () => {
  it('is not available before V8', async () => {
    expect((await (await boot()).post('/wifi_scan.fcgi')).status).toBe(404);
  });

  it('source -> scan -> settings -> data -> forget', async () => {
    const h = await boot(MAX_V8);
    expect((await h.post('/get_wifi_data.fcgi')).body).toMatchObject({ source: 'disabled', status: 'not_connected', priority: 'wired' });
    expect((await h.post('/wifi_scan.fcgi')).body).toEqual({ networks: [] });
    await h.post('/set_wifi_source.fcgi', { source: 'internal' });
    const scan = (await h.post('/wifi_scan.fcgi')).body.networks;
    expect(scan.map((n: { ssid: string }) => n.ssid)).toEqual(['Corporativa', 'Visitantes']);
    expect(scan[0]).not.toHaveProperty('psk');
    expect((await h.post('/set_wifi_settings.fcgi', { ssid: 'Corporativa', psk: 'bad' })).body).toEqual({ result: 1 });
    expect((await h.post('/set_wifi_settings.fcgi', { ssid: 'Nowhere', psk: '' })).body).toEqual({ result: 2 });
    expect((await h.post('/set_wifi_settings.fcgi', { ssid: 'Corporativa', psk: 'senha123' })).body).toEqual({ result: 0 });
    expect((await h.post('/get_wifi_data.fcgi')).body).toEqual({
      available_adapters: ['internal'],
      ssid: 'Corporativa',
      psk: 'senha123',
      priority: 'wireless',
      status: 'connected',
      connected_ssid: 'Corporativa',
      source: 'internal',
    });
    await h.post('/forget_wifi_connected_network.fcgi');
    expect((await h.post('/get_wifi_data.fcgi')).body.status).toBe('not_connected');
  });

  it('rejects an unknown wifi source and keeps the connection when the source is unchanged', async () => {
    const h = await boot(MAX_V8);
    expect((await h.post('/set_wifi_source.fcgi', { source: 'bluetooth' })).status).toBe(400);
    expect((await h.post('/set_wifi_source.fcgi', {})).status).toBe(400);
    await h.post('/set_wifi_source.fcgi', { source: 'internal' });
    await h.post('/set_wifi_settings.fcgi', { ssid: 'Corporativa', psk: 'senha123' });
    expect((await h.post('/set_wifi_source.fcgi', { source: 'internal' })).status).toBe(200);
    expect((await h.post('/get_wifi_data.fcgi')).body).toMatchObject({ status: 'connected', ssid: 'Corporativa' });
    expect((await h.post('/set_wifi_source.fcgi', { source: 'usb' })).status).toBe(200);
    expect((await h.post('/get_wifi_data.fcgi')).body).toMatchObject({ status: 'not_connected', source: 'usb' });
  });
});

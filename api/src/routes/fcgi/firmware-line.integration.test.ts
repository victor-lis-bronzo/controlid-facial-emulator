/**
 * Firmware line (V6 / V7 / V8) gating: endpoints and fields that exist on some lines only (#171).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { firmwareLineOf, serialPrefix } from '../../shared/firmware-line.js';

const LINES = {
  V6: { deviceModel: 'idface', firmwareVersion: '6.24.0', firmwareLine: 'V6' },
  V7: { deviceModel: 'idface-max', firmwareVersion: '7.14.0', firmwareLine: 'V7' },
  V8: { deviceModel: 'idface-max', firmwareVersion: '8.7.0', firmwareLine: 'V8' },
} as const;

const open: DeviceHarness[] = [];
async function boot(line: keyof typeof LINES): Promise<DeviceHarness> {
  const h = await new DeviceHarness(LINES[line]).boot();
  open.push(h);
  return h;
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((h) => h.close()));
});

describe('firmware line derivation', () => {
  it('maps the major version to a line and the docs serial prefixes', () => {
    expect(firmwareLineOf('6.24.0', 'idface')).toBe('V6');
    expect(firmwareLineOf('7.14.0', 'idface-max')).toBe('V7');
    expect(firmwareLineOf('8.7.0', 'idface')).toBe('V8');
    expect(firmwareLineOf('9.0.0', 'idface-max')).toBe('V7');
    expect(serialPrefix('idface', 'V6')).toBe('0M01');
    expect(serialPrefix('idface-max', 'V7')).toBe('0X01');
    expect(serialPrefix('idface', 'V8')).toBe('0M05');
    expect(serialPrefix('idface-max', 'V8')).toBe('0X05');
  });
});

describe('V6-only endpoints', () => {
  it.each(['V7', 'V8'] as const)('camera calibration and is_identifying answer 404 on %s', async (line) => {
    const h = await boot(line);
    expect((await h.post('/remote_camera_calibration.fcgi', { timeout: 60 })).status).toBe(404);
    expect((await h.post('/camera_calibration_status.fcgi')).status).toBe(404);
    expect((await h.post('/cancel_remote_camera_calibration.fcgi')).status).toBe(404);
    expect((await h.get('/is_identifying.fcgi')).status).toBe(404);
  });

  it('exist on V6', async () => {
    const h = await boot('V6');
    expect((await h.post('/camera_calibration_status.fcgi')).status).toBe(200);
    expect((await h.get('/is_identifying.fcgi')).status).toBe(200);
  });
});

describe('configuration gated by line', () => {
  it('rejects ihm_enterprise_mode on V7 and accepts it on V6 / V8', async () => {
    const v7 = await boot('V7');
    expect(
      (await v7.post('/set_configuration.fcgi', { general: { ihm_enterprise_mode: '0' } })).status,
    ).toBe(400);
    for (const line of ['V6', 'V8'] as const) {
      const h = await boot(line);
      expect(
        (await h.post('/set_configuration.fcgi', { general: { ihm_enterprise_mode: '0' } })).status,
      ).toBe(200);
    }
  });

  it('exposes the kiosk module as guiFaceID on V7 and guiFaceIDMax on V8', async () => {
    const v7 = await boot('V7');
    expect((await v7.post('/get_configuration.fcgi', { guiFaceID: ['kiosk_mode_enabled'] })).status).toBe(200);
    expect((await v7.post('/get_configuration.fcgi', { guiFaceIDMax: ['kiosk_mode_enabled'] })).status).toBe(400);
    const v8 = await boot('V8');
    expect((await v8.post('/get_configuration.fcgi', { guiFaceIDMax: ['kiosk_mode_enabled'] })).status).toBe(200);
    expect((await v8.post('/get_configuration.fcgi', { guiFaceID: ['kiosk_mode_enabled'] })).status).toBe(400);
  });

  it('daylight_savings_time_*_time is V7 only', async () => {
    const v6 = await boot('V6');
    expect(
      (await v6.post('/set_configuration.fcgi', { general: { daylight_savings_time_start_time: '0100' } })).status,
    ).toBe(400);
  });
});

describe('system_information by line', () => {
  it('reports auto_dns_enabled on V6 and the Wi-Fi fields on V8 only', async () => {
    const net = async (line: keyof typeof LINES): Promise<Record<string, unknown>> => {
      const h = await boot(line);
      return ((await h.post('/system_information.fcgi')).body as { network: Record<string, unknown> }).network;
    };
    expect(await net('V6')).toHaveProperty('auto_dns_enabled');
    expect(await net('V6')).not.toHaveProperty('ip_wifi');
    expect(await net('V7')).not.toHaveProperty('auto_dns_enabled');
    expect(await net('V8')).toHaveProperty('ip_wifi');
  });
});

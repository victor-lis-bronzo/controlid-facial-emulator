/**
 * Mocked camera (#125): remote calibration state machine over the device clock,
 * `get_last_snapshot`, `save_screenshot` and the control-panel snapshot.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { login } from '../test-helpers.js';
import { BLANK_JPEG, readImageInfo, syntheticPng } from '../../services/image-utils.js';
import { CALIBRATED_OFFSET, CALIBRATION_DURATION_MS } from '../../services/camera-service.js';

/** Camera calibration exists on firmware V6 (iDFace) only. */
const V6 = { deviceModel: 'idface', firmwareVersion: '6.24.0', firmwareLine: 'V6' } as const;

let h: DeviceHarness;

beforeEach(async () => {
  h = await new DeviceHarness(V6).boot();
});
afterEach(async () => {
  await h.close();
});

const status = async (): Promise<Record<string, unknown>> => (await h.post('/camera_calibration_status.fcgi')).body;

describe('calibration', () => {
  it('starts uncalibrated and idle', async () => {
    expect(await status()).toEqual({ calibrated: false, discrepancy_offset: 0, running: false });
  });

  it('runs, then records the calibration once the mock duration has passed on the device clock', async () => {
    expect((await h.post('/remote_camera_calibration.fcgi', { timeout: 120 })).body).toEqual({});
    expect(await status()).toEqual({ calibrated: false, discrepancy_offset: 0, running: true });
    h.clock += CALIBRATION_DURATION_MS - 1;
    expect((await status()).running).toBe(true);
    h.clock += 1;
    expect(await status()).toEqual({ calibrated: true, discrepancy_offset: CALIBRATED_OFFSET, running: false });
  });

  it('defaults the timeout and rejects one outside 10..600 with the documented message', async () => {
    expect((await h.post('/remote_camera_calibration.fcgi')).status).toBe(200);
    for (const timeout of [9, 601, 'x', 10.5]) {
      const res = await h.post('/remote_camera_calibration.fcgi', { timeout });
      expect(res.status).toBe(400);
      expect(res.body['error-description']).toBe('Invalid timeout (10 to 600 seconds expected)');
    }
    expect((await h.post('/remote_camera_calibration.fcgi', { timeout: 10 })).status).toBe(200);
    expect((await h.post('/remote_camera_calibration.fcgi', { timeout: 600 })).status).toBe(200);
  });

  it('cancel stops a running calibration without recording one, and is a no-op otherwise', async () => {
    expect((await h.post('/cancel_remote_camera_calibration.fcgi')).body).toEqual({});
    await h.post('/remote_camera_calibration.fcgi');
    h.clock += 1000;
    await h.post('/cancel_remote_camera_calibration.fcgi');
    expect(await status()).toEqual({ calibrated: false, discrepancy_offset: 0, running: false });
    h.clock += 60_000;
    expect((await status()).calibrated).toBe(false);
  });

  it('starting again restarts the calibration with a fresh clock', async () => {
    await h.post('/remote_camera_calibration.fcgi');
    h.clock += CALIBRATION_DURATION_MS - 1000;
    await h.post('/remote_camera_calibration.fcgi');
    h.clock += CALIBRATION_DURATION_MS - 1000;
    expect((await status()).running).toBe(true);
  });

  it('a reboot closes the calibration screen; a factory reset forgets the calibration', async () => {
    await h.post('/remote_camera_calibration.fcgi');
    await h.post('/reboot.fcgi');
    h.token = await login(h.app.app); // a reboot ends every session
    expect((await status()).running).toBe(false);

    await h.post('/remote_camera_calibration.fcgi');
    h.clock += CALIBRATION_DURATION_MS;
    expect((await status()).calibrated).toBe(true);
    await h.post('/reset_to_factory_default.fcgi', {});
    h.token = await login(h.app.app);
    expect(await status()).toEqual({ calibrated: false, discrepancy_offset: 0, running: false });
  });

  it('needs a session and the documented method', async () => {
    expect((await h.call('POST', '/camera_calibration_status.fcgi', {}, { session: false })).status).toBe(401);
    expect((await h.get('/camera_calibration_status.fcgi')).status).toBe(405);
    expect((await h.get('/remote_camera_calibration.fcgi')).status).toBe(405);
  });
});

describe('get_last_snapshot', () => {
  it('returns the factory JPEG, then the injected image, as image_base64', async () => {
    expect((await h.get('/get_last_snapshot.fcgi')).body).toEqual({ image_base64: BLANK_JPEG.toString('base64') });

    const png = syntheticPng(32, 24, 3);
    const set = await h.panel('POST', '/api/camera/snapshot', { image_base64: png.toString('base64') });
    expect(set.body).toEqual({ mime: 'image/png', bytes: png.length });
    expect((await h.get('/get_last_snapshot.fcgi')).body).toEqual({ image_base64: png.toString('base64') });

    await h.panel('DELETE', '/api/camera/snapshot');
    expect((await h.get('/get_last_snapshot.fcgi')).body.image_base64).toBe(BLANK_JPEG.toString('base64'));
  });

  it('the snapshot can be set from raw bytes and read back with the right content type', async () => {
    const png = syntheticPng(16, 16, 2);
    const res = await h.call('POST', '/api/camera/snapshot', undefined, {
      session: false,
      contentType: 'application/octet-stream',
      raw: png,
    });
    expect(res.status).toBe(200);
    const back = await h.panel('GET', '/api/camera/snapshot');
    expect(back.type).toContain('image/png');
    expect(back.rawBytes.equals(png)).toBe(true);
  });

  it('rejects an injected snapshot that is not a JPEG / PNG', async () => {
    expect((await h.panel('POST', '/api/camera/snapshot', { image_base64: Buffer.from('nope').toString('base64') })).status).toBe(400);
    expect((await h.panel('POST', '/api/camera/snapshot', {})).status).toBe(400);
  });

  it('is a GET behind a session', async () => {
    expect((await h.call('GET', '/get_last_snapshot.fcgi', undefined, { session: false })).status).toBe(401);
    expect((await h.post('/get_last_snapshot.fcgi')).status).toBe(405);
  });
});

describe('save_screenshot', () => {
  it('returns a PNG by default (frame_type camera, camera rgb, format_type png)', async () => {
    const res = await h.post('/save_screenshot.fcgi', {});
    expect(res.status).toBe(200);
    expect(res.type).toContain('image/png');
    expect(readImageInfo(res.rawBytes)).toMatchObject({ mime: 'image/png' });
  });

  it('format_type base64 answers {image_base64}', async () => {
    const res = await h.post('/save_screenshot.fcgi', { frame_type: 'screen', camera: 'ir', format_type: 'base64' });
    expect(res.type).toContain('application/json');
    expect(readImageInfo(Buffer.from(res.body.image_base64, 'base64'))?.mime).toBe('image/png');
  });

  it('every frame type and camera is a different image', async () => {
    const seen = new Set<string>();
    for (const frame_type of ['camera', 'screen', 'display']) {
      for (const camera of ['rgb', 'ir']) {
        seen.add((await h.post('/save_screenshot.fcgi', { frame_type, camera })).rawBytes.toString('base64'));
      }
    }
    expect(seen.size).toBe(6);
  });

  it('the camera frame is the injected snapshot, with its own content type', async () => {
    await h.panel('POST', '/api/camera/snapshot', { image_base64: BLANK_JPEG.toString('base64') });
    const res = await h.post('/save_screenshot.fcgi', { frame_type: 'camera', camera: 'rgb' });
    expect(res.type).toContain('image/jpeg');
    expect(res.rawBytes.equals(BLANK_JPEG)).toBe(true);
    expect((await h.post('/save_screenshot.fcgi', { frame_type: 'screen' })).type).toContain('image/png');
  });

  it('rejects unknown parameter values', async () => {
    for (const body of [{ frame_type: 'x' }, { camera: 'x' }, { format_type: 'jpg' }]) {
      expect((await h.post('/save_screenshot.fcgi', body)).status).toBe(400);
    }
  });

  it('is a POST behind a session', async () => {
    expect((await h.call('POST', '/save_screenshot.fcgi', {}, { session: false })).status).toBe(401);
    expect((await h.get('/save_screenshot.fcgi')).status).toBe(405);
  });
});

describe('control panel', () => {
  it('GET /api/camera reports calibration and snapshot', async () => {
    expect((await h.panel('GET', '/api/camera')).body).toEqual({
      calibration: { calibrated: false, discrepancy_offset: 0, running: false },
      snapshot: { mime: 'image/jpeg', bytes: BLANK_JPEG.length },
    });
  });
});

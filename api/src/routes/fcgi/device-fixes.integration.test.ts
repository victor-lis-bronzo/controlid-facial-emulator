/**
 * Fixes from the star-condomine QA run (#167, #168): the session outlives a device
 * clock change, and an `auto` face enrollment captures by itself.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';

let h: DeviceHarness;
afterEach(async () => {
  await h.close();
});

describe('session lifetime vs the device clock (#167)', () => {
  it('keeps the session after set_system_time moves the clock forward', async () => {
    h = await new DeviceHarness().boot();
    const set = await h.post('/set_system_time.fcgi', {
      day: 1, month: 1, year: 2031, hour: 12, minute: 0, second: 0,
    });
    expect(set.status).toBe(200);
    const res = await h.post('/get_configuration.fcgi', { general: ['online'] });
    expect(res.status).toBe(200);
  });
});

describe('sessions that follow the device clock (#208)', () => {
  it('expires the session when set_system_time moves the clock past the TTL', async () => {
    h = await new DeviceHarness({ sessionsFollowDeviceClock: true }).boot();
    const set = await h.post('/set_system_time.fcgi', {
      day: 1, month: 1, year: 2031, hour: 12, minute: 0, second: 0,
    });
    expect(set.status).toBe(200);
    expect((await h.post('/get_configuration.fcgi', { general: ['online'] })).status).toBe(401);
  });

  it('keeps it for a small move of the clock', async () => {
    h = await new DeviceHarness({ sessionsFollowDeviceClock: true }).boot();
    const now = new Date(h.clock + 60_000);
    await h.post('/set_system_time.fcgi', {
      day: now.getUTCDate(), month: now.getUTCMonth() + 1, year: now.getUTCFullYear(),
      hour: now.getUTCHours(), minute: now.getUTCMinutes(), second: now.getUTCSeconds(),
    });
    expect((await h.post('/get_configuration.fcgi', { general: ['online'] })).status).toBe(200);
  });
});

describe('remote_enroll auto capture (#168)', () => {
  it('completes a face enrollment by itself after the countdown', async () => {
    h = await new DeviceHarness().boot();
    const request = h.post('/remote_enroll.fcgi', {
      type: 'face', save: false, sync: true, auto: true, countdown: 5,
    });
    for (let i = 0; i < 50 && h.app.timers.pending().length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(h.app.timers.pending()).toContain(5000);
    await h.app.timers.fireDelay(5000);
    const res = await request;
    expect(res.body).toMatchObject({ success: true });
    expect(typeof res.body.user_image).toBe('string');
  });

  it('does not capture by itself without auto, and cancelling stops the countdown', async () => {
    h = await new DeviceHarness().boot();
    const request = h.post('/remote_enroll.fcgi', { type: 'face', save: false, sync: true, countdown: 5 });
    for (let i = 0; i < 50 && h.app.timers.pending().length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(h.app.timers.pending()).not.toContain(5000);
    await h.post('/cancel_remote_enroll.fcgi');
    expect((await request).body).toMatchObject({ success: false, error: 'CANCELLED' });

    const auto = h.post('/remote_enroll.fcgi', { type: 'face', save: false, sync: true, auto: true });
    for (let i = 0; i < 50 && h.app.timers.pending().length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await h.post('/cancel_remote_enroll.fcgi');
    expect(h.app.timers.pending()).toEqual([]);
    expect((await auto).body).toMatchObject({ error: 'CANCELLED' });
  });
});

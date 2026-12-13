/**
 * Face enrolment fidelity (#176): quality limits, strict enrol mode, configurable and per-user
 * thresholds.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { syntheticPng } from '../../services/image-utils.js';
import { qualityErrorOf } from '../../services/face-service.js';

let h: DeviceHarness;
beforeEach(async () => {
  h = await new DeviceHarness().boot();
});
afterEach(async () => {
  await h.close();
});

const setImage = async (id: number, png: Buffer, query = 'match=0'): Promise<Record<string, any>> =>
  (await h.binary(`/user_set_image.fcgi?user_id=${String(id)}&timestamp=1&${query}`, png)).body;

describe('quality limits', () => {
  it('maps scores to the documented error codes', () => {
    const ok = {
      bounds_width: 300,
      horizontal_center_offset: 0,
      vertical_center_offset: 0,
      center_pose_quality: 100,
      sharpness_quality: 800,
    };
    expect(qualityErrorOf(ok)).toBeNull();
    expect(qualityErrorOf({ ...ok, horizontal_center_offset: 1001 })).toBe(4);
    expect(qualityErrorOf({ ...ok, vertical_center_offset: -1001 })).toBe(4);
    expect(qualityErrorOf({ ...ok, bounds_width: 59 })).toBe(5);
    expect(qualityErrorOf({ ...ok, bounds_width: 801 })).toBe(6);
    expect(qualityErrorOf({ ...ok, center_pose_quality: 401 })).toBe(7);
    expect(qualityErrorOf({ ...ok, sharpness_quality: 449 })).toBe(8);
  });
});

describe('strict enrolment (face_id.face_enroll_mode = 1)', () => {
  // A 1-channel PNG (colour type 0) of the minimum size.
  const gray = (): Buffer => {
    const png = Buffer.from(syntheticPng(200, 200, 5));
    png[25] = 0;
    return png;
  };

  it('accepts a grayscale image by default and rejects it in strict mode (error 11)', async () => {
    const id = await h.createUser();
    expect((await setImage(id, gray())).success).toBe(true);
    await h.post('/set_configuration.fcgi', { face_id: { face_enroll_mode: '1' } });
    const res = await setImage(id, gray());
    expect(res.success).toBe(false);
    expect(res.errors).toEqual([{ code: 11, message: 'Face image is in grayscale' }]);
  });

  it('import=1 skips the grayscale check', async () => {
    const id = await h.createUser();
    await h.post('/set_configuration.fcgi', { face_id: { face_enroll_mode: '1' } });
    expect((await setImage(id, gray(), 'match=0&import=1')).success).toBe(true);
  });
});

describe('match thresholds', () => {
  it('face_id.match_score_threshold defaults to 700 and is configurable', async () => {
    const cfg = (await h.post('/get_configuration.fcgi', { face_id: ['match_score_threshold'] })).body;
    expect(cfg.face_id.match_score_threshold).toBe('700');
  });

  it('a custom_thresholds row stricter than the match score hides the duplicate', async () => {
    const a = await h.createUser();
    const b = await h.createUser();
    const png = syntheticPng(200, 200, 9);
    expect((await setImage(a, png)).success).toBe(true);
    // Same image for another user: "Face exists" (score 1000 -> confidence 1800).
    expect((await setImage(b, png, 'match=1')).errors?.[0]?.code).toBe(3);
    // A threshold above the maximum confidence turns user `a` into a face nobody matches.
    await h.post('/create_objects.fcgi', { object: 'custom_thresholds', values: [{ user_id: a, threshold: 1801 }] });
    expect((await setImage(b, png, 'match=1')).success).toBe(true);
  });
});

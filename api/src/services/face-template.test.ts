import { describe, it, expect } from 'vitest';
import {
  bestFingerTemplate,
  decodeFaceTemplate,
  deriveFaceTemplate,
  deriveFingerTemplate,
  deriveScores,
  FACE_TEMPLATE_BYTES,
  mergeFingerTemplates,
  matchScore,
  matchSimilarity,
} from './face-template.js';

const img = (n: number): Buffer => Buffer.from(`image-${String(n)}`);

describe('face templates (mock)', () => {
  it('are 1024 bytes and a pure function of the image', () => {
    const t = deriveFaceTemplate(img(1));
    expect(t).toHaveLength(FACE_TEMPLATE_BYTES);
    expect(deriveFaceTemplate(img(1)).equals(t)).toBe(true);
    expect(deriveFaceTemplate(img(2)).equals(t)).toBe(false);
  });

  it('match: identical -> 1000, unrelated -> far below the 700 threshold', () => {
    const t = deriveFaceTemplate(img(1));
    expect(matchScore(t, t)).toBe(1000);
    for (let n = 2; n < 20; n += 1) {
      expect(matchScore(t, deriveFaceTemplate(img(n)))).toBeLessThan(200);
    }
  });

  it('match degrades with the share of differing bits', () => {
    const t = deriveFaceTemplate(img(1));
    const near = Buffer.from(t);
    for (let i = 0; i < 100; i += 1) {
      near[i] = (near[i] as number) ^ 0xff; // 800 of 8192 bits flipped
    }
    expect(matchScore(t, near)).toBeGreaterThan(700);
    expect(matchScore(t, near)).toBeLessThan(1000);
    expect(matchSimilarity(850)).toBe(4250);
  });

  it('decodes only Base64 of exactly 1024 bytes', () => {
    const t = deriveFaceTemplate(img(1));
    expect(decodeFaceTemplate(t.toString('base64'))?.equals(t)).toBe(true);
    expect(decodeFaceTemplate('AAAA')).toBeNull();
    expect(decodeFaceTemplate('***')).toBeNull();
    expect(decodeFaceTemplate(42)).toBeNull();
  });

  it('scores always satisfy the documented limits', () => {
    for (let n = 0; n < 50; n += 1) {
      const s = deriveScores(img(n), 160 + n * 30, 160 + n * 20);
      expect(s.bounds_width).toBeGreaterThanOrEqual(60);
      expect(s.bounds_width).toBeLessThanOrEqual(800);
      expect(Math.abs(s.horizontal_center_offset)).toBeLessThanOrEqual(1000);
      expect(Math.abs(s.vertical_center_offset)).toBeLessThanOrEqual(1000);
      expect(s.center_pose_quality).toBeLessThanOrEqual(400);
      expect(s.sharpness_quality).toBeGreaterThanOrEqual(450);
    }
  });
});

describe('fingerprint templates (mock)', () => {
  it('extract is deterministic: 512 bytes, quality 60..99', () => {
    const a = deriveFingerTemplate(Buffer.alloc(64, 1));
    expect(a.template).toHaveLength(512);
    expect(a.quality).toBeGreaterThanOrEqual(60);
    expect(a.quality).toBeLessThan(100);
    expect(deriveFingerTemplate(Buffer.alloc(64, 1)).template.equals(a.template)).toBe(true);
  });

  it('best picks the first capture most like the others; merge is order dependent', () => {
    const a = deriveFingerTemplate(Buffer.alloc(8, 1)).template;
    const b = deriveFingerTemplate(Buffer.alloc(8, 2)).template;
    expect(bestFingerTemplate([a, a, b]).equals(a)).toBe(true);
    expect(mergeFingerTemplates([a, b]).equals(mergeFingerTemplates([b, a]))).toBe(false);
    expect(mergeFingerTemplates([a, b])).toHaveLength(512);
  });
});

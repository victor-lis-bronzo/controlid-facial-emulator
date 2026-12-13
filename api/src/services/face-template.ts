/**
 * Mocked face / fingerprint templates (documented divergence: no biometric
 * engine). A template is an opaque blob derived deterministically from the
 * bytes of the image it comes from, so:
 *
 *   - the same photo always yields the same template (enroll -> match round
 *     trips work and are reproducible);
 *   - two different photos yield unrelated templates (they never "match");
 *   - matching is a similarity on the derivation: the share of equal bits maps
 *     to the documented 0..1000 `match_score`.
 *
 * Pure functions only; no I/O.
 */
import { createHash } from 'node:crypto';

/** A face template is exactly 1024 bytes (docs: `face_template_enroll`). */
export const FACE_TEMPLATE_BYTES = 1024;

/** `match_score_threshold` default (docs). */
export const MATCH_SCORE_THRESHOLD = 700;

/** Expand `seed` to `length` bytes with a hash chain. */
function expand(seed: Buffer, length: number): Buffer {
  const out = Buffer.alloc(length);
  let offset = 0;
  for (let counter = 0; offset < length; counter += 1) {
    const block = createHash('sha256').update(seed).update(String(counter)).digest();
    block.copy(out, offset, 0, Math.min(block.length, length - offset));
    offset += block.length;
  }
  return out;
}

/** The 1024-byte face template of an image. */
export function deriveFaceTemplate(image: Buffer): Buffer {
  return expand(createHash('sha256').update(image).digest(), FACE_TEMPLATE_BYTES);
}

/** Decode a Base64 face template; `null` unless it is valid Base64 of exactly 1024 bytes. */
export function decodeFaceTemplate(value: unknown): Buffer | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    return null;
  }
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === FACE_TEMPLATE_BYTES ? bytes : null;
}

function popcount(byte: number): number {
  let n = byte;
  let count = 0;
  while (n > 0) {
    count += n & 1;
    n >>= 1;
  }
  return count;
}

/**
 * `match_score` (0..1000) between two templates: identical -> 1000, unrelated
 * (about half the bits differ) -> about 0.
 */
export function matchScore(a: Buffer, b: Buffer): number {
  const length = Math.min(a.length, b.length);
  if (length === 0) {
    return 0;
  }
  let differing = 0;
  for (let i = 0; i < length; i += 1) {
    differing += popcount((a[i] as number) ^ (b[i] as number));
  }
  const fraction = differing / (length * 8);
  return Math.max(0, Math.round(1000 * (1 - 2 * fraction)));
}

/**
 * `match_similarity`, "multiplied by 1000" in the response (docs). Mocked as
 * 5 x match_score, which puts the documented thresholds (700 and 3500) on the
 * same boundary.
 */
export function matchSimilarity(score: number): number {
  return score * 5;
}

/** Face-image quality scores (the docs' `scores`), derived from the image. */
export interface FaceScores {
  bounds_width: number;
  horizontal_center_offset: number;
  vertical_center_offset: number;
  center_pose_quality: number;
  sharpness_quality: number;
}

/**
 * Deterministic "good" scores for an image: every documented limit is met
 * (face width 60..800, offsets within 1000, pose <= 400, sharpness >= 450).
 */
export function deriveScores(image: Buffer, width: number, height: number): FaceScores {
  const h = createHash('sha256').update(image).digest();
  const side = Math.min(width, height);
  return {
    bounds_width: Math.max(60, Math.min(800, Math.round(side * 0.4))),
    horizontal_center_offset: (h[0] as number) - 128,
    vertical_center_offset: (h[1] as number) - 128,
    center_pose_quality: 100 + ((h[2] as number) % 200),
    sharpness_quality: 600 + (((h[3] as number) * 4) % 400),
  };
}

/** Fingerprint templates are 512 bytes (the docs' examples), derived from the raw capture. */
export const FINGER_TEMPLATE_BYTES = 512;

/** `template_extract`: the template of a raw grayscale capture, and a quality score (60..99). */
export function deriveFingerTemplate(raw: Buffer): { quality: number; template: Buffer } {
  const seed = createHash('sha256').update('finger').update(raw).digest();
  return { quality: 60 + ((seed[0] as number) % 40), template: expand(seed, FINGER_TEMPLATE_BYTES) };
}

/** `template_merge`: one template out of several captures (order matters, like a real merge). */
export function mergeFingerTemplates(templates: Buffer[]): Buffer {
  const seed = createHash('sha256');
  for (const t of templates) {
    seed.update(t);
  }
  return expand(seed.digest(), Math.max(...templates.map((t) => t.length)));
}

/** `template_match`: the capture most similar to all the others (the first on a tie). */
export function bestFingerTemplate(templates: Buffer[]): Buffer {
  let best = 0;
  let bestScore = -1;
  templates.forEach((candidate, index) => {
    const total = templates.reduce(
      (sum, other, otherIndex) => (otherIndex === index ? sum : sum + matchScore(candidate, other)),
      0,
    );
    if (total > bestScore) {
      best = index;
      bestScore = total;
    }
  });
  return templates[best] as Buffer;
}

/**
 * FaceService — the mocked face-recognition features (ADR 0002): photo
 * registration with the documented validation, the batch / list / test image
 * endpoints and the face / fingerprint template operations.
 *
 * There is no face detector: a valid image (JPG / PNG, < 2 MB, 160x160 up to
 * 1920x1080 px) always "contains one well-framed face", with scores derived
 * deterministically from its bytes, and its template is a hash-based blob
 * (see `face-template.ts`). Integrators can still exercise every documented
 * error through {@link forceError} (control-panel `/api/face/force-error`),
 * which makes the next analyses fail with that error code.
 *
 * Error shapes follow the docs: `{ code, message }` entries, `info` with the
 * matched user on code 3 ("Face exists").
 */
import type { UserRepository } from '../repositories/user-repository.js';
import type { ObjectStore } from '../repositories/object-store.js';
import type { FaceTemplateRepository } from '../repositories/face-template-repository.js';
import { ValidationError } from '../repositories/errors.js';
import type { DeviceModel } from '../shared/index.js';
import type { ConfigService } from './config-service.js';
import {
  bestFingerTemplate,
  decodeFaceTemplate,
  deriveFaceTemplate,
  deriveFingerTemplate,
  mergeFingerTemplates,
  deriveScores,
  MATCH_SCORE_THRESHOLD,
  matchScore,
  matchSimilarity,
  type FaceScores,
} from './face-template.js';
import { readImageInfo } from './image-utils.js';

/** Photos must be smaller than 2 MB (docs: `user_set_image`). */
export const MAX_FACE_IMAGE_BYTES = 2 * 1024 * 1024;
export const MIN_FACE_IMAGE_SIDE = 160;
/** 1920 x 1080 pixels (docs: "Dimensões da imagem"). */
export const MAX_FACE_IMAGE_PIXELS = 1920 * 1080;
/** Most photos `user_get_image_list` returns per request. */
export const MAX_IMAGES_PER_LIST = 100;

export interface FaceError {
  code: number;
  message: string;
}

export interface MatchInfo {
  match_user_id: number;
  match_score: number;
  match_similarity?: number;
}

/** Result of validating one image (before anything is stored). */
export interface FaceAnalysis {
  success: boolean;
  scores?: FaceScores;
  errors?: FaceError[];
  info?: MatchInfo;
  face_template?: string;
}

/** Documented error codes the analysis can produce, with their message. */
export const FACE_ERRORS: Readonly<Record<number, string>> = {
  2: 'Face not detected',
  3: 'Face exists',
  4: 'Face not centered',
  5: 'Face too distant',
  6: 'Face too close',
  7: 'Face pose not centered',
  8: 'Low sharpness',
  9: 'Face too close to image borders',
  11: 'Face image is in grayscale',
  12: 'Multiple faces in image',
};

/** Quality errors that `bypass_quality_score` skips (codes 4-9). */
const QUALITY_CODES = new Set([4, 5, 6, 7, 8, 9]);

/** Scores that make a forced quality error self-consistent (values from the docs' examples). */
const FORCED_SCORES: Readonly<Record<number, Partial<FaceScores>>> = {
  4: { horizontal_center_offset: 1200, vertical_center_offset: -75 },
  5: { bounds_width: 40 },
  6: { bounds_width: 900 },
  7: { center_pose_quality: 698 },
  8: { sharpness_quality: 105 },
};

function fail(code: number, message: string = FACE_ERRORS[code] ?? 'Unknown error'): FaceError {
  return { code, message };
}

export interface FaceServiceDeps {
  users: Pick<UserRepository, 'existingIds' | 'setImageTimestamp' | 'getImageWithMime'>;
  /** Stores the photo (and keeps the user's template in step). */
  userAdmin: {
    setPhoto(id: number, bytes: Buffer, mime: 'image/jpeg' | 'image/png', timestamp?: number): Promise<void>;
  };
  store: Pick<ObjectStore, 'load' | 'modify'>;
  templates: FaceTemplateRepository;
  config: Pick<ConfigService, 'get'>;
  deviceModel: DeviceModel;
  /** Device clock, epoch ms. */
  now: () => number;
}

export interface SetImageOptions {
  timestamp: number;
  match: boolean;
  bypassQualityScore: boolean;
}

export class FaceService {
  private forcedError: number | null = null;
  private identifying = false;
  private fingerprintSync = false;

  constructor(private readonly deps: FaceServiceDeps) {}

  // --- control panel ------------------------------------------------------------

  /** Make the next analyses fail with documented error `code` (`null` = back to normal). */
  forceError(code: number | null): void {
    if (code !== null && FACE_ERRORS[code] === undefined) {
      throw new ValidationError(
        `Field 'code' must be one of ${Object.keys(FACE_ERRORS).join(', ')} or null.`,
        'code',
      );
    }
    this.forcedError = code;
  }

  currentForcedError(): number | null {
    return this.forcedError;
  }

  /** Control panel: a face identification is (not) in progress. */
  setIdentifying(active: boolean): void {
    this.identifying = active;
  }

  /** `is_identifying.fcgi`. */
  isIdentifying(): boolean {
    return this.identifying;
  }

  // --- analysis ---------------------------------------------------------------

  private async returnsTemplate(): Promise<boolean> {
    const value = (await this.deps.config.get('enroller', ['return_face_template'])).return_face_template;
    return value === 1 || value === '1';
  }

  /** The match info of a template against the stored ones (other than `exceptUser`), or `null`. */
  private findMatch(template: Buffer, options: { exceptUser?: number; onlyUser?: number } = {}): MatchInfo | null {
    let best: { userId: number; score: number } | null = null;
    for (const stored of this.deps.templates.all()) {
      if (stored.userId === options.exceptUser) {
        continue;
      }
      if (options.onlyUser !== undefined && stored.userId !== options.onlyUser) {
        continue;
      }
      const score = matchScore(template, stored.template);
      if (score >= MATCH_SCORE_THRESHOLD && (best === null || score > best.score)) {
        best = { userId: stored.userId, score };
      }
    }
    if (best === null) {
      return null;
    }
    return {
      match_user_id: best.userId,
      match_score: best.score,
      ...(this.deps.deviceModel === 'idface-max' ? { match_similarity: matchSimilarity(best.score) } : {}),
    };
  }

  /**
   * Validate an image the way a registration would, without storing anything:
   * format, size, dimensions, the (forced) quality errors and, when `match`, a
   * duplicate-face check against the other users.
   */
  async analyze(
    bytes: Buffer,
    options: { match?: boolean; bypassQualityScore?: boolean; exceptUser?: number } = {},
  ): Promise<FaceAnalysis & { template?: Buffer; mime?: 'image/jpeg' | 'image/png' }> {
    if (bytes.length >= MAX_FACE_IMAGE_BYTES) {
      return { success: false, errors: [fail(1, 'Image file must be smaller than 2 MB.')] };
    }
    const info = readImageInfo(bytes);
    if (info === null) {
      return {
        success: false,
        errors: [fail(1, 'Image file not recognized. Image should be either JPG or PNG.')],
      };
    }
    if (
      info.width < MIN_FACE_IMAGE_SIDE ||
      info.height < MIN_FACE_IMAGE_SIDE ||
      info.width * info.height > MAX_FACE_IMAGE_PIXELS
    ) {
      return {
        success: false,
        errors: [
          fail(
            1,
            `Invalid image dimensions ${String(info.width)}x${String(info.height)}: ` +
              'at least 160x160 pixels and at most 1920x1080 pixels expected.',
          ),
        ],
      };
    }

    const scores = deriveScores(bytes, info.width, info.height);
    const forced = this.forcedError;
    if (forced !== null && !(options.bypassQualityScore === true && QUALITY_CODES.has(forced))) {
      if (forced === 2) {
        return { success: false, errors: [fail(2)] };
      }
      return { success: false, scores: { ...scores, ...FORCED_SCORES[forced] }, errors: [fail(forced)] };
    }

    const template = deriveFaceTemplate(bytes);
    if (options.match === true) {
      const found = this.findMatch(template, { exceptUser: options.exceptUser });
      if (found !== null) {
        return { success: false, scores, errors: [fail(3)], info: found };
      }
    }
    return { success: true, scores, template, mime: info.mime };
  }

  /** Public response of an analysis: internal fields stripped, template added when asked for. */
  private async present(
    analysis: FaceAnalysis & { template?: Buffer },
    withTemplate: boolean,
  ): Promise<FaceAnalysis> {
    const { template, ...rest } = analysis as FaceAnalysis & { template?: Buffer; mime?: string };
    delete (rest as { mime?: string }).mime;
    const out: FaceAnalysis = {
      ...(rest.scores === undefined ? {} : { scores: rest.scores }),
      success: rest.success,
      ...(rest.errors === undefined ? {} : { errors: rest.errors }),
      ...(rest.info === undefined ? {} : { info: rest.info }),
    };
    if (rest.success && withTemplate && template !== undefined) {
      out.face_template = template.toString('base64');
    }
    return out;
  }

  // --- photos -------------------------------------------------------------------

  private async userError(userId: number): Promise<FaceError | null> {
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return fail(1, 'Invalid user_id');
    }
    return (await this.deps.users.existingIds([userId])).has(userId) ? null : fail(1, 'User does not exist');
  }

  /** `user_set_image.fcgi` (and one entry of `user_set_image_list.fcgi`). */
  async setImage(
    userId: number,
    bytes: Buffer,
    options: SetImageOptions,
  ): Promise<{ user_id: number } & FaceAnalysis> {
    const problem = await this.userError(userId);
    if (problem !== null) {
      return { user_id: userId, success: false, errors: [problem] };
    }
    const analysis = await this.analyze(bytes, {
      match: options.match,
      bypassQualityScore: options.bypassQualityScore,
      exceptUser: userId,
    });
    if (analysis.success && analysis.mime !== undefined) {
      await this.deps.userAdmin.setPhoto(userId, bytes, analysis.mime, options.timestamp);
    }
    return { user_id: userId, ...(await this.present(analysis, await this.returnsTemplate())) };
  }

  /** `user_set_image_list.fcgi`: one result per entry, in order. */
  async setImageList(
    entries: unknown[],
    options: { match: boolean; bypassQualityScore: boolean },
  ): Promise<({ user_id: number } & FaceAnalysis)[]> {
    const results: ({ user_id: number } & FaceAnalysis)[] = [];
    for (const raw of entries) {
      const entry = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const userId = typeof entry.user_id === 'number' ? entry.user_id : Number.NaN;
      const invalid = (field: string, expected: string): void => {
        const got = entry[field] === undefined ? 'nothing' : typeof entry[field];
        results.push({
          user_id: userId,
          success: false,
          errors: [fail(1, `Failed: Invalid member '${field}' (${expected} expected, got ${got})`)],
        });
      };
      if (typeof entry.user_id !== 'number' || !Number.isInteger(entry.user_id)) {
        invalid('user_id', 'int');
      } else if (typeof entry.timestamp !== 'number' || !Number.isInteger(entry.timestamp)) {
        invalid('timestamp', 'int');
      } else if (typeof entry.image !== 'string') {
        invalid('image', 'string');
      } else {
        results.push(
          await this.setImage(userId, Buffer.from(entry.image, 'base64'), {
            timestamp: entry.timestamp,
            match: options.match,
            bypassQualityScore: options.bypassQualityScore,
          }),
        );
      }
    }
    return results;
  }

  /** `user_test_image.fcgi`: what a registration would answer; nothing is stored. */
  async testImage(bytes: Buffer, match: boolean): Promise<FaceAnalysis> {
    return this.present(await this.analyze(bytes, { match }), false);
  }

  /** `user_list_images.fcgi`: the users that have an image (their `image_timestamp` is set). */
  async listImages(
    getTimestamp: boolean,
  ): Promise<{ user_ids: number[] } | { image_info: { user_id: number; timestamp: number }[] }> {
    const rows = await this.deps.store.load(
      'users',
      { image_timestamp: { '>': 0 } },
      { fields: ['id', 'image_timestamp'], order: ['id'] },
    );
    const info = rows.map((row) => ({ user_id: Number(row.id), timestamp: Number(row.image_timestamp) }));
    return getTimestamp ? { image_info: info } : { user_ids: info.map((i) => i.user_id) };
  }

  /** `user_get_image_list.fcgi`: at most {@link MAX_IMAGES_PER_LIST} photos, errors per user. */
  async getImageList(userIds: unknown[]): Promise<Record<string, unknown>[]> {
    if (userIds.length > MAX_IMAGES_PER_LIST) {
      throw new ValidationError(
        `At most ${String(MAX_IMAGES_PER_LIST)} user photos can be requested at once.`,
        'user_ids',
      );
    }
    const out: Record<string, unknown>[] = [];
    for (const raw of userIds) {
      const id = typeof raw === 'number' ? raw : Number(raw);
      const problem = await this.userError(id);
      if (problem !== null) {
        out.push({ id: raw, error: problem });
        continue;
      }
      const image = await this.deps.users.getImageWithMime(id);
      const rows = await this.deps.store.load('users', { id }, { fields: ['image_timestamp'] });
      if (image === null) {
        out.push({ id, error: fail(1, 'User has no image') });
      } else {
        out.push({
          id,
          timestamp: Number(rows[0]?.image_timestamp ?? 0),
          image: image.bytes.toString('base64'),
        });
      }
    }
    return out;
  }

  // --- face templates -------------------------------------------------------------

  /** `face_template_extract.fcgi`. */
  async extract(bytes: Buffer): Promise<FaceAnalysis> {
    const analysis = await this.analyze(bytes);
    if (!analysis.success && analysis.errors?.[0]?.code === 1 && readImageInfo(bytes) === null) {
      return { success: false, errors: [fail(1, 'Invalid data (image file expected)')] };
    }
    return this.present(analysis, true);
  }

  /** `face_template_extract_list.fcgi`. */
  async extractList(images: unknown[]): Promise<Record<string, unknown>[]> {
    const results: Record<string, unknown>[] = [];
    for (const raw of images) {
      const entry = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      if (typeof entry.image !== 'string') {
        results.push({ id: entry.id, success: false, errors: [fail(1, 'Invalid data (image expected)')] });
        continue;
      }
      const result = await this.extract(Buffer.from(entry.image, 'base64'));
      results.push({
        id: entry.id,
        success: result.success,
        ...(result.success ? { face_template: result.face_template } : { errors: result.errors }),
      });
    }
    return results;
  }

  /** `face_template_enroll.fcgi`: one result per template. */
  async enrollTemplates(
    entries: unknown[],
    match: boolean,
  ): Promise<{ user_id: unknown; success: boolean; errors?: FaceError[]; info?: MatchInfo }[]> {
    const results: { user_id: unknown; success: boolean; errors?: FaceError[]; info?: MatchInfo }[] = [];
    for (const raw of entries) {
      const entry = (raw !== null && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const userId = typeof entry.user_id === 'number' ? entry.user_id : Number.NaN;
      const reject = (error: FaceError, info?: MatchInfo): void => {
        results.push({ user_id: entry.user_id, success: false, errors: [error], ...(info ? { info } : {}) });
      };
      const problem = await this.userError(userId);
      const template = decodeFaceTemplate(entry.face_template);
      if (problem !== null) {
        reject(problem);
      } else if (template === null) {
        reject(fail(1, 'Invalid face template (Base64 of exactly 1024 bytes expected)'));
      } else if (
        entry.timestamp !== undefined &&
        (typeof entry.timestamp !== 'number' || !Number.isInteger(entry.timestamp))
      ) {
        reject(fail(1, "Failed: Invalid member 'timestamp' (int expected)"));
      } else {
        const found = match ? this.findMatch(template, { exceptUser: userId }) : null;
        if (found !== null) {
          reject(fail(3), found);
        } else {
          this.deps.templates.upsert(userId, template);
          await this.deps.users.setImageTimestamp(
            userId,
            typeof entry.timestamp === 'number' ? entry.timestamp : Math.floor(this.deps.now() / 1000),
          );
          results.push({ user_id: userId, success: true });
        }
      }
    }
    return results;
  }

  /** `face_template_destroy.fcgi`: exactly one of `all`, `user_ids`, `user_id`. */
  async destroyTemplates(input: Record<string, unknown>): Promise<void> {
    const given = ['all', 'user_ids', 'user_id'].filter((key) => input[key] !== undefined);
    if (given.length !== 1) {
      throw new ValidationError("Exactly one of 'all', 'user_ids' or 'user_id' must be given.", 'all');
    }
    if (input.all !== undefined) {
      if (typeof input.all !== 'boolean') {
        throw new ValidationError("Field 'all' must be a boolean.", 'all');
      }
      if (input.all) {
        this.deps.templates.deleteAll();
        await this.deps.store.modify('users', { image_timestamp: 0 }, { id: { '>': 0 } });
      }
      return;
    }
    let ids: number[];
    if (input.user_ids !== undefined) {
      if (!Array.isArray(input.user_ids) || !input.user_ids.every((v) => Number.isSafeInteger(v))) {
        throw new ValidationError("Field 'user_ids' must be an array of integers.", 'user_ids');
      }
      ids = input.user_ids as number[];
    } else {
      const id = input.user_id;
      if (typeof id !== 'number' || !Number.isSafeInteger(id)) {
        throw new ValidationError("Field 'user_id' must be an integer.", 'user_id');
      }
      if (!(await this.deps.users.existingIds([id])).has(id)) {
        throw new ValidationError(`User ${String(id)} not found.`, 'user_id');
      }
      ids = [id];
    }
    this.deps.templates.delete(ids);
    if (ids.length > 0) {
      await this.deps.store.modify('users', { image_timestamp: 0 }, { id: { IN: ids } });
    }
  }

  /** `face_template_count_distinct.fcgi`. */
  countDistinct(): number {
    return this.deps.templates.countDistinct();
  }

  /** `face_template_match.fcgi`. */
  match(input: Record<string, unknown>): { match: boolean; info?: MatchInfo } {
    const template = decodeFaceTemplate(input.face_template);
    if (template === null) {
      throw new ValidationError(
        "Field 'face_template' must be a Base64 face template of exactly 1024 bytes.",
        'face_template',
      );
    }
    const userId = input.user_id;
    if (userId !== undefined && (typeof userId !== 'number' || !Number.isSafeInteger(userId))) {
      throw new ValidationError("Field 'user_id' must be an integer.", 'user_id');
    }
    const found = this.findMatch(template, {
      ...(typeof userId === 'number' && userId !== 0 ? { onlyUser: userId } : {}),
    });
    return found === null ? { match: false } : { match: true, info: found };
  }

  // --- fingerprint templates (mocked; the devices have no reader) -----------------

  /** `template_extract.fcgi`: `width` x `height` raw grayscale bytes. */
  extractFingerprint(raw: Buffer, width: number, height: number): { quality: number; template: string } {
    for (const [name, value] of [
      ['width', width],
      ['height', height],
    ] as const) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new ValidationError(`Parameter '${name}' must be a positive integer.`, name);
      }
    }
    if (raw.length !== width * height) {
      throw new ValidationError(
        `The body must hold exactly width x height = ${String(width * height)} bytes, got ${String(raw.length)}.`,
        'width',
      );
    }
    const { quality, template } = deriveFingerTemplate(raw);
    return { quality, template: template.toString('base64') };
  }

  /** Split the concatenated templates of `template_match` / `template_merge` by `sizeN`. */
  splitTemplates(body: Buffer, query: Record<string, unknown>): Buffer[] {
    const raw = query.temp_num === undefined ? 3 : Number(query.temp_num);
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > 100) {
      throw new ValidationError("Parameter 'temp_num' must be an integer between 1 and 100.", 'temp_num');
    }
    const parts: Buffer[] = [];
    let offset = 0;
    for (let i = 0; i < raw; i += 1) {
      const size = Number(query[`size${String(i)}`]);
      if (!Number.isSafeInteger(size) || size <= 0) {
        throw new ValidationError(`Parameter 'size${String(i)}' must be a positive integer.`, `size${String(i)}`);
      }
      parts.push(body.subarray(offset, offset + size));
      offset += size;
    }
    if (offset !== body.length) {
      throw new ValidationError(
        `The body must hold exactly the sum of the sizes (${String(offset)} bytes), got ${String(body.length)}.`,
        'size0',
      );
    }
    return parts;
  }

  /** `template_match.fcgi`: the best capture. */
  selectFingerprint(templates: Buffer[]): string {
    return bestFingerTemplate(templates).toString('base64');
  }

  /** `template_merge.fcgi`. */
  mergeFingerprints(templates: Buffer[]): string {
    return mergeFingerTemplates(templates).toString('base64');
  }

  /** `is_valid_biometry.fcgi`: Base64 that decodes to a plausible template (16 bytes or more). */
  isValidBiometry(biometry: unknown): boolean {
    if (typeof biometry !== 'string') {
      throw new ValidationError("Field 'biometry' must be a string.", 'biometry');
    }
    return /^[A-Za-z0-9+/]+={0,2}$/.test(biometry) && Buffer.from(biometry, 'base64').length >= 16;
  }

  /** `template_sync_init` / `template_sync_end`: the fingerprint engine is off during a batch update. */
  setFingerprintSync(active: boolean): void {
    this.fingerprintSync = active;
  }

  isFingerprintSyncing(): boolean {
    return this.fingerprintSync;
  }
}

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
import type { FirmwareLine } from '../shared/firmware-line.js';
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
import { isGrayscale, readImageInfo } from './image-utils.js';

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

/** Threshold and per-user stricter thresholds of the 1:N match. */
interface MatchSettings {
  threshold: number;
  perUser: Map<number, number>;
}

/**
 * The documented quality limits (docs: "Códigos de erro"): offsets within 1000, width 60..800,
 * pose quality at most 400, sharpness at least 450. Returns the error code or `null`.
 */
export function qualityErrorOf(scores: FaceScores): number | null {
  if (Math.abs(scores.horizontal_center_offset) > 1000 || Math.abs(scores.vertical_center_offset) > 1000) {
    return 4;
  }
  if (scores.bounds_width < 60) {
    return 5;
  }
  if (scores.bounds_width > 800) {
    return 6;
  }
  if (scores.center_pose_quality > 400) {
    return 7;
  }
  if (scores.sharpness_quality < 450) {
    return 8;
  }
  return null;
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

/** Checks `import=1` skips (docs: grayscale and multiple faces). */
const IMPORT_SKIPPED_CODES = new Set([11, 12]);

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
  users: Pick<UserRepository, 'existingIds' | 'setImageState' | 'listWithImage' | 'getImageWithMime'>;
  /** Stores the photo (and keeps the user's template in step). */
  userAdmin: {
    setPhoto(
      id: number,
      bytes: Buffer,
      mime: 'image/jpeg' | 'image/png',
      timestamp?: number,
      keepImage?: boolean,
    ): Promise<void>;
  };
  store: Pick<ObjectStore, 'load' | 'modify'>;
  templates: FaceTemplateRepository;
  config: Pick<ConfigService, 'get'>;
  deviceModel: DeviceModel;
  /** Firmware line: V6 reports no `match_similarity`. */
  firmwareLine: FirmwareLine;
  /** Face capacity tier: the limit of enrolled faces and whether photos are kept. */
  capacity?: { maxFaces(): number; keepsPhoto(): boolean };
  /** Device clock, epoch ms. */
  now: () => number;
}

export interface SetImageOptions {
  timestamp: number;
  match: boolean;
  bypassQualityScore: boolean;
  /** `import=1`: skip the grayscale and multiple-faces checks (docs: `user_set_image`). */
  importMode?: boolean;
  /** Templates to match against, shared by a batch (loaded on demand when absent). */
  index?: TemplateIndex;
}

/** The stored templates by user, loaded once and kept in step by a batch. */
export type TemplateIndex = Map<number, Buffer>;

/** Most user ids one request may carry. */
export const MAX_USER_IDS = 1000;

/** `user_ids`: an array of positive integers, at most {@link MAX_USER_IDS}. */
export function validateUserIds(value: unknown, field = 'user_ids'): number[] {
  if (
    !Array.isArray(value) ||
    value.length > MAX_USER_IDS ||
    !value.every((v) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0)
  ) {
    throw new ValidationError(
      `Field '${field}' must be an array of at most ${String(MAX_USER_IDS)} positive integers.`,
      field,
    );
  }
  return value as number[];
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

  /**
   * The match settings: `face_id.match_score_threshold` and the per-user stricter thresholds of
   * `custom_thresholds` (docs: for look-alike faces; their scale is the access-log `confidence`,
   * 0..1800, mocked here as 1.8 x match_score).
   */
  private async matchSettings(): Promise<MatchSettings> {
    const face = await this.deps.config.get('face_id', ['match_score_threshold']);
    const configured = Number(face.match_score_threshold);
    const rows = await this.deps.store.load('custom_thresholds');
    const perUser = new Map<number, number>();
    for (const row of rows) {
      perUser.set(Number(row.user_id), Math.max(perUser.get(Number(row.user_id)) ?? 0, Number(row.threshold)));
    }
    return { threshold: Number.isFinite(configured) ? configured : MATCH_SCORE_THRESHOLD, perUser };
  }

  /** Whether a grayscale image is rejected (error 11): `face_id.face_enroll_mode` = 1 (strict). */
  private async strictEnroll(): Promise<boolean> {
    const value = (await this.deps.config.get('face_id', ['face_enroll_mode'])).face_enroll_mode;
    return value === 1 || value === '1';
  }

  private async returnsTemplate(): Promise<boolean> {
    const value = (await this.deps.config.get('enroller', ['return_face_template'])).return_face_template;
    return value === 1 || value === '1';
  }

  /** Every stored template (of an existing user), loaded once. */
  loadIndex(): TemplateIndex {
    return new Map(this.deps.templates.all().map((row) => [row.userId, row.template]));
  }

  /** 1:N recognition of the face in `image`: the best stored template above the threshold. */
  async recognize(image: Buffer): Promise<{ userId: number; score: number } | null> {
    const found = this.findMatch(deriveFaceTemplate(image), this.loadIndex(), {
      settings: await this.matchSettings(),
    });
    return found === null ? null : { userId: found.match_user_id, score: found.match_score };
  }

  /** The match info of a template against the stored ones (other than `exceptUser`), or `null`. */
  private findMatch(
    template: Buffer,
    index: TemplateIndex,
    options: {
      exceptUser?: number;
      onlyUser?: number;
      alwaysSimilarity?: boolean;
      settings?: MatchSettings;
    } = {},
  ): MatchInfo | null {
    const threshold = options.settings?.threshold ?? MATCH_SCORE_THRESHOLD;
    let best: { userId: number; score: number } | null = null;
    for (const [userId, stored] of index) {
      if (userId === options.exceptUser) {
        continue;
      }
      if (options.onlyUser !== undefined && userId !== options.onlyUser) {
        continue;
      }
      const score = matchScore(template, stored);
      const stricter = options.settings?.perUser.get(userId);
      if (stricter !== undefined && Math.round(score * 1.8) < stricter) {
        continue;
      }
      if (score >= threshold && (best === null || score > best.score)) {
        best = { userId, score };
      }
    }
    if (best === null) {
      return null;
    }
    return {
      match_user_id: best.userId,
      match_score: best.score,
      ...(options.alwaysSimilarity === true || this.deps.firmwareLine !== 'V6' ?
        { match_similarity: matchSimilarity(best.score) }
      : {}),
    };
  }

  /**
   * Validate an image the way a registration would, without storing anything:
   * format, size, dimensions, the (forced) quality errors and, when `match`, a
   * duplicate-face check against the other users.
   */
  async analyze(
    bytes: Buffer,
    options: {
      match?: boolean;
      bypassQualityScore?: boolean;
      importMode?: boolean;
      exceptUser?: number;
      index?: TemplateIndex;
    } = {},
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
    const skipped =
      (options.bypassQualityScore === true && QUALITY_CODES.has(forced ?? 0)) ||
      (options.importMode === true && IMPORT_SKIPPED_CODES.has(forced ?? 0));
    if (forced !== null && !skipped) {
      if (forced === 2) {
        return { success: false, errors: [fail(2)] };
      }
      return { success: false, scores: { ...scores, ...FORCED_SCORES[forced] }, errors: [fail(forced)] };
    }

    // Strict enrolment (`face_enroll_mode` = 1) also rejects grayscale images (not with `import=1`).
    if (options.importMode !== true && isGrayscale(bytes) && (await this.strictEnroll())) {
      return { success: false, scores, errors: [fail(11)] };
    }
    const qualityError = options.bypassQualityScore === true ? null : qualityErrorOf(scores);
    if (qualityError !== null) {
      return { success: false, scores, errors: [fail(qualityError)] };
    }

    const template = deriveFaceTemplate(bytes);
    if (options.match === true) {
      const found = this.findMatch(template, options.index ?? this.loadIndex(), {
        exceptUser: options.exceptUser,
        settings: await this.matchSettings(),
      });
      if (found !== null) {
        return { success: false, scores, errors: [fail(3)], info: found };
      }
    }
    return { success: true, scores, template, mime: info.mime };
  }

  /** Public response of an analysis: internal fields stripped, template added when asked for. */
  private present(analysis: FaceAnalysis & { template?: Buffer }, withTemplate: boolean): FaceAnalysis {
    const { template, ...rest } = analysis as FaceAnalysis & { template?: Buffer; mime?: string };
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

  /** Whether enrolling a face for `userId` would exceed the licence (replacing an existing face never does). */
  private isFull(userId: number): boolean {
    const max = this.deps.capacity?.maxFaces();
    return (
      max !== undefined &&
      this.deps.templates.get(userId) === null &&
      this.deps.templates.countDistinct() >= max
    );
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
      importMode: options.importMode,
      exceptUser: userId,
      index: options.index,
    });
    if (analysis.success && this.isFull(userId)) {
      return { user_id: userId, success: false, errors: [fail(1, 'Face limit reached for this licence')] };
    }
    if (analysis.success && analysis.mime !== undefined) {
      await this.storePhoto(userId, bytes, analysis.mime, options.timestamp);
      if (analysis.template !== undefined) {
        options.index?.set(userId, analysis.template);
      }
    }
    return { user_id: userId, ...this.present(analysis, await this.returnsTemplate()) };
  }

  /**
   * Store a validated photo. With `general.keep_user_image=0` the photo only feeds the
   * template and is not kept (docs: "Remoção de foto do usuário após o cadastro").
   */
  async storePhoto(
    userId: number,
    bytes: Buffer,
    mime: 'image/jpeg' | 'image/png',
    timestamp?: number,
  ): Promise<void> {
    const keep = (await this.deps.config.get('general', ['keep_user_image'])).keep_user_image;
    const keepImage = !(keep === 0 || keep === '0') && (this.deps.capacity?.keepsPhoto() ?? true);
    await this.deps.userAdmin.setPhoto(userId, bytes, mime, timestamp, keepImage);
  }

  /** `user_set_image_list.fcgi`: one result per entry, in order. */
  async setImageList(
    entries: unknown[],
    options: { match: boolean; bypassQualityScore: boolean; importMode?: boolean },
  ): Promise<({ user_id: number } & FaceAnalysis)[]> {
    const index = options.match ? this.loadIndex() : undefined; // once per batch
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
            importMode: options.importMode,
            index,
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

  /** `user_list_images.fcgi`: the users that have a stored photo (a 0 timestamp included). */
  async listImages(
    getTimestamp: boolean,
  ): Promise<{ user_ids: number[] } | { image_info: { user_id: number; timestamp: number }[] }> {
    const info = (await this.deps.users.listWithImage()).map((row) => ({
      user_id: row.id,
      timestamp: row.timestamp,
    }));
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
    const index = match ? this.loadIndex() : undefined; // once per batch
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
      } else if (this.isFull(userId)) {
        reject(fail(1, 'Face limit reached for this licence'));
      } else {
        const found =
          index !== undefined ?
            this.findMatch(template, index, { exceptUser: userId, settings: await this.matchSettings() })
          : null;
        if (found !== null) {
          reject(fail(3), found);
        } else {
          this.deps.templates.upsert(userId, template);
          index?.set(userId, template);
          await this.deps.users.setImageState(userId, {
            timestamp: typeof entry.timestamp === 'number' ? entry.timestamp : Math.floor(this.deps.now() / 1000),
          });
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
      ids = validateUserIds(input.user_ids);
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
    for (let i = 0; i < ids.length; i += 500) {
      // the object store caps an IN list at 999 elements
      await this.deps.store.modify('users', { image_timestamp: 0 }, { id: { IN: ids.slice(i, i + 500) } });
    }
  }

  /** `face_template_count_distinct.fcgi`. */
  countDistinct(): number {
    return this.deps.templates.countDistinct();
  }

  /** `face_template_match.fcgi`. */
  async match(input: Record<string, unknown>): Promise<{ match: boolean; info?: MatchInfo }> {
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
    // The docs' example always carries match_similarity, whatever the model.
    const found = this.findMatch(template, this.loadIndex(), {
      alwaysSimilarity: true,
      settings: await this.matchSettings(),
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

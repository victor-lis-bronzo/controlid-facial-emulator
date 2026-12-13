/**
 * Object / log / biometry `.fcgi` routes (task 12.3).
 *
 * Registers the Control-iD object-model endpoints plus the image and
 * online-identification callback, delegating to {@link ObjectStore} /
 * {@link UserRepository}. Exact request/response shapes come from the design's
 * API/Endpoint Specification (Req 1.1, 1.2, 4.1–4.5).
 *
 *   - `POST /create_objects.fcgi`  → `{ ids }`                       (Req 4.1)
 *   - `POST /load_objects.fcgi`    → `{ [object]: rows }` (empty `[]` when none;
 *                                     bad filter → 400 naming param, Req 4.2/4.4/4.5);
 *                                     supports `where` (nested/flat/array, with
 *                                     operators), `fields`, `limit`, `offset`,
 *                                     `order`, `group`
 *   - `POST /modify_objects.fcgi`  → `{ changes }`
 *   - `POST /destroy_objects.fcgi` → `{ changes }`
 *   - `POST /create_or_modify_objects.fcgi` → `{ changes }` (upsert on the id)
 *   - `POST /user_hash_password.fcgi` → `{ password, salt }`
 *   - `GET|POST /user_get_image.fcgi?user_id=` → octet-stream bytes, or `404`
 *     with `error-description` when the user has no stored image (documented
 *     choice: the emulator ships no image bytes, so this returns 404; see the
 *     UserRepository stub note).
 *   - `POST /user_set_image.fcgi` (multipart/form-data, `user_id` in query or
 *     as a form field, file part named `file`) → `{ success: true }`; `400` for
 *     a missing/invalid `user_id`, missing file part, disallowed declared MIME,
 *     or a magic-byte mismatch; `413` over the 5 MB cap; `404` for an unknown
 *     `user_id` (Issue #26).
 *   - `POST /user_destroy_image.fcgi` (`user_id` in query or body) →
 *     `{ success: true }`; `400`/`404` as above (Issue #26).
 *   - `POST /new_user_identified.fcgi` (x-www-form-urlencoded, unprotected —
 *     models the device→server callback): parses the form fields and returns the
 *     "Mensagem de Retorno" `{ result: {...} }`, echoing user_id/user_name.
 *
 * All object routes are protected by the shared `requireSession` preHandler.
 * The image route is protected; `new_user_identified` is unprotected (it models
 * the device's own callback to a server).
 */
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  preHandlerHookHandler,
} from 'fastify';
import type { Container } from '../../composition/container.js';
import type { ResolvedConfig } from '../../composition/bootstrap.js';
import {
  ACCESS_EVENT,
  type AccessEvent,
  type CreateObjectsResponse,
  type DestroyObjectsResponse,
  type LoadObjectsResponse,
  type ModifyObjectsResponse,
  type NewUserIdentifiedResponse,
  type UserHashPasswordResponse,
} from '../../shared/index.js';
import type { LoadOptions } from '../../repositories/object-store.js';
import { hashPassword } from '../../services/password-hash.js';
import { validateUserIds } from '../../services/face-service.js';
import { BadRequestError, HttpError } from '../errors.js';
import { BINARY_BODY_LIMIT, binaryBody, flagOf, intOf } from './face-routes.js';
import {
  ACCEPTED_FORMATS_MESSAGE,
  ACCEPTED_MIMES,
  isFileTooLargeError,
  sniffImageMime,
} from '../photo-validation.js';

/** Parse a `user_id` value (from query or body) as a positive integer, or throw `400`. */
function parseUserId(rawUserId: unknown): number {
  if (rawUserId === undefined || rawUserId === '') {
    throw new BadRequestError("Missing required parameter: 'user_id'.");
  }
  const userId = Number(rawUserId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new BadRequestError("Parameter 'user_id' must be a positive integer.");
  }
  return userId;
}

/** Require and return a non-empty string `object` field, or throw `400`. */
function requireObject(body: Record<string, unknown>): string {
  const object = body.object;
  if (typeof object !== 'string' || object === '') {
    throw new BadRequestError("Missing or invalid required field: 'object'.");
  }
  return object;
}

/** Coerce a possibly-missing filter/values/where map to a plain object or throw `400`. */
function requireObjectMap(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || value === undefined) {
    throw new BadRequestError(`Missing required field: '${field}'.`);
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestError(`Field '${field}' must be an object.`);
  }
  return value as Record<string, unknown>;
}

/** Require a `where` that is an object (nested/flat form) or an array of constraints. */
function requireWhere(value: unknown): unknown {
  if (value === null || value === undefined) {
    throw new BadRequestError("Missing required field: 'where'.");
  }
  if (typeof value !== 'object') {
    throw new BadRequestError("Field 'where' must be an object.");
  }
  return value;
}

/** Optional non-negative integer body field (`limit`, `offset`). */
function optionalCount(body: Record<string, unknown>, field: string): number | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new BadRequestError(`Field '${field}' must be a non-negative integer.`);
  }
  return value;
}

/** Optional array body field. */
function optionalArray(body: Record<string, unknown>, field: string): unknown[] | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new BadRequestError(`Field '${field}' must be an array.`);
  }
  return value;
}

/**
 * Register the object/log/biometry routes. `requireSession` guards every route
 * except `new_user_identified` (the device callback).
 */
export async function registerObjectRoutes(
  app: FastifyInstance,
  container: Container,
  resolved: ResolvedConfig,
  requireSession: preHandlerHookHandler,
): Promise<void> {
  app.post(
    '/create_objects.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<CreateObjectsResponse> => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const object = requireObject(body);
      const values = body.values;
      if (!Array.isArray(values)) {
        throw new BadRequestError("Field 'values' must be an array of records.");
      }
      const result = await container.objectStore.create(
        object,
        values as Record<string, unknown>[],
      );
      reply.type('application/json');
      return { ids: result.ids };
    },
  );

  app.post(
    '/load_objects.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<LoadObjectsResponse> => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const object = requireObject(body);
      const where = body.where === undefined ? undefined : requireWhere(body.where);
      const options: LoadOptions = {};
      const fields = optionalArray(body, 'fields');
      if (fields !== undefined) {
        const isRef = (f: unknown): boolean =>
          typeof f === 'string' ||
          (f !== null && typeof f === 'object' && typeof (f as { field?: unknown }).field === 'string' &&
            ['string', 'undefined'].includes(typeof (f as { object?: unknown }).object));
        if (!fields.every(isRef)) {
          throw new BadRequestError("Field 'fields' must be an array of strings or {object, field} entries.");
        }
        options.fields = fields as LoadOptions['fields'];
      }
      const limit = optionalCount(body, 'limit');
      if (limit !== undefined) {
        options.limit = limit;
      }
      const offset = optionalCount(body, 'offset');
      if (offset !== undefined) {
        options.offset = offset;
      }
      const order = optionalArray(body, 'order');
      if (order !== undefined) {
        options.order = order as LoadOptions['order'];
      }
      const group = optionalArray(body, 'group');
      if (group !== undefined) {
        options.group = group as LoadOptions['group'];
      }
      if (body.join !== undefined && body.join !== null) {
        options.join = String(body.join);
      }
      options.typed = true; // the device answers integer fields as JSON numbers (#165)
      // Unrecognized filter keys throw a repo ValidationError → 400 (Req 4.5).
      const result = await container.objectStore.loadWithJoins(object, where, options);
      reply.type('application/json');
      // Keyed by object name; empty collection when none match (Req 4.2). Joined objects
      // read through `fields` get their own array, aligned with the rows.
      return result;
    },
  );

  app.post(
    '/modify_objects.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<ModifyObjectsResponse> => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const object = requireObject(body);
      const values = requireObjectMap(body.values, 'values');
      const where = requireWhere(body.where);
      const result = await container.objectStore.modify(object, values, where);
      reply.type('application/json');
      return { changes: result.changes };
    },
  );

  app.post(
    '/destroy_objects.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<DestroyObjectsResponse> => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const object = requireObject(body);
      const where = requireWhere(body.where);

      if (object === 'users') {
        const matchingUsers = await container.objectStore.load('users', where);
        for (const u of matchingUsers) {
          const userId = Number(u.id);
          if (Number.isInteger(userId)) {
            await container.photos.delete(userId);
          }
        }
      }

      const result = await container.objectStore.destroy(object, where);
      reply.type('application/json');
      return { changes: result.changes };
    },
  );

  // Upsert: creates when the id does not exist yet (or is omitted), otherwise
  // modifies the existing object.
  app.post(
    '/create_or_modify_objects.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<ModifyObjectsResponse> => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const object = requireObject(body);
      const values = body.values;
      if (!Array.isArray(values) || !values.every((v) => v !== null && typeof v === 'object' && !Array.isArray(v))) {
        throw new BadRequestError("Field 'values' must be an array of records.");
      }
      const result = await container.objectStore.createOrModify(
        object,
        values as Record<string, unknown>[],
      );
      reply.type('application/json');
      return { changes: result.changes };
    },
  );

  // Hash of a plain-text user password + the random salt used to produce it.
  app.post(
    '/user_hash_password.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<UserHashPasswordResponse> => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (typeof body.password !== 'string') {
        throw new BadRequestError("Missing or invalid required field: 'password'.");
      }
      reply.type('application/json');
      return hashPassword(body.password);
    },
  );

  // GET or POST: user_id comes from the query (GET) or body (POST).
  const userGetImageHandler = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<Buffer> => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const body = (request.body ?? {}) as Record<string, unknown>;
    const rawUserId =
      query.user_id !== undefined ? query.user_id : body.user_id;
    const userId = parseUserId(rawUserId);

    const image = await container.users.getImageWithMime(userId);
    if (image === null) {
      // Documented choice: no stored image → 404 with error-description rather
      // than an ambiguous empty 200 body.
      throw new HttpError(404, `No image stored for user_id ${String(userId)}.`);
    }
    // Serve the stored bytes with a content type matching the stored image
    // format (image/jpeg or image/png) so the browser/avatar renders it
    // correctly (Req 3.5). Route shape and auth are unchanged.
    reply.type(image.mime);
    return image.bytes;
  };

  app.get('/user_get_image.fcgi', { preHandler: requireSession }, userGetImageHandler);
  app.post('/user_get_image.fcgi', { preHandler: requireSession }, userGetImageHandler);

  app.post(
    '/user_set_image.fcgi',
    { preHandler: requireSession, bodyLimit: BINARY_BODY_LIMIT },
    async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      // Documented form (docs: "Cadastrar foto de usuário"): the image is the
      // octet-stream body, the rest is in the query string; the answer is the
      // registration result (scores / errors). The multipart form below is the
      // emulator's original upload, kept for the admin panel.
      if (!request.isMultipart()) {
        const query = (request.query ?? {}) as Record<string, unknown>;
        reply.type('application/json');
        return container.face.setImage(parseUserId(query.user_id), binaryBody(request), {
          timestamp: intOf(query.timestamp, 'timestamp'),
          match: flagOf(query.match, false),
          bypassQualityScore: flagOf(query.bypass_quality_score, false),
          importMode: flagOf(query.import, false),
        });
      }

      const part = await request.file();
      if (part === undefined) {
        throw new BadRequestError('Missing file part in multipart upload.');
      }

      // `request.file()` consumes the whole multipart stream, so any plain
      // text fields (like `user_id`) sent alongside the file are available on
      // `part.fields`. A `user_id` query param takes precedence when present.
      const query = (request.query ?? {}) as Record<string, unknown>;
      const fields = part.fields as Record<string, { value?: unknown } | undefined>;
      const rawUserId =
        query.user_id !== undefined ? query.user_id : fields.user_id?.value;
      const userId = parseUserId(rawUserId);

      // Reject an unacceptable declared MIME up front. We still sniff the
      // bytes below to defend against a spoofed content type.
      if (!ACCEPTED_MIMES.has(part.mimetype)) {
        throw new BadRequestError(ACCEPTED_FORMATS_MESSAGE);
      }

      // Buffer the part. When it exceeds the 5 MB cap the plugin throws
      // FST_REQ_FILE_TOO_LARGE (413).
      let bytes: Buffer;
      try {
        bytes = await part.toBuffer();
      } catch (error) {
        if (isFileTooLargeError(error)) {
          throw new HttpError(413, 'Facial photo must not exceed 5 MB.');
        }
        throw error;
      }

      // Sniff magic bytes; unrecognised bytes or a mismatch with the declared MIME → 400 and nothing is written.
      const sniffed = sniffImageMime(bytes);
      if (sniffed === null || sniffed !== part.mimetype) {
        throw new BadRequestError(ACCEPTED_FORMATS_MESSAGE);
      }

      // Confirm the user exists (404 otherwise) then store.
      await container.userAdmin.setPhoto(userId, bytes, sniffed);
      reply.type('application/json');
      return { success: true };
    },
  );

  app.post(
    '/user_destroy_image.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply): Promise<{ success: true }> => {
      const query = (request.query ?? {}) as Record<string, unknown>;
      const body = (request.body ?? {}) as Record<string, unknown>;

      // Documented bulk forms: `all`, `user_ids` (and `dangling`, which has
      // nothing to do here: photos are always tied to a user).
      if (body.all === true) {
        const listed = (await container.face.listImages(false)) as { user_ids: number[] };
        for (const id of listed.user_ids) {
          await container.userAdmin.deletePhoto(id);
        }
        await container.face.destroyTemplates({ all: true });
        reply.type('application/json');
        return { success: true };
      }
      if (Array.isArray(body.user_ids)) {
        const ids = validateUserIds(body.user_ids);
        const existing = await container.users.existingIds(ids);
        for (const id of ids) {
          if (existing.has(id)) {
            await container.userAdmin.deletePhoto(id);
          }
        }
        reply.type('application/json');
        return { success: true };
      }
      if (body.dangling === true && query.user_id === undefined && body.user_id === undefined) {
        reply.type('application/json');
        return { success: true };
      }

      const rawUserId =
        query.user_id !== undefined ? query.user_id : body.user_id;
      const userId = parseUserId(rawUserId);

      await container.userAdmin.deletePhoto(userId);
      reply.type('application/json');
      return { success: true };
    },
  );

  // Device→server online-identification callback ("Mensagem de Retorno").
  // Unprotected: it models a call the device makes TO a server, so it does not
  // require the emulator's own session. Accepts x-www-form-urlencoded fields.
  app.post(
    '/new_user_identified.fcgi',
    async (request: FastifyRequest, reply: FastifyReply): Promise<NewUserIdentifiedResponse> => {
      const form = (request.body ?? {}) as Record<string, unknown>;

      const eventRaw = form.event;
      const parsedEvent =
        eventRaw === undefined || eventRaw === '' ? undefined : Number(eventRaw);
      const event: AccessEvent =
        parsedEvent === ACCESS_EVENT.denied
          ? ACCESS_EVENT.denied
          : parsedEvent === ACCESS_EVENT.not_identified
            ? ACCESS_EVENT.not_identified
            : ACCESS_EVENT.granted;

      const userIdRaw = form.user_id;
      const userId =
        userIdRaw === undefined || userIdRaw === ''
          ? 0
          : Number(userIdRaw);
      const userName =
        typeof form.user_name === 'string' ? form.user_name : '';
      const portalIdRaw = form.portal_id;
      const portalId =
        portalIdRaw === undefined || portalIdRaw === ''
          ? 1
          : Number(portalIdRaw);

      reply.type('application/json');
      // Build a granted reply echoing the identity when provided. The device
      // returns a `door` action to release the door for a granted event.
      return {
        result: {
          event,
          user_id: Number.isNaN(userId) ? 0 : userId,
          user_name: userName,
          user_image: false,
          portal_id: Number.isNaN(portalId) ? 1 : portalId,
          actions:
            event === ACCESS_EVENT.granted
              ? [{ action: 'door', parameters: 'door=1' }]
              : [],
          message:
            event === ACCESS_EVENT.granted
              ? `Access granted for ${resolved.login === '' ? 'user' : userName || 'user'}.`
              : 'Access denied.',
        },
      };
    },
  );
}

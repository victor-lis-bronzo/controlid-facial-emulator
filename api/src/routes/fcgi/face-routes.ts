/**
 * Face-recognition `.fcgi` routes (Phase 3, parent #107): the photo batch /
 * list / test endpoints and the face + fingerprint template operations. Handlers
 * only translate HTTP to {@link FaceService}; every rule lives there.
 *
 * Binary bodies (`application/octet-stream`) reach the handlers as a `Buffer`
 * (see the parser in `app.ts`); a request without one gets a `400`.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';
import { BadRequestError, NotFoundError } from '../errors.js';

/**
 * Largest JSON body of `user_set_image_list`: images of up to 2 MB (docs) travel
 * base64-encoded (+33%), so the body gets that overhead plus room for the JSON envelope.
 */
export const IMAGE_LIST_BODY_LIMIT = Math.ceil((2 * 1024 * 1024 * 4) / 3) + 64 * 1024;
/**
 * Octet-stream bodies (photos, raw captures): the docs' 2 MB, enforced by the body
 * parser (which runs before the session check). A photo of exactly 2 MB still reaches
 * the service, which answers the documented error; anything larger is a `413`.
 */
export const BINARY_BODY_LIMIT = 2 * 1024 * 1024;

export function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body) && !Buffer.isBuffer(body) ?
      (body as Record<string, unknown>)
    : {};
}

export function queryOf(request: FastifyRequest): Record<string, unknown> {
  return (request.query ?? {}) as Record<string, unknown>;
}

/** The raw binary request body, or a `400`. */
export function binaryBody(request: FastifyRequest): Buffer {
  if (!Buffer.isBuffer(request.body) || request.body.length === 0) {
    throw new BadRequestError('The request body must be binary (Content-Type: application/octet-stream).');
  }
  return request.body;
}

/** A `0` / `1` / `true` / `false` query or body flag. */
export function flagOf(value: unknown, fallback: boolean): boolean {
  if (value === undefined || value === '') {
    return fallback;
  }
  if (value === 1 || value === '1' || value === true || value === 'true') {
    return true;
  }
  if (value === 0 || value === '0' || value === false || value === 'false') {
    return false;
  }
  throw new BadRequestError('Flag parameters must be 0, 1, true or false.');
}

export function intOf(value: unknown, field: string): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isSafeInteger(n)) {
    throw new BadRequestError(`Parameter '${field}' must be an integer.`);
  }
  return n;
}

export function registerFaceRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const { face } = container;
  const guard = { preHandler: requireSession };
  const binary = { preHandler: requireSession, bodyLimit: BINARY_BODY_LIMIT };

  // --- photos -----------------------------------------------------------------

  // The docs show it as a GET in one page and as a POST in another: both are served
  // (`get_timestamp` in the query string or, for a POST, in the JSON body).
  const listImages = async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    reply.type('application/json');
    const raw = queryOf(request).get_timestamp ?? bodyOf(request).get_timestamp;
    return face.listImages(flagOf(raw, false));
  };
  app.get('/user_list_images.fcgi', guard, listImages);
  app.post('/user_list_images.fcgi', guard, listImages);

  app.post('/user_get_image_list.fcgi', guard, async (request, reply) => {
    const { user_ids: userIds } = bodyOf(request);
    if (!Array.isArray(userIds)) {
      throw new BadRequestError("Field 'user_ids' must be an array of user ids.");
    }
    reply.type('application/json');
    return { user_images: await face.getImageList(userIds) };
  });

  app.post(
    '/user_set_image_list.fcgi',
    { preHandler: requireSession, bodyLimit: IMAGE_LIST_BODY_LIMIT },
    async (request, reply) => {
      const body = bodyOf(request);
      if (!Array.isArray(body.user_images)) {
        throw new BadRequestError("Field 'user_images' must be an array of {user_id, timestamp, image}.");
      }
      reply.type('application/json');
      return {
        results: await face.setImageList(body.user_images, {
          match: flagOf(body.match, false),
          bypassQualityScore: flagOf(body.bypass_quality_score, false),
          importMode: flagOf(body.import, false),
        }),
      };
    },
  );

  app.post('/user_test_image.fcgi', binary, async (request, reply) => {
    reply.type('application/json');
    return face.testImage(binaryBody(request), flagOf(queryOf(request).match, true));
  });

  // --- face templates -----------------------------------------------------------

  app.post('/face_template_extract.fcgi', binary, async (request, reply) => {
    reply.type('application/json');
    return face.extract(binaryBody(request));
  });

  app.post('/face_template_extract_list.fcgi', guard, async (request, reply) => {
    const { face_images: images } = bodyOf(request);
    if (!Array.isArray(images)) {
      throw new BadRequestError("Field 'face_images' must be an array of {id, image}.");
    }
    reply.type('application/json');
    return { results: await face.extractList(images) };
  });

  app.post('/face_template_enroll.fcgi', guard, async (request, reply) => {
    const body = bodyOf(request);
    if (!Array.isArray(body.face_templates)) {
      throw new BadRequestError("Field 'face_templates' must be an array of {user_id, face_template, timestamp}.");
    }
    reply.type('application/json');
    return { results: await face.enrollTemplates(body.face_templates, flagOf(body.match, true)) };
  });

  app.post('/face_template_destroy.fcgi', guard, async (request, reply) => {
    await face.destroyTemplates(bodyOf(request));
    reply.type('application/json');
    return {};
  });

  app.get('/face_template_count_distinct.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return { count: face.countDistinct() };
  });

  app.post('/face_template_match.fcgi', guard, async (request, reply) => {
    reply.type('application/json');
    return face.match(bodyOf(request));
  });

  app.get('/is_identifying.fcgi', guard, async (_request, reply) => {
    if (container.firmwareLine !== 'V6') {
      throw new NotFoundError(`is_identifying is not available on firmware ${container.firmwareLine}.`);
    }
    reply.type('application/json');
    return { is_identifying: face.isIdentifying() };
  });

  // --- fingerprint templates (mocked) ---------------------------------------------

  app.post('/template_extract.fcgi', binary, async (request, reply) => {
    const query = queryOf(request);
    reply.type('application/json');
    return face.extractFingerprint(binaryBody(request), intOf(query.width, 'width'), intOf(query.height, 'height'));
  });

  app.post('/template_match.fcgi', binary, async (request, reply) => {
    reply.type('application/json');
    return { template: face.selectFingerprint(face.splitTemplates(binaryBody(request), queryOf(request))) };
  });

  app.post('/template_merge.fcgi', binary, async (request, reply) => {
    reply.type('application/json');
    return { template: face.mergeFingerprints(face.splitTemplates(binaryBody(request), queryOf(request))) };
  });

  app.post('/is_valid_biometry.fcgi', guard, async (request, reply) => {
    reply.type('application/json');
    return { isValid: face.isValidBiometry(bodyOf(request).biometry) };
  });

  app.post('/template_sync_init.fcgi', guard, async (_request, reply) => {
    face.setFingerprintSync(true);
    reply.type('application/json');
    return {};
  });

  app.post('/template_sync_end.fcgi', guard, async (_request, reply) => {
    face.setFingerprintSync(false);
    reply.type('application/json');
    return {};
  });
}

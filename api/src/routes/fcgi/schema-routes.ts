/**
 * Custom object schema `.fcgi` routes ("Schema de Objeto Customizado"), all
 * protected by the shared session guard:
 *
 *   - `POST /object_metadata.fcgi`      → `{ [object]: { fields, joins } }`
 *   - `POST /object_add.fcgi`           → `{ ids: [tableId] }`
 *   - `POST /object_remove.fcgi`        → `{}`
 *   - `POST /object_add_field.fcgi`     → `{ ids: [fieldId] }`
 *   - `POST /object_remove_fields.fcgi` → `{ ids: [removedFieldIds] }`
 *   - `POST /object_update_field.fcgi`  → `{}`
 *
 * Handlers are thin translators over {@link ObjectStore}; schema validation
 * errors surface as `400` with an `error-description` naming the parameter.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export function registerSchemaRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const store = container.objectStore;

  app.post(
    '/object_metadata.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      reply.type('application/json');
      return store.metadata(bodyOf(request).filter);
    },
  );

  app.post(
    '/object_add.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const id = store.custom.add(bodyOf(request));
      reply.type('application/json');
      return { ids: [id] };
    },
  );

  app.post(
    '/object_remove.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      store.custom.remove(bodyOf(request).ids);
      reply.type('application/json');
      return {};
    },
  );

  app.post(
    '/object_add_field.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const id = store.custom.addField(bodyOf(request));
      reply.type('application/json');
      return { ids: [id] };
    },
  );

  app.post(
    '/object_remove_fields.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const ids = store.custom.removeFields(bodyOf(request).ids);
      reply.type('application/json');
      return { ids };
    },
  );

  app.post(
    '/object_update_field.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      store.custom.updateField(bodyOf(request));
      reply.type('application/json');
      return {};
    },
  );
}

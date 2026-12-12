/**
 * Export and report `.fcgi` routes (issue #115). All are session-protected thin
 * wrappers over {@link ExportService}; each returns a generated file with its
 * content type and a `Content-Disposition` filename.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';
import type { ExportedFile } from '../../services/export-service.js';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function sendFile(reply: FastifyReply, file: ExportedFile): FastifyReply {
  return reply
    .type(file.contentType)
    .header('content-disposition', `attachment; filename="${file.filename.replace(/["\r\n]/g, '')}"`)
    .send(file.body);
}

export function registerExportRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const { exports: exporter } = container;

  app.post(
    '/export_object.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) =>
      sendFile(reply, await exporter.exportObject(bodyOf(request))),
  );

  app.post(
    '/export_objects.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) =>
      sendFile(reply, await exporter.exportObjects(bodyOf(request))),
  );

  app.get(
    '/export_custom_tables_metadata.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) =>
      sendFile(reply, exporter.customTablesMetadata()),
  );

  app.post(
    '/export_afd.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) =>
      sendFile(
        reply,
        await exporter.exportAfd(bodyOf(request), (request.query as Record<string, unknown>).mode),
      ),
  );

  app.post(
    '/export_audit_logs.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) =>
      sendFile(reply, exporter.exportAuditLogs(bodyOf(request))),
  );

  app.post(
    '/report_generate.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) =>
      sendFile(reply, await exporter.reportGenerate(bodyOf(request))),
  );
}

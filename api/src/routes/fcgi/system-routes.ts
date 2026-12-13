/**
 * "Sistema" `.fcgi` routes (issue #114): system information, reboot, factory
 * reset, system time, administrators, update-mode/master passwords, request
 * redirect and the OEM code endpoints. All are protected by the session guard
 * except the documented session-less `GET /reboot`, which instead requires the
 * `general.url_reboot_enabled` configuration to be `1`.
 *
 * Handlers are thin translators over {@link SystemService},
 * {@link OemService} and {@link RedirectService}.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';
import { UPGRADE_ENDPOINTS } from '../../services/capacity-service.js';
import { RedirectUpstreamError } from '../../services/redirect-service.js';
import { HttpError } from '../errors.js';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

export function registerSystemRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const { system, oem, redirect } = container;
  const json = (reply: FastifyReply): void => {
    reply.type('application/json');
  };

  app.post(
    '/system_information.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      json(reply);
      return system.information();
    },
  );

  app.post(
    '/reboot.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      await system.reboot();
      json(reply);
      return {};
    },
  );

  // Face capacity licences (iDFace: 10k/15k/30k; iDFace Max: 20k/50k/100k).
  for (const [endpoint, tier] of Object.entries(UPGRADE_ENDPOINTS)) {
    app.post(`/${endpoint}.fcgi`, { preHandler: requireSession }, async (request, reply) => {
      await container.capacity.upgrade(tier, bodyOf(request));
      json(reply);
      return {};
    });
  }

  app.post(
    '/set_pro_operation_mode_and_reboot.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await container.capacity.setMode(bodyOf(request));
      json(reply);
      return {};
    },
  );

  // --- network -------------------------------------------------------------------
  const net = container.network;
  const post = (path: string, handler: (request: FastifyRequest) => unknown): void => {
    app.post(path, { preHandler: requireSession }, async (request: FastifyRequest, reply: FastifyReply) => {
      const out = handler(request);
      json(reply);
      return out ?? {};
    });
  };
  post('/set_system_network.fcgi', (request) => net.setNetwork(bodyOf(request)));
  post('/check_ip_conflict.fcgi', (request) => net.checkIpConflict(bodyOf(request)));
  post('/set_wifi_source.fcgi', (request) => net.setWifiSource(bodyOf(request)));
  post('/wifi_scan.fcgi', () => net.wifiScan());
  post('/set_wifi_settings.fcgi', (request) => net.setWifiSettings(bodyOf(request)));
  post('/get_wifi_data.fcgi', () => net.wifiData());
  post('/forget_wifi_connected_network.fcgi', () => net.forgetWifi());

  app.get(
    '/change_idcloud_code.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      system.changeIdCloudCode();
      json(reply);
      return {};
    },
  );

  // GET /reboot: no session, but only when general.url_reboot_enabled is "1".
  app.get('/reboot', async (_request: FastifyRequest, reply: FastifyReply) => {
    const { url_reboot_enabled: enabled } = await container.config.get('general', [
      'url_reboot_enabled',
    ]);
    if (enabled !== 1) {
      throw new HttpError(403, 'Reboot through /reboot is disabled (general.url_reboot_enabled).');
    }
    await system.reboot();
    json(reply);
    return {};
  });

  app.post(
    '/reboot_recovery.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      await system.rebootRecovery();
      json(reply);
      return {};
    },
  );

  app.post(
    '/reset_to_factory_default.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await system.factoryReset(bodyOf(request));
      json(reply);
      return {};
    },
  );

  app.post(
    '/set_system_time.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      system.setSystemTime(bodyOf(request));
      json(reply);
      return {};
    },
  );

  app.post(
    '/delete_admins.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      await system.deleteAdmins();
      json(reply);
      return {};
    },
  );

  app.post(
    '/recovery_password.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      json(reply);
      return system.recoveryPassword(bodyOf(request));
    },
  );

  app.post(
    '/master_password.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      json(reply);
      return system.masterPassword(bodyOf(request)) ?? {};
    },
  );

  app.post(
    '/request_redirect.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const result = await redirect.forward({
          query: request.query as Record<string, unknown>,
          body: request.rawBody ?? '',
          contentType: request.headers['content-type'],
        });
        reply.code(result.statusCode);
        if (result.contentType !== undefined) {
          reply.type(result.contentType);
        }
        return reply.send(result.body);
      } catch (error) {
        if (error instanceof RedirectUpstreamError) {
          throw new HttpError(502, error.message);
        }
        throw error;
      }
    },
  );

  app.get(
    '/get_oem_code.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      json(reply);
      return { oem_code: oem.getCode() };
    },
  );

  app.post(
    '/set_oem_code.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await oem.setCode(bodyOf(request));
      json(reply);
      return {};
    },
  );

  app.post(
    '/set_oem_approved_fw.fcgi',
    { preHandler: requireSession },
    async (request: FastifyRequest, reply: FastifyReply) => {
      await oem.setApprovedFirmware(bodyOf(request));
      json(reply);
      return {};
    },
  );

  app.post(
    '/get_oem_downgrade_approved_versions.fcgi',
    { preHandler: requireSession },
    async (_request: FastifyRequest, reply: FastifyReply) => {
      json(reply);
      return { versions: oem.downgradeVersions() };
    },
  );
}

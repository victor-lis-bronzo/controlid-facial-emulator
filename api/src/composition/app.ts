/**
 * Fastify application assembly (task 11.1) — the single cohesive place where the
 * whole HTTP layer is wired: body parsers, the inbound interception tap, every
 * route group, the SPA static serving, and the global error/404/405 handling.
 *
 * `buildApp(container, resolved)` returns a ready {@link FastifyInstance} but
 * does NOT call `listen()` (that is `main.ts`'s job, task 14.1). The design keeps
 * route handlers thin — all business logic stays in the services reachable
 * through the {@link Container}.
 *
 * Notable behaviors:
 *   - Body parsers tolerant of the device's habits: `application/json` is parsed
 *     leniently so a malformed JSON body yields a controlled `400` with an
 *     `error-description` (Req 1.4) instead of Fastify's default; and
 *     `application/x-www-form-urlencoded` is supported for
 *     `new_user_identified.fcgi`. Both parsers stash the RAW request body on the
 *     request so the interception tap records it even on 4xx.
 *   - A global inbound tap records `.fcgi` and `/api` requests via
 *     {@link InterceptionLogger.recordInbound} with method, path, an ISO-8601 ms
 *     timestamp, and the raw body — captured before validation so it survives a
 *     4xx (Req 8.1).
 *   - Known `.fcgi` paths get a catch-all for non-listed methods returning `405`
 *     (Req 1.6); unknown paths fall through to the `404` handler (Req 1.5).
 *
 * See design.md → "Architecture", "API / Endpoint Specification", "Error
 * Handling".
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Container } from './container.js';
import type { ResolvedConfig } from './bootstrap.js';
import { installErrorHandlers } from '../routes/errors.js';
import {
  extractSessionToken,
  makeRequireSession,
  registerSessionRoutes,
} from '../routes/fcgi/session-routes.js';
import { registerConfigRoutes } from '../routes/fcgi/config-routes.js';
import { registerObjectRoutes } from '../routes/fcgi/object-routes.js';
import { registerExportRoutes } from '../routes/fcgi/export-routes.js';
import { registerSystemRoutes } from '../routes/fcgi/system-routes.js';
import { registerSchemaRoutes } from '../routes/fcgi/schema-routes.js';
import { registerHardwareRoutes } from '../routes/fcgi/hardware-routes.js';
import { registerFaceRoutes } from '../routes/fcgi/face-routes.js';
import { registerExtrasRoutes } from '../routes/fcgi/extras-routes.js';
import { registerDeviceRoutes } from '../routes/fcgi/device-routes.js';
import { registerDeviceControlRoutes } from '../routes/control-panel/device-control-routes.js';
import { registerIdentityControlRoutes } from '../routes/control-panel/identity-control-routes.js';
import { registerHardwareControlRoutes } from '../routes/control-panel/hardware-control-routes.js';
import { registerOnlineControlRoutes } from '../routes/control-panel/online-control-routes.js';
import { registerControlPanelRoutes } from '../routes/control-panel/control-panel-routes.js';
import { redactBody } from '../services/redaction.js';
import { registerInterceptionRoutes } from '../routes/interception/interception-routes.js';
import { registerAdminRoutes } from '../routes/admin/admin-routes.js';
import { registerStaticAssets } from '../routes/static.js';
import fastifyMultipart from '@fastify/multipart';
import { MAX_PHOTO_BYTES } from '../routes/photo-validation.js';
import { stringifyJson } from '../shared/json.js';

/** Symbol-free property name used to stash the raw request body for the tap. */
const RAW_BODY_KEY = 'rawBody';

/** Property name flagging a request that carried a valid session (see monitor.infer). */
const VALID_SESSION_KEY = 'hasValidSession';

/** Augment FastifyRequest with the raw-body stash written by the parsers. */
declare module 'fastify' {
  interface FastifyRequest {
    /** True when the request carried a valid session token (set by the monitor.infer hook). */
    [VALID_SESSION_KEY]?: boolean;
    /** The raw request body string captured by the tolerant parsers. */
    [RAW_BODY_KEY]?: string;
  }
}

/** Options accepted by {@link buildApp}. */
export interface BuildAppOptions {
  /** Enable Fastify's pino logger (off by default; tests stay quiet). */
  logger?: boolean;
  /** Environment used for static-asset resolution (defaults to `process.env`). */
  env?: Record<string, string | undefined>;
}

/**
 * The known `.fcgi` routes and the HTTP methods each supports. Used to produce a
 * `405` for a known path called with the wrong method (Req 1.6) while letting
 * genuinely unknown paths fall through to the `404` handler (Req 1.5).
 */
export const KNOWN_FCGI_ROUTES: Record<string, ReadonlyArray<'GET' | 'POST'>> = {
  '/login.fcgi': ['POST'],
  '/session_is_valid.fcgi': ['POST'],
  '/logout.fcgi': ['POST'],
  '/change_login.fcgi': ['POST'],
  '/set_configuration.fcgi': ['POST'],
  '/get_configuration.fcgi': ['POST'],
  '/export_object.fcgi': ['POST'],
  '/export_objects.fcgi': ['POST'],
  '/export_custom_tables_metadata.fcgi': ['GET'],
  '/export_afd.fcgi': ['POST'],
  '/export_audit_logs.fcgi': ['POST'],
  '/report_generate.fcgi': ['POST'],
  '/system_information.fcgi': ['POST'],
  '/reboot.fcgi': ['POST'],
  '/reboot': ['GET'],
  '/reboot_recovery.fcgi': ['POST'],
  '/reset_to_factory_default.fcgi': ['POST'],
  '/set_system_time.fcgi': ['POST'],
  '/delete_admins.fcgi': ['POST'],
  '/recovery_password.fcgi': ['POST'],
  '/master_password.fcgi': ['POST'],
  '/request_redirect.fcgi': ['POST'],
  '/get_oem_code.fcgi': ['GET'],
  '/set_oem_code.fcgi': ['POST'],
  '/set_oem_approved_fw.fcgi': ['POST'],
  '/get_oem_downgrade_approved_versions.fcgi': ['POST'],
  '/get_ntp_server.fcgi': ['GET'],
  '/set_ntp_server.fcgi': ['POST'],
  '/get_ntp_server_status.fcgi': ['GET'],
  '/create_objects.fcgi': ['POST'],
  '/load_objects.fcgi': ['POST'],
  '/modify_objects.fcgi': ['POST'],
  '/destroy_objects.fcgi': ['POST'],
  '/create_or_modify_objects.fcgi': ['POST'],
  '/user_hash_password.fcgi': ['POST'],
  '/object_metadata.fcgi': ['POST'],
  '/object_add.fcgi': ['POST'],
  '/object_remove.fcgi': ['POST'],
  '/object_add_field.fcgi': ['POST'],
  '/object_remove_fields.fcgi': ['POST'],
  '/object_update_field.fcgi': ['POST'],
  '/user_get_image.fcgi': ['GET', 'POST'],
  '/user_set_image.fcgi': ['POST'],
  '/user_destroy_image.fcgi': ['POST'],
  '/user_list_images.fcgi': ['GET', 'POST'],
  '/user_get_image_list.fcgi': ['POST'],
  '/user_set_image_list.fcgi': ['POST'],
  '/user_test_image.fcgi': ['POST'],
  '/face_template_extract.fcgi': ['POST'],
  '/face_template_extract_list.fcgi': ['POST'],
  '/face_template_enroll.fcgi': ['POST'],
  '/face_template_destroy.fcgi': ['POST'],
  '/face_template_count_distinct.fcgi': ['GET'],
  '/face_template_match.fcgi': ['POST'],
  '/is_identifying.fcgi': ['GET'],
  '/template_extract.fcgi': ['POST'],
  '/template_match.fcgi': ['POST'],
  '/template_merge.fcgi': ['POST'],
  '/is_valid_biometry.fcgi': ['POST'],
  '/template_sync_init.fcgi': ['POST'],
  '/template_sync_end.fcgi': ['POST'],
  '/remote_enroll.fcgi': ['POST'],
  '/cancel_remote_enroll.fcgi': ['POST'],
  '/enroller_state.fcgi': ['GET'],
  '/remote_camera_calibration.fcgi': ['POST'],
  '/cancel_remote_camera_calibration.fcgi': ['POST'],
  '/camera_calibration_status.fcgi': ['POST'],
  '/get_last_snapshot.fcgi': ['GET'],
  '/save_screenshot.fcgi': ['POST'],
  '/new_user_identified.fcgi': ['POST'],
  '/change_idcloud_code.fcgi': ['GET'],
  '/execute_actions.fcgi': ['POST'],
  '/doors_state.fcgi': ['POST'],
  '/gpio_state.fcgi': ['POST'],
  '/io_state.fcgi': ['POST'],
  '/led_rgb_refresh.fcgi': ['POST'],
  '/buzzer_buzz.fcgi': ['POST'],
  '/message_to_screen.fcgi': ['POST'],
  '/remote_user_authorization.fcgi': ['POST'],
  '/alarm_status.fcgi': ['POST'],
  '/device_rfid_module.fcgi': ['GET'],
  '/get_hid_last_card.fcgi': ['GET'],
  '/get_wiegand_card_read.fcgi': ['GET'],
  '/hid_inject_default_kek.fcgi': ['POST'],
  '/hid_inject_custom_kek.fcgi': ['POST'],
  '/hid_inject_media_key.fcgi': ['POST'],
  '/hid_get_key_info.fcgi': ['POST'],
  '/hid_set_oid.fcgi': ['POST'],
  '/hid_get_oid.fcgi': ['POST'],
  '/hid_reset_config.fcgi': ['POST'],
  '/connection_test.fcgi': ['GET'],
  '/ping_test.fcgi': ['POST'],
  '/nslookup_test.fcgi': ['POST'],
  '/get_ac_log.fcgi': ['GET'],
  '/get_wpa_log.fcgi': ['GET'],
  '/get_wpasupplicant_log.fcgi': ['GET'],
  '/get_openvpn_log.fcgi': ['GET'],
  '/check_port_availability.fcgi': ['POST'],
  '/set_pro_operation_mode_and_reboot.fcgi': ['POST'],
  '/upgrade_ten_thousand_face_templates.fcgi': ['POST'],
  '/upgrade_fifteen_thousand_face_templates.fcgi': ['POST'],
  '/upgrade_twenty_thousand_face_templates.fcgi': ['POST'],
  '/upgrade_thirty_thousand_face_templates.fcgi': ['POST'],
  '/upgrade_fifty_thousand_face_templates.fcgi': ['POST'],
  '/upgrade_hundred_thousand_face_templates.fcgi': ['POST'],
  '/make_sip_call.fcgi': ['POST'],
  '/make_sip_conference.fcgi': ['POST'],
  '/finalize_sip_call.fcgi': ['POST'],
  '/get_sip_status.fcgi': ['POST'],
  '/set_pjsip_audio_message.fcgi': ['POST'],
  '/get_pjsip_audio_message.fcgi': ['POST'],
  '/has_pjsip_audio_message.fcgi': ['POST'],
  '/get_phone_icon.fcgi': ['GET'],
  '/set_phone_icon.fcgi': ['POST'],
  '/remove_phone_icon.fcgi': ['POST'],
  '/set_audio_access_message.fcgi': ['POST'],
  '/get_audio_access_message.fcgi': ['POST'],
  '/has_audio_access_messages.fcgi': ['POST'],
  '/get_kiosk_icons_list.fcgi': ['GET'],
  '/get_kiosk_icon.fcgi': ['GET'],
  '/set_kiosk_icon.fcgi': ['POST'],
  '/delete_kiosk_icon.fcgi': ['POST'],
  '/get_streaming_logo.fcgi': ['GET'],
  '/set_streaming_logo.fcgi': ['POST'],
  '/remove_streaming_logo.fcgi': ['POST'],
  '/send_video.fcgi': ['POST'],
  '/set_custom_video.fcgi': ['POST'],
  '/remove_custom_video.fcgi': ['POST'],
  '/set_system_network.fcgi': ['POST'],
  '/check_ip_conflict.fcgi': ['POST'],
  '/set_wifi_source.fcgi': ['POST'],
  '/wifi_scan.fcgi': ['POST'],
  '/set_wifi_settings.fcgi': ['POST'],
  '/get_wifi_data.fcgi': ['POST'],
  '/forget_wifi_connected_network.fcgi': ['POST'],
};

/** A route registered on the app (method + URL pattern). */
export interface RegisteredRoute {
  method: string;
  url: string;
}

const REGISTERED_ROUTES = new WeakMap<FastifyInstance, RegisteredRoute[]>();

/** Every route registered on an app built by {@link buildApp} (including the 405 catch-alls). */
export function registeredRoutes(app: FastifyInstance): ReadonlyArray<RegisteredRoute> {
  return REGISTERED_ROUTES.get(app) ?? [];
}

/**
 * The methods we register an explicit `405` catch-all for on a known path when
 * that method is not among the path's allowed methods (Req 1.6). HEAD/OPTIONS
 * are intentionally excluded: Fastify auto-manages HEAD for GET routes (an
 * explicit HEAD would collide) and handles OPTIONS itself, so registering them
 * here would double-declare routes.
 */
const CATCHALL_METHODS: ReadonlyArray<'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'> = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
];

/**
 * The Monitor hostname for a caller address: IPv4 as is, IPv6 wrapped in brackets (the push URL is
 * `http://<hostname>:<port>`), loopback ignored.
 */
export function monitorHostFor(ip: string): string | undefined {
  const address = ip.replace(/^::ffff:/i, '').replace(/%.*$/, '');
  if (address === '' || address === '127.0.0.1' || address === '::1') {
    return undefined;
  }
  return address.includes(':') ? `[${address}]` : address;
}

/** True for paths whose bodies should be recorded by the inbound tap (Req 8.1). */
function isInterceptablePath(path: string): boolean {
  return path.endsWith('.fcgi') || path.startsWith('/api');
}

/** The path portion of a request URL (without the query string). */
function pathOf(request: FastifyRequest): string {
  const url = request.url;
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

/**
 * Integer literals beyond 2^53 lose precision in `JSON.parse` (`cards.value` is an
 * unsigned int64). They are turned into strings first, which the object API already
 * accepts for integer fields and returns as strings anyway.
 */
export function quoteUnsafeIntegers(json: string): string {
  return json.replace(/"(?:[^"\\]|\\.)*"|(?<![\d.eE+-])-?\d{16,}(?![\d.eE])/g, (token) =>
    token.startsWith('"') || Number.isSafeInteger(Number(token)) ? token : `"${token}"`,
  );
}

/**
 * Build and configure the Fastify app. Registers parsers, the interception tap,
 * all routes, the SPA, and the error handlers. Does not listen.
 */
export async function buildApp(
  container: Container,
  resolved: ResolvedConfig,
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });
  // 64-bit ids (SecBox uids) leave as exact JSON numbers.
  app.setReplySerializer((payload) => stringifyJson(payload));
  const routes: RegisteredRoute[] = [];
  REGISTERED_ROUTES.set(app, routes);
  app.addHook('onRoute', (route) => {
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
      routes.push({ method, url: route.url });
    }
  });

  // Cancel the mocked hardware's real-time timers on shutdown.
  app.addHook('onClose', async () => {
    container.hardware.dispose();
    container.enrollment.dispose();
    container.online.dispose();
    container.pushClient.dispose();
    container.heartbeat.dispose();
    container.accessControl.dispose();
  });

  // --- Global plugins ---
  // Multipart capped at 5 MB / single file (Req 3.3).
  await app.register(fastifyMultipart, {
    limits: { fileSize: MAX_PHOTO_BYTES, files: 1 },
    throwFileSizeLimit: true,
  });

  // --- Body parsers (raw-body-preserving, tolerant of malformed JSON). ---

  // application/json: capture the raw string and parse leniently. A malformed
  // body throws a 400-classified error rather than Fastify's default (Req 1.4).
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (request, bodyString: string, done) => {
      request[RAW_BODY_KEY] = bodyString;
      const trimmed = bodyString.trim();
      if (trimmed === '') {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(quoteUnsafeIntegers(trimmed)));
      } catch {
        const err = new Error('Request body is not valid JSON.') as Error & {
          statusCode?: number;
        };
        err.statusCode = 400;
        done(err, undefined);
      }
    },
  );

  // application/x-www-form-urlencoded: for new_user_identified.fcgi (Req 1.1).
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (request, bodyString: string, done) => {
      request[RAW_BODY_KEY] = bodyString;
      const params = new URLSearchParams(bodyString);
      const parsed: Record<string, string> = {};
      for (const [key, value] of params.entries()) {
        parsed[key] = value;
      }
      done(null, parsed);
    },
  );

  // application/octet-stream: image / template bytes arrive as a Buffer. The
  // interception tap records only their size, never the binary.
  app.addContentTypeParser(
    'application/octet-stream',
    { parseAs: 'buffer' },
    (request, body: Buffer, done) => {
      request[RAW_BODY_KEY] = `<binary ${String(body.length)} bytes>`;
      done(null, body);
    },
  );

  // Fallback for any other content type: keep the raw body as a string so the
  // tap still records it; handlers that need it can parse further.
  app.addContentTypeParser(
    '*',
    { parseAs: 'string' },
    (request, bodyString: string, done) => {
      request[RAW_BODY_KEY] = bodyString;
      done(null, bodyString);
    },
  );

  // --- monitor.infer: follow the last server that contacted the device. ---
  // With `monitor.infer` = 1 the Monitor hostname becomes the address of whoever called a
  // `.fcgi` endpoint last (docs: "Introdução ao Monitor"). Only callers holding a valid session
  // count (an anonymous or failed-login request must not redirect the notifications), and the
  // hostname is only rewritten once the request succeeded. Loopback callers are ignored.
  app.addHook('preHandler', async (request) => {
    if (!pathOf(request).endsWith('.fcgi')) {
      return;
    }
    const verdict = await container.sessions.validate(extractSessionToken(request));
    request[VALID_SESSION_KEY] = verdict === 'valid';
  });
  app.addHook('onResponse', async (request, reply) => {
    if (request[VALID_SESSION_KEY] !== true || reply.statusCode >= 300) {
      return;
    }
    const address = monitorHostFor(request.ip);
    if (address === undefined) {
      return;
    }
    try {
      const monitor = await container.config.get('monitor', ['infer', 'hostname']);
      if (Number(monitor.infer) === 1 && monitor.hostname !== address) {
        await container.config.writeInternal({ monitor: { hostname: address } });
      }
    } catch {
      // Inference is best effort and must never break the request.
    }
  });

  // --- Inbound interception tap (Req 8.1). ---
  // onResponse fires for every request including 4xx/5xx, so the raw body is
  // recorded even on validation failure. The raw string was stashed by the
  // parser (present whenever a body was sent).
  app.addHook('onResponse', async (request) => {
    const path = pathOf(request);
    if (!isInterceptablePath(path)) {
      return;
    }
    try {
      await container.logger.recordInbound({
        method: request.method,
        path,
        body: redactBody(path, request[RAW_BODY_KEY] ?? ''),
        truncated: false,
        // timestamp omitted → logger generates ISO 8601 UTC ms (Req 8.1).
      });
    } catch {
      // Interception logging must never break the request lifecycle.
    }
  });

  // --- Global error + 404 handlers (Req 1.2, 1.4, 1.5). ---
  // IMPORTANT: these MUST be installed BEFORE any awaited `app.register(...)`
  // (e.g. `@fastify/static` below). In Fastify, awaiting a plugin registration
  // finalizes the current encapsulation context; a `setErrorHandler` /
  // `setNotFoundHandler` applied AFTER that boundary does not attach to routes
  // declared before it, so those routes silently fall back to Fastify's default
  // error serialization ({ statusCode, error, message }) — dropping the
  // `error-description` contract and mis-mapping domain errors to 500. Installing
  // the handlers here guarantees every route inherits the JSON error contract.
  installErrorHandlers(app);

  // --- Routes. ---
  const requireSession = makeRequireSession(container);
  registerSessionRoutes(app, container, requireSession);
  registerConfigRoutes(app, container, requireSession);
  await registerObjectRoutes(app, container, resolved, requireSession);
  registerSchemaRoutes(app, container, requireSession);
  registerSystemRoutes(app, container, requireSession);
  registerExportRoutes(app, container, requireSession);
  registerHardwareRoutes(app, container, requireSession);
  registerFaceRoutes(app, container, requireSession);
  registerDeviceRoutes(app, container, requireSession);
  registerExtrasRoutes(app, container, requireSession);
  registerControlPanelRoutes(app, container);
  registerHardwareControlRoutes(app, container);
  registerIdentityControlRoutes(app, container);
  registerDeviceControlRoutes(app, container);
  registerOnlineControlRoutes(app, container);
  registerInterceptionRoutes(app, container);

  // --- 405 for known .fcgi paths called with an unsupported method (Req 1.6). ---
  for (const [path, allowed] of Object.entries(KNOWN_FCGI_ROUTES)) {
    for (const method of CATCHALL_METHODS) {
      if (allowed.includes(method as 'GET' | 'POST')) {
        continue;
      }
      app.route({
        method,
        url: path,
        handler: (_request, reply) => {
          reply
            .code(405)
            .header('allow', allowed.join(', '))
            .type('application/json')
            .send({
              'error-description': `Method ${method} not allowed for ${path}. Allowed: ${allowed.join(', ')}.`,
            });
        },
      });
    }
  }

  // --- Admin API (NEW): /api/admin/* (Req 10, 2–9, 13.2). ---
  // Registered AFTER the existing route registrations and the .fcgi 405
  // catch-alls (so those synchronous routes attach before this awaited plugin
  // registration finalizes the encapsulation context) and BEFORE the awaited
  // `registerStaticAssets` below — the error/404 handlers installed above still
  // apply. Reuses the SAME `requireSession` instance the app already built, and
  // registers `@fastify/multipart` (scoped) for the photo-upload endpoint.
  await registerAdminRoutes(app, container, requireSession);

  // --- SPA static serving at /admin (Req 7.1, 7.2). ---
  // Registered last: `@fastify/static` is an awaited plugin registration, and
  // the error/404 handlers were installed above so they apply to every route.
  await registerStaticAssets(app, options.env ?? process.env);

  // Push mode runs the server's commands through the device's own routes.
  container.pushClient.setExecutor(async (request) => {
    const response = await app.inject({
      method: request.method,
      url: request.url,
      headers: request.contentType === undefined ? {} : { 'content-type': request.contentType },
      payload: request.payload,
    });
    return {
      statusCode: response.statusCode,
      contentType: String(response.headers['content-type'] ?? ''),
      body: response.rawPayload,
    };
  });

  await app.ready();
  // A persisted `push_server` starts polling at boot.
  await container.pushClient.reconfigure();
  await container.heartbeat.reconfigure();
  return app;
}

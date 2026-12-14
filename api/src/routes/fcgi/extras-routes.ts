/**
 * Device extras routes (#173, #174): SIP intercom, spoken access messages, kiosk icons and the
 * streaming logo / custom video. Thin translators over {@link ExtrasService}.
 */
import type { FastifyInstance, FastifyReply, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';
import { BINARY_BODY_LIMIT, binaryBody, bodyOf, queryOf } from './face-routes.js';

/**
 * Stored files come from the API clients: serve them as inert downloads (an SVG must never run
 * script in the emulator's origin).
 */
function hardenedImage(reply: FastifyReply, mime: string): void {
  reply
    .type(mime)
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "sandbox; default-src 'none'");
}

export function registerExtrasRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const { extras } = container;
  const guard = { preHandler: requireSession };
  // Chunked / binary uploads: a 2 MB chunk must reach the service (the default limit is 1 MB).
  const binary = { preHandler: requireSession, bodyLimit: BINARY_BODY_LIMIT };

  // --- SIP intercom -----------------------------------------------------------------
  app.post('/make_sip_call.fcgi', guard, async (request, reply) => {
    await extras.makeCall(bodyOf(request), false);
    reply.type('application/json');
    return {};
  });
  app.post('/make_sip_conference.fcgi', guard, async (request, reply) => {
    await extras.makeCall(bodyOf(request), true);
    reply.type('application/json');
    return {};
  });
  app.post('/finalize_sip_call.fcgi', guard, async (_request, reply) => {
    extras.finalizeCall();
    reply.type('application/json');
    return {};
  });
  app.post('/get_sip_status.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return extras.sipStatus();
  });
  app.post('/set_pjsip_audio_message.fcgi', binary, async (request, reply) => {
    extras.setSipAudio(queryOf(request), binaryBody(request));
    reply.type('application/json');
    return {};
  });
  app.post('/get_pjsip_audio_message.fcgi', guard, async (_request, reply) => {
    const bytes = extras.getSipAudio();
    reply.type('audio/wav');
    return bytes;
  });
  app.post('/has_pjsip_audio_message.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return extras.hasSipAudio();
  });
  app.get('/get_phone_icon.fcgi', guard, async (_request, reply) => {
    const bytes = extras.getPhoneIcon();
    hardenedImage(reply, 'image/png');
    return bytes;
  });
  app.post('/set_phone_icon.fcgi', binary, async (request, reply) => {
    extras.setPhoneIcon(binaryBody(request));
    reply.type('application/json');
    return {};
  });
  app.post('/remove_phone_icon.fcgi', guard, async (_request, reply) => {
    extras.removePhoneIcon();
    reply.type('application/json');
    return {};
  });

  // --- spoken access messages -------------------------------------------------------
  app.post('/set_audio_access_message.fcgi', binary, async (request, reply) => {
    extras.setAccessAudio(queryOf(request), binaryBody(request));
    reply.type('application/json');
    return {};
  });
  app.post('/get_audio_access_message.fcgi', guard, async (request, reply) => {
    // The event comes in the JSON body (docs); the query is accepted too.
    const bytes = extras.getAccessAudio(bodyOf(request).event ?? queryOf(request).event);
    reply.type('audio/wav');
    return bytes;
  });
  app.post('/has_audio_access_messages.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return extras.hasAccessAudio();
  });

  // --- kiosk icons ------------------------------------------------------------------
  app.get('/get_kiosk_icons_list.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return extras.kioskIconList();
  });
  app.get('/get_kiosk_icon.fcgi', guard, async (request, reply) => {
    const icon = extras.getKioskIcon(queryOf(request).filename);
    hardenedImage(reply, icon.mime);
    return icon.bytes;
  });
  app.post('/set_kiosk_icon.fcgi', binary, async (request, reply) => {
    reply.type('application/json');
    return extras.setKioskIcon(queryOf(request).filename, binaryBody(request));
  });
  app.post('/delete_kiosk_icon.fcgi', guard, async (request, reply) => {
    reply.type('application/json');
    return extras.deleteKioskIcon(queryOf(request).filename);
  });

  // --- streaming --------------------------------------------------------------------
  app.get('/get_streaming_logo.fcgi', guard, async (_request, reply) => {
    const bytes = extras.getStreamingLogo();
    hardenedImage(reply, 'image/png');
    return bytes;
  });
  app.post('/set_streaming_logo.fcgi', binary, async (request, reply) => {
    extras.setStreamingLogo(binaryBody(request));
    reply.type('application/json');
    return {};
  });
  app.post('/remove_streaming_logo.fcgi', guard, async (_request, reply) => {
    extras.removeStreamingLogo();
    reply.type('application/json');
    return {};
  });
  app.post('/send_video.fcgi', binary, async (request, reply) => {
    extras.sendVideo(queryOf(request), binaryBody(request));
    reply.type('application/json');
    return {};
  });
  app.post('/set_custom_video.fcgi', guard, async (request, reply) => {
    extras.setCustomVideo(bodyOf(request));
    reply.type('application/json');
    return {};
  });
  app.post('/remove_custom_video.fcgi', guard, async (_request, reply) => {
    extras.removeCustomVideo();
    reply.type('application/json');
    return {};
  });
}

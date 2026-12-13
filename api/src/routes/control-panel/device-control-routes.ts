/**
 * Control Panel API for the rest of the mocked device (Phases 3 and 4) — the
 * emulator's own `/api/*` surface (no `.fcgi` session, like `/api/hardware`),
 * used to inject what real hardware would sense or the world would send, and to
 * trigger the events that produce Monitor notifications:
 *
 *   - `GET  /api/enrollment`            enroller state + the pending enrollment
 *   - `POST /api/enrollment/complete`   `{ image_base64 | value, num_bits?, error? }` the captured credential
 *   - `GET  /api/camera`                calibration status + snapshot info
 *   - `GET|POST|DELETE /api/camera/snapshot`  the image `get_last_snapshot` / `access_photo` use
 *   - `POST /api/face/force-error`      `{ code }` make photo analysis fail with a documented error (`null` clears)
 *   - `POST /api/face/identifying`      `{ active }` what `is_identifying` reports
 *   - `GET|POST /api/operation-mode`    `{ mode: "DEFAULT" | "CONTINGENCY" }`
 *   - `POST /api/sip-call`              the device placed a SIP call (`sip_call` notification)
 *   - `POST /api/usb-drive`             `{ event }` a USB audit entry (`usb_drive` notification)
 */
import type { FastifyInstance } from 'fastify';
import type { Container } from '../../composition/container.js';
import { ENROLL_ERRORS, type EnrollError } from '../../services/enrollment-service.js';
import { OPERATION_MODES, type OperationModeName } from '../../services/operation-mode-service.js';
import { BadRequestError, HttpError } from '../errors.js';
import { BINARY_BODY_LIMIT, bodyOf } from '../fcgi/face-routes.js';

/** A 2 MB image as Base64 in JSON (4/3 larger), plus the envelope. */
const SNAPSHOT_BODY_LIMIT = Math.ceil((BINARY_BODY_LIMIT * 4) / 3) + 1024;

const MAX_EVENT_LENGTH = 512;

export function registerDeviceControlRoutes(app: FastifyInstance, container: Container): void {
  const { enrollment, camera, face, operationMode, notifier, audit } = container;

  // --- enrollment ---------------------------------------------------------------

  app.get('/api/enrollment', async () => ({
    ...enrollment.state(),
    pending: enrollment.pendingInfo(),
  }));

  app.post('/api/enrollment/complete', async (request) => {
    const body = bodyOf(request);
    if (body.error !== undefined && !(ENROLL_ERRORS as readonly unknown[]).includes(body.error)) {
      throw new BadRequestError(`Field 'error' must be one of: ${ENROLL_ERRORS.join(', ')}.`);
    }
    if (body.image_base64 !== undefined && typeof body.image_base64 !== 'string') {
      throw new BadRequestError("Field 'image_base64' must be a string.");
    }
    if (body.value !== undefined && typeof body.value !== 'string' && typeof body.value !== 'number') {
      throw new BadRequestError("Field 'value' must be a string or a number.");
    }
    if (body.num_bits !== undefined && (typeof body.num_bits !== 'number' || !Number.isInteger(body.num_bits))) {
      throw new BadRequestError("Field 'num_bits' must be an integer.");
    }
    return enrollment.complete({
      ...(typeof body.image_base64 === 'string' ? { image: Buffer.from(body.image_base64, 'base64') } : {}),
      ...(body.value === undefined ? {} : { value: body.value }),
      ...(typeof body.num_bits === 'number' ? { numBits: body.num_bits } : {}),
      ...(body.error === undefined ? {} : { error: body.error as EnrollError }),
    });
  });

  // --- camera -------------------------------------------------------------------

  const snapshotInfo = (): { mime: string; bytes: number } => {
    const shot = camera.lastSnapshot();
    return { mime: shot.mime, bytes: shot.bytes.length };
  };

  app.get('/api/camera', async () => ({ calibration: camera.status(), snapshot: snapshotInfo() }));

  app.get('/api/camera/snapshot', async (_request, reply) => {
    const shot = camera.lastSnapshot();
    reply.type(shot.mime);
    return shot.bytes;
  });

  // Raw JPEG / PNG bytes (octet-stream) or `{ "image_base64": "..." }`.
  app.post('/api/camera/snapshot', { bodyLimit: SNAPSHOT_BODY_LIMIT }, async (request) => {
    const body = request.body;
    const bytes =
      Buffer.isBuffer(body) ? body
      : typeof bodyOf(request).image_base64 === 'string' ?
        Buffer.from(bodyOf(request).image_base64 as string, 'base64')
      : null;
    if (bytes === null) {
      throw new BadRequestError("Send the image as application/octet-stream or as {\"image_base64\": \"...\"}.");
    }
    if (bytes.length > BINARY_BODY_LIMIT) {
      throw new HttpError(413, 'The snapshot must not exceed 2 MB.');
    }
    camera.setSnapshot(bytes);
    return snapshotInfo();
  });

  app.delete('/api/camera/snapshot', async () => {
    camera.clearSnapshot();
    return snapshotInfo();
  });

  // --- face -----------------------------------------------------------------------

  app.post('/api/face/force-error', async (request) => {
    const { code } = bodyOf(request);
    if (code !== null && typeof code !== 'number') {
      throw new BadRequestError("Field 'code' must be an error code or null.");
    }
    face.forceError(code);
    return { code: face.currentForcedError() };
  });

  app.post('/api/face/identifying', async (request) => {
    const { active } = bodyOf(request);
    if (typeof active !== 'boolean') {
      throw new BadRequestError("Field 'active' must be a boolean.");
    }
    face.setIdentifying(active);
    return { is_identifying: face.isIdentifying() };
  });

  // --- monitor triggers ---------------------------------------------------------------

  app.get('/api/operation-mode', async () => operationMode.state());

  app.post('/api/operation-mode', async (request) => {
    const { mode } = bodyOf(request);
    if (typeof mode !== 'string' || !Object.hasOwn(OPERATION_MODES, mode)) {
      throw new BadRequestError(`Field 'mode' must be one of: ${Object.keys(OPERATION_MODES).join(', ')}.`);
    }
    await operationMode.setMode(mode as OperationModeName);
    return operationMode.state();
  });

  app.post('/api/sip-call', async () => {
    notifier.sipCall();
    return {};
  });

  app.post('/api/usb-drive', async (request) => {
    const { event } = bodyOf(request);
    if (typeof event !== 'string' || event === '' || event.length > MAX_EVENT_LENGTH) {
      throw new BadRequestError(`Field 'event' must be a string of 1 to ${String(MAX_EVENT_LENGTH)} characters.`);
    }
    audit.record('usb', event);
    return {};
  });

}

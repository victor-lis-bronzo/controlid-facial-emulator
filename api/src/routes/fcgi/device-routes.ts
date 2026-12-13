/**
 * Remote-enrollment and camera `.fcgi` routes (Phase 3, parent #107).
 * Handlers translate HTTP to {@link EnrollmentService} / {@link CameraService}.
 */
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';
import { NotFoundError } from '../errors.js';
import { bodyOf } from './face-routes.js';

export function registerDeviceRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const { enrollment, camera } = container;
  const guard = { preHandler: requireSession };
  // Camera calibration exists on firmware V6 (iDFace) only.
  const v6Only = (name: string): void => {
    if (container.firmwareLine !== 'V6') {
      throw new NotFoundError(`${name} is not available on firmware ${container.firmwareLine}.`);
    }
  };

  // --- remote enrollment ------------------------------------------------------------

  // A `sync` enrollment holds the response until the capture is injected,
  // cancelled or times out; an asynchronous one answers at once.
  app.post('/remote_enroll.fcgi', guard, async (request, reply) => {
    const result = await enrollment.start(bodyOf(request));
    reply.type('application/json');
    return result;
  });

  app.post('/cancel_remote_enroll.fcgi', guard, async (_request, reply) => {
    enrollment.cancel();
    reply.type('application/json');
    return {};
  });

  app.get('/enroller_state.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return enrollment.state();
  });

  // --- camera -----------------------------------------------------------------------

  app.post('/remote_camera_calibration.fcgi', guard, async (request, reply) => {
    v6Only('remote_camera_calibration');
    camera.startCalibration(bodyOf(request));
    reply.type('application/json');
    return {};
  });

  app.post('/cancel_remote_camera_calibration.fcgi', guard, async (_request, reply) => {
    v6Only('cancel_remote_camera_calibration');
    camera.cancelCalibration();
    reply.type('application/json');
    return {};
  });

  app.post('/camera_calibration_status.fcgi', guard, async (_request, reply) => {
    v6Only('camera_calibration_status');
    reply.type('application/json');
    return camera.status();
  });

  app.get('/get_last_snapshot.fcgi', guard, async (_request, reply) => {
    reply.type('application/json');
    return { image_base64: camera.lastSnapshot().bytes.toString('base64') };
  });

  app.post('/save_screenshot.fcgi', guard, async (request, reply) => {
    const shot = camera.screenshot(bodyOf(request));
    if (shot.formatType === 'base64') {
      reply.type('application/json');
      return { image_base64: shot.bytes.toString('base64') };
    }
    reply.type(shot.mime);
    return shot.bytes;
  });
}

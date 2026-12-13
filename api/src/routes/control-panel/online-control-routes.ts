/**
 * Control Panel API for online and Push mode (Phase 5), no `.fcgi` session:
 *
 *   - `POST /api/online/identify`       `{ type, ... }` present a credential to the online device
 *   - `POST /api/online/user-enrolled`  `{ user_id }` send `new_user_enrolled`
 *   - `POST /api/online/rex-log`        `{ user_id?, portal_id? }` send `new_rex_log` (exit button)
 *   - `POST /api/push/poll`             ask the Push server for a command now
 */
import type { FastifyInstance } from 'fastify';
import type { Container } from '../../composition/container.js';
import { BadRequestError } from '../errors.js';
import { bodyOf } from '../fcgi/face-routes.js';

export function registerOnlineControlRoutes(app: FastifyInstance, container: Container): void {
  const { online, pushClient } = container;

  app.post('/api/online/identify', async (request) => online.identify(bodyOf(request)));

  app.post('/api/online/user-enrolled', async (request) => {
    const { user_id: userId } = bodyOf(request);
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
      throw new BadRequestError("Field 'user_id' must be a positive integer.");
    }
    return online.userEnrolled(userId);
  });

  app.post('/api/online/rex-log', async (request) => online.rexLog(bodyOf(request)));

  app.post('/api/push/poll', async () => pushClient.poll());
}

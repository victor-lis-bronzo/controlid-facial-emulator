/**
 * Control Panel API for the reader's identity — the emulator's own `/api/device/identity`
 * surface (no `.fcgi` session, like `/api/hardware`). The physical reader does not allow
 * changing its serial or device id; this is an emulator-only control.
 *
 *   - `GET /api/device/identity`  serial, device id, model, firmware, which fields an env variable locks
 *   - `PUT /api/device/identity`  `{ deviceId?, deviceSerial? }`; `deviceSerial: null` restores the generated serial
 *
 * The change is recorded in the interception log like every other `/api` call (the inbound tap).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Container } from '../../composition/container.js';
import { BadRequestError } from '../errors.js';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body) ?
      (body as Record<string, unknown>)
    : {};
}

export function registerIdentityControlRoutes(app: FastifyInstance, container: Container): void {
  const { identity } = container;

  app.get('/api/device/identity', async () => identity.snapshot());

  app.put('/api/device/identity', async (request) => {
    const body = bodyOf(request);
    let deviceId: number | undefined;
    if (body.deviceId !== undefined) {
      const raw = body.deviceId;
      deviceId =
        typeof raw === 'number' ? raw
        : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim())
        : Number.NaN;
      if (!Number.isSafeInteger(deviceId) || deviceId <= 0) {
        throw new BadRequestError("Field 'deviceId' must be a positive integer.");
      }
    }
    if (body.deviceSerial !== undefined && body.deviceSerial !== null && typeof body.deviceSerial !== 'string') {
      throw new BadRequestError("Field 'deviceSerial' must be a string (or null to restore the generated serial).");
    }
    return identity.update({
      ...(deviceId === undefined ? {} : { deviceId }),
      ...(body.deviceSerial === undefined ? {} : { deviceSerial: body.deviceSerial }),
    });
  });
}

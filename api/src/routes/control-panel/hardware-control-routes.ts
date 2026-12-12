/**
 * Control Panel API for the mocked hardware — the emulator's own `/api/hardware`
 * surface (no `.fcgi` session, like `/api/simulate`), used to inject what real
 * hardware would sense and to inspect what the device was asked to do.
 *
 *   - `GET  /api/hardware/state`        door/GPIO/screen/buzzer/alarm/HID snapshot
 *   - `POST /api/hardware/door-sensor`  `{ door, open }` move a door sensor
 *   - `POST /api/hardware/gpio`         `{ index, value }` set an input GPIO (tamper...)
 *   - `POST /api/hardware/hid-card`     `{ csn, pac, type, bits, custom }` last HID card
 *   - `POST /api/hardware/wiegand-card` `{ card_read_value, card_read_num_bits, facility_code, ... }`
 *   - `POST /api/hardware/rfid-module`  `{ module }` mifare | ASK | HID
 *   - `POST /api/hardware/alarm`        `{ cause, user_id? }` raise an alarm
 *   - `POST /api/hardware/connection`   `{ connection_result }` what `connection_test` reports
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Container } from '../../composition/container.js';
import { optionalInt, requiredInt } from '../../services/device-hardware.js';
import type { HidCard } from '../../services/hid-reader.js';
import { BadRequestError } from '../errors.js';

/** Longest string accepted for an injected card field. */
const MAX_FIELD_LENGTH = 256;

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body) ?
      (body as Record<string, unknown>)
    : {};
}

function optionalString(input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new BadRequestError(`Field '${field}' must be a string.`);
  }
  if (value.length > MAX_FIELD_LENGTH) {
    throw new BadRequestError(`Field '${field}' must be at most ${String(MAX_FIELD_LENGTH)} characters.`);
  }
  return value;
}

export function registerHardwareControlRoutes(app: FastifyInstance, container: Container): void {
  const { hardware } = container;

  app.get('/api/hardware/state', async () => hardware.snapshot());

  app.post('/api/hardware/door-sensor', async (request) => {
    const body = bodyOf(request);
    if (typeof body.open !== 'boolean') {
      throw new BadRequestError("Field 'open' must be a boolean.");
    }
    await hardware.setDoorSensor(requiredInt(body, 'door', 1, 4), body.open);
    return hardware.snapshot();
  });

  app.post('/api/hardware/gpio', async (request) => {
    const body = bodyOf(request);
    return hardware.setGpioInput(
      requiredInt(body, 'index', 0, 1000),
      requiredInt(body, 'value', 0, 1),
    );
  });

  app.post('/api/hardware/hid-card', async (request) => {
    const body = bodyOf(request);
    const card: Partial<HidCard> = {};
    for (const field of ['csn', 'pac', 'type', 'custom'] as const) {
      const value = optionalString(body, field);
      if (value !== undefined) {
        card[field] = value;
      }
    }
    const bits = optionalInt(body, 'bits', 1, 128);
    card.bits = bits ?? 26;
    return hardware.hid.presentHidCard({ csn: 'A1B2C3D4', pac: '00123456', type: 'hid', ...card });
  });

  app.post('/api/hardware/wiegand-card', async (request) => {
    hardware.presentWiegandCard(bodyOf(request));
    return hardware.hid.lastWiegand();
  });

  app.post('/api/hardware/rfid-module', async (request) => {
    hardware.setRfidModule(bodyOf(request).module);
    return { module: hardware.rfidModuleType() };
  });

  app.post('/api/hardware/alarm', async (request) => {
    const body = bodyOf(request);
    const userId = optionalInt(body, 'user_id', 0, Number.MAX_SAFE_INTEGER);
    const result = await hardware.triggerAlarm(requiredInt(body, 'cause', 1, 12), { userId });
    return { ...result, alarm: await hardware.alarmStatus() };
  });

  app.post('/api/hardware/connection', async (request) => {
    hardware.setConnectionReachable(bodyOf(request).connection_result);
    return { connection_result: hardware.connectionReachable() };
  });
}

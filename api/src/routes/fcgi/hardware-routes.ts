/**
 * Mocked-hardware `.fcgi` routes (Phase 2, parent #107): door actions, GPIO /
 * IO / LED, buzzer and screen, remote authorization, alarm, the RFID / HID
 * module and the diagnostic tools. All are protected by the session guard.
 *
 * Handlers are thin translators over {@link DeviceHardware} and
 * {@link DiagnosticsService}; every piece of state and every rule lives there.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { Container } from '../../composition/container.js';
import { DiagnosticsError } from '../../services/diagnostics-service.js';
import { requiredInt } from '../../services/device-hardware.js';
import { HidError } from '../../services/hid-reader.js';
import { BadRequestError } from '../errors.js';

function bodyOf(request: FastifyRequest): Record<string, unknown> {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body) ?
      (body as Record<string, unknown>)
    : {};
}

/** Reader / diagnostics failures carry the message the device reports: `400`. */
export async function reported<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HidError || error instanceof DiagnosticsError) {
      throw new BadRequestError(error.message);
    }
    throw error;
  }
}

export function registerHardwareRoutes(
  app: FastifyInstance,
  container: Container,
  requireSession: preHandlerHookHandler,
): void {
  const { hardware, diagnostics } = container;
  const guard = { preHandler: requireSession };
  const json = (reply: FastifyReply): void => {
    reply.type('application/json');
  };
  const text = (reply: FastifyReply): void => {
    reply.type('text/plain; charset=utf-8');
  };

  // --- doors ----------------------------------------------------------------

  app.post('/execute_actions.fcgi', guard, async (request, reply) => {
    const result = await hardware.executeActions(bodyOf(request).actions);
    json(reply);
    return result;
  });

  app.post('/doors_state.fcgi', guard, async (_request, reply) => {
    const state = await hardware.doorsState();
    if (state === null) {
      // Documented device error for "no relay connected" (V7/V8 wording).
      return reply.code(500).type('application/json').send({
        error: 'Fail to retrieve doors states',
        code: 1,
      });
    }
    json(reply);
    return state;
  });

  // --- GPIO / IO / LED --------------------------------------------------------

  app.post('/gpio_state.fcgi', guard, async (request, reply) => {
    const gpio = requiredInt(bodyOf(request), 'gpio', 0, 1000);
    json(reply);
    return hardware.gpioState(gpio);
  });

  app.post('/io_state.fcgi', guard, async (_request, reply) => {
    json(reply);
    return hardware.ioState();
  });

  app.post('/led_rgb_refresh.fcgi', guard, async (_request, reply) => {
    hardware.ledRefresh();
    json(reply);
    return {};
  });

  // --- buzzer / screen / remote authorization -----------------------------------

  app.post('/buzzer_buzz.fcgi', guard, async (request, reply) => {
    hardware.buzz(bodyOf(request));
    json(reply);
    return {};
  });

  app.post('/message_to_screen.fcgi', guard, async (request, reply) => {
    hardware.showMessage(bodyOf(request));
    json(reply);
    return {};
  });

  app.post('/remote_user_authorization.fcgi', guard, async (request, reply) => {
    await hardware.remoteUserAuthorization(bodyOf(request));
    json(reply);
    return {};
  });

  // --- alarm ------------------------------------------------------------------

  // The docs give `stop` a default of true yet show a parameterless call as a
  // status query: without `stop` the alarm is only read; `stop: true` silences it.
  app.post('/alarm_status.fcgi', guard, async (request, reply) => {
    const { stop } = bodyOf(request);
    json(reply);
    if (stop !== undefined && typeof stop !== 'boolean') {
      throw new BadRequestError("Field 'stop' must be a boolean.");
    }
    if (stop === true) {
      await hardware.stopAlarm();
      return {};
    }
    return hardware.alarmStatus();
  });

  // --- RFID / HID ---------------------------------------------------------------

  app.get('/device_rfid_module.fcgi', guard, async (_request, reply) => {
    json(reply);
    return { module: hardware.rfidModuleType() };
  });

  app.get('/get_hid_last_card.fcgi', guard, async (_request, reply) => {
    json(reply);
    return hardware.hid.lastHidCard();
  });

  app.get('/get_wiegand_card_read.fcgi', guard, async (_request, reply) => {
    json(reply);
    return hardware.hid.lastWiegand();
  });

  app.post('/hid_inject_default_kek.fcgi', guard, async (request, reply) => {
    await reported(() => {
      hardware.hid.injectDefaultKek(bodyOf(request) as { key: unknown });
    });
    json(reply);
    return { success: true };
  });

  app.post('/hid_inject_custom_kek.fcgi', guard, async (request, reply) => {
    await reported(() => {
      hardware.hid.injectKey('KEK', bodyOf(request) as { key: unknown });
    });
    json(reply);
    return { success: true };
  });

  app.post('/hid_inject_media_key.fcgi', guard, async (request, reply) => {
    await reported(() => {
      hardware.hid.injectKey('MEDIA', bodyOf(request) as { key: unknown });
    });
    json(reply);
    return { success: true };
  });

  app.post('/hid_get_key_info.fcgi', guard, async (request, reply) => {
    const info = await reported(() => hardware.hid.keyInfo(bodyOf(request).target_ref));
    json(reply);
    return info;
  });

  app.post('/hid_set_oid.fcgi', guard, async (request, reply) => {
    const { oid, value } = bodyOf(request);
    await reported(() => {
      hardware.hid.setOid(oid, value);
    });
    json(reply);
    return { success: true };
  });

  app.post('/hid_get_oid.fcgi', guard, async (request, reply) => {
    const value = await reported(() => hardware.hid.getOid(bodyOf(request).oid));
    json(reply);
    return { value };
  });

  // `start: true` resets to factory settings; a raw `.orco` body (octet-stream)
  // restores a file. Either begins the reset; calling without `start` polls it.
  app.post('/hid_reset_config.fcgi', guard, async (request, reply) => {
    const body = request.body;
    const restoring = typeof body === 'string' ? body.length > 0 : Buffer.isBuffer(body);
    const start = restoring || bodyOf(request).start === true;
    const status = await reported(() => hardware.hid.resetConfig(start));
    json(reply);
    return status;
  });

  // --- diagnostics --------------------------------------------------------------

  app.get('/connection_test.fcgi', guard, async (_request, reply) => {
    json(reply);
    return diagnostics.connectionTest();
  });

  app.post('/ping_test.fcgi', guard, async (request, reply) => {
    json(reply);
    return diagnostics.pingTest(bodyOf(request));
  });

  app.post('/nslookup_test.fcgi', guard, async (request, reply) => {
    json(reply);
    return diagnostics.nslookupTest(bodyOf(request));
  });

  app.get('/get_ac_log.fcgi', guard, async (_request, reply) => {
    text(reply);
    return diagnostics.acLog();
  });

  app.get('/get_wpa_log.fcgi', guard, async (_request, reply) => {
    text(reply);
    return diagnostics.wpaLog();
  });

  app.get('/get_wpasupplicant_log.fcgi', guard, async (_request, reply) => {
    text(reply);
    return diagnostics.wpaLog();
  });

  app.get('/get_openvpn_log.fcgi', guard, async (_request, reply) => {
    const log = await reported(() => diagnostics.openvpnLog());
    text(reply);
    return log;
  });

  app.post('/check_port_availability.fcgi', guard, async (request, reply) => {
    json(reply);
    return diagnostics.checkPortAvailability(bodyOf(request));
  });
}

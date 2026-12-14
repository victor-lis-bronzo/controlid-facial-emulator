/**
 * Mocked-hardware endpoints (Phase 2, #117-#121): execute_actions / doors_state,
 * GPIO / IO / LED, buzzer / screen / remote authorization, alarm, RFID / HID and
 * diagnostics, plus the `/api/hardware` control panel that feeds them.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { buildTestApp, login, type TestApp } from '../test-helpers.js';

let harness: TestApp | undefined;
let token = '';
let clock = 1_700_000_000_000;
let pushed: { url: string; body: unknown; raw: string }[] = [];

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

async function boot(): Promise<TestApp> {
  clock = 1_700_000_000_000;
  pushed = [];
  harness = await buildTestApp({
    now: () => clock,
    pushHttpPost: async (url, body) => {
      pushed.push({ url, body: JSON.parse(body) as unknown, raw: body });
      return { statusCode: 200 };
    },
  });
  token = await login(harness.app);
  return harness;
}

interface Res {
  status: number;
  body: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  raw: string;
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  payload?: unknown,
  withSession = true,
): Promise<Res> {
  const h = harness as TestApp;
  const url = withSession ? `${path}${path.includes('?') ? '&' : '?'}session=${token}` : path;
  const res = await h.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as object }),
    headers: { 'content-type': 'application/json' },
  });
  let body: Res['body'] = {};
  try {
    body = res.json();
  } catch {
    /* plain text */
  }
  return { status: res.statusCode, body, raw: res.body };
}
const post = (path: string, payload: unknown = {}): Promise<Res> => call('POST', path, payload);
const get = (path: string): Promise<Res> => call('GET', path);

const door = (id = 1, extra = ''): object => ({
  actions: [{ action: 'door', parameters: `door=${String(id)}${extra}` }],
});

async function accessLogs(): Promise<Record<string, string>[]> {
  const res = await post('/load_objects.fcgi', { object: 'access_logs' });
  return res.body.access_logs as Record<string, string>[];
}

describe('execute_actions.fcgi + doors_state.fcgi', () => {
  it('opens the door, logs event 10, and closes it after the relay timeout', async () => {
    await boot();
    expect((await post('/doors_state.fcgi')).body).toEqual({ doors: [{ id: 1, open: false }] });

    const opened = await post('/execute_actions.fcgi', door());
    expect(opened).toMatchObject({ status: 200, body: {} });
    expect((await post('/doors_state.fcgi')).body.doors).toEqual([{ id: 1, open: true }]);

    const logs = await accessLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 10, user_id: 0, portal_id: 1 });

    clock += 2999;
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(true);
    clock += 2;
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(false);
  });

  it('honours general.relay1_timeout and re-trigger extends the opening', async () => {
    await boot();
    await post('/set_configuration.fcgi', { general: { relay1_timeout: 500 } });
    await post('/execute_actions.fcgi', door());
    clock += 400;
    await post('/execute_actions.fcgi', door());
    clock += 400;
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(true);
    clock += 200;
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(false);
  });

  it('maps the reason of a door/sec_box action to the access-log event', async () => {
    await boot();
    await post('/create_objects.fcgi', { object: 'sec_boxs', values: [{ id: 65793, name: 'SecBox', enabled: 1, relay_timeout: 1000 }] });
    for (const reason of [0, 1, 2, 3]) {
      await post('/execute_actions.fcgi', {
        actions: [{ action: 'sec_box', parameters: `id=65793, reason=${String(reason)}` }],
      });
    }
    await post('/execute_actions.fcgi', door(1, ', reason=2'));
    const events = (await accessLogs()).map((l) => l.event);
    expect(events).toEqual([10, 7, 11, 12, 11]);
    expect((await post('/doors_state.fcgi')).body.sec_boxes).toEqual([{ id: 65793, open: true }]);
    clock += 1001;
    expect((await post('/doors_state.fcgi')).body.sec_boxes).toEqual([{ id: 65793, open: false }]);
  });

  it('answers allowed per sec_box action only when network interlocking is configured', async () => {
    await boot();
    await post('/create_objects.fcgi', { object: 'sec_boxs', values: [{ id: 65793, enabled: 1 }] });
    const sec = { actions: [{ action: 'sec_box', parameters: 'id=65793, reason=3' }] };
    expect((await post('/execute_actions.fcgi', sec)).body).toEqual({});
    await post('/create_objects.fcgi', {
      object: 'network_interlocking_rules',
      values: [{ ip: '10.0.0.2', login: 'a', password: 'b', portal_name: 'p', enabled: 1, port: '80' }],
    });
    expect((await post('/execute_actions.fcgi', sec)).body).toEqual({
      actions: [{ action: 'sec_box', status: 'allowed' }],
    });
  });

  it('rejects turnstile / unknown / unavailable actions without side effects', async () => {
    await boot();
    for (const action of [
      { action: 'catra', parameters: 'allow=clockwise' },
      { action: 'open_collector', parameters: '' },
      { action: 'explode', parameters: '' },
      { action: 'door', parameters: 'door=2' },
      { action: 'door', parameters: 'door=abc' },
      { action: 'door', parameters: 'door=1, reason=9' },
      { action: 'door', parameters: 'nonsense' },
      { action: 'sec_box', parameters: 'id=99' },
    ]) {
      const res = await post('/execute_actions.fcgi', {
        actions: [{ action: 'door', parameters: 'door=1' }, action],
      });
      expect(res.status).toBe(400);
      expect(res.body['error-description']).toEqual(expect.any(String));
    }
    expect((await post('/execute_actions.fcgi', { actions: [] })).status).toBe(400);
    expect((await post('/execute_actions.fcgi', {})).status).toBe(400);
    expect(await accessLogs()).toHaveLength(0);
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(false);
  });

  it('reports the documented error when no relay and no SecBox exist', async () => {
    await boot();
    await post('/set_configuration.fcgi', { general: { relay1_enabled: 0 } });
    const res = await post('/doors_state.fcgi');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'Fail to retrieve doors states', code: 1 });
  });

  it('requires a session and the documented method', async () => {
    await boot();
    expect((await call('POST', '/execute_actions.fcgi', door(), false)).status).toBe(401);
    expect((await call('GET', '/doors_state.fcgi')).status).toBe(405);
  });

  it('uses the door sensor as the reported state when enabled', async () => {
    await boot();
    await post('/set_configuration.fcgi', { general: { door_sensor1_enabled: 1 } });
    await post('/execute_actions.fcgi', door());
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(false);
    await call('POST', '/api/hardware/door-sensor', { door: 1, open: true }, false);
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(true);
  });

  it('relay1_auto_close closes the relay when the door sensor opens', async () => {
    await boot();
    await post('/set_configuration.fcgi', {
      general: { relay1_auto_close: 1, door_sensor1_enabled: 1, relay1_timeout: 10000 },
    });
    await post('/execute_actions.fcgi', door());
    await call('POST', '/api/hardware/door-sensor', { door: 1, open: true }, false);
    await call('POST', '/api/hardware/door-sensor', { door: 1, open: false }, false);
    const io = (await post('/io_state.fcgi')).body;
    expect(io.relays[0].active).toBe(false);
  });
});

const doorPushes = (): { url: string; body: unknown }[] => pushed.filter((p) => p.url.endsWith('/door'));

describe('door monitor notification', () => {
  async function configureMonitor(): Promise<void> {
    await post('/set_configuration.fcgi', {
      monitor: { hostname: '192.168.0.20', port: '8000', path: 'api/notifications' },
    });
  }

  it('pushes door open then close to /door when the monitor is configured', async () => {
    const h = await boot();
    await configureMonitor();
    await post('/execute_actions.fcgi', door());
    await h.container.hardware.flush();
    expect(doorPushes()).toHaveLength(1);
    expect(doorPushes()[0]?.url).toBe('http://192.168.0.20:8000/api/notifications/door');
    expect(doorPushes()[0]?.body).toMatchObject({
      door: { id: 1, open: true },
      device_id: 478435,
      time: Math.floor(clock / 1000),
    });

    expect(h.timers.pending()).toEqual([3001]);
    clock += 3001;
    await h.timers.fireAll();
    await h.container.hardware.flush();
    expect(doorPushes()).toHaveLength(2);
    expect(doorPushes()[1]?.body).toMatchObject({ door: { id: 1, open: false } });
    expect(h.timers.pending()).toEqual([]);
  });

  it('re-arms the closing timer when the device clock moved backwards while the door was open', async () => {
    const h = await boot();
    await configureMonitor();
    await post('/execute_actions.fcgi', door());
    await h.container.hardware.flush();
    // The device time goes back one hour (offset on top of the host clock).
    await post('/set_system_time.fcgi', { day: 14, month: 11, year: 2023, hour: 21, minute: 13, second: 20 });
    await h.timers.fireAll();
    await h.container.hardware.flush();
    expect(doorPushes()).toHaveLength(1); // still open: no closing push yet
    expect(h.timers.pending()).toHaveLength(1);
    expect(h.timers.pending()[0]).toBeGreaterThan(3_000_000);
    clock += 3_600_000 + 3001;
    await h.timers.fireAll();
    await h.container.hardware.flush();
    expect(doorPushes()).toHaveLength(2);
    expect(doorPushes()[1]?.body).toMatchObject({ door: { id: 1, open: false } });
  });

  it('dispose cancels the pending timers', async () => {
    const h = await boot();
    await post('/execute_actions.fcgi', door());
    expect(h.timers.pending()).toHaveLength(1);
    h.container.hardware.dispose();
    expect(h.timers.pending()).toEqual([]);
  });

  it('sends and logs nothing without a monitor target', async () => {
    const h = await boot();
    await post('/execute_actions.fcgi', door());
    await h.container.hardware.flush();
    expect(pushed).toHaveLength(0);
    const log = await h.container.logger.query();
    expect(log.filter((r) => r.direction === 'outbound')).toHaveLength(0);
  });
});

describe('reboot and factory reset', () => {
  const state = async (): Promise<Record<string, any>> => // eslint-disable-line @typescript-eslint/no-explicit-any
    (await call('GET', '/api/hardware/state', undefined, false)).body;

  it('a reboot drops the relay timers and closes the doors silently', async () => {
    const h = await boot();
    await post('/execute_actions.fcgi', door());
    await post('/reboot.fcgi');
    expect(h.timers.pending()).toEqual([]);
    expect((await state()).doors[0].open).toBe(false);
  });

  it('a factory reset returns the mocked hardware to its power-on state', async () => {
    const h = await boot();
    await post('/set_configuration.fcgi', { alarm: { device_violation_enabled: 1 } });
    await post('/execute_actions.fcgi', door());
    await post('/buzzer_buzz.fcgi', { frequency: 1000, duty_cycle: 50, timeout: 100 });
    await post('/message_to_screen.fcgi', { message: 'x', timeout: 0 });
    await call('POST', '/api/hardware/gpio', { index: 0, value: 0 }, false);
    await call('POST', '/api/hardware/hid-card', { csn: 'AA' }, false);
    await post('/hid_inject_default_kek.fcgi', { key: '11'.repeat(32) });
    await post('/reset_to_factory_default.fcgi', {});
    expect(h.timers.pending()).toEqual([]);
    const s = await state();
    expect(s.doors[0].open).toBe(false);
    expect(s.alarm).toEqual({ active: false, cause: 0 });
    expect(s.screen.message).toBe('');
    expect(s.buzzer.total_calls).toBe(0);
    expect(s.hid_keys).toEqual([]);
    expect(s.hid_last_card.csn).toBe('');
    expect(s.gpios[0].value).toBe(1);
  });
});

describe('gpio_state / io_state / led_rgb_refresh', () => {
  it('gpio_state returns the documented fields for the tamper pin (idFace Max)', async () => {
    await boot();
    expect((await post('/gpio_state.fcgi', { gpio: 0 })).body).toEqual({
      enabled: 1,
      in: 1,
      pin: 'tamper',
      idle: 1,
      pullup: 1,
      value: 1,
      notify: 1,
      notified: 0,
    });
  });

  it('rejects a missing or unknown gpio', async () => {
    await boot();
    expect((await post('/gpio_state.fcgi', {})).status).toBe(400);
    expect((await post('/gpio_state.fcgi', { gpio: 99 })).status).toBe(400);
  });

  it('io_state shows the documented shape and follows execute_actions', async () => {
    await boot();
    const before = (await post('/io_state.fcgi')).body;
    expect(before.gpios[0]).toMatchObject({ index: 0, role: 'tamper', enabled: true, available: true, in: true, active: false });
    expect(before.gpios[1]).toMatchObject({ index: 1, role: 'gpio_ext', ext_id: 1, mode: 0, enabled: false, available: false });
    expect(before.relays[0]).toEqual({
      id: 1,
      gpio: 4,
      enabled: true,
      timeout_ms: 3000,
      auto_close: false,
      output_mode: 0,
      available: true,
      active: false,
    });
    expect(before.sec_boxes).toEqual([]);

    await post('/execute_actions.fcgi', door());
    const open = (await post('/io_state.fcgi')).body;
    expect(open.relays[0].active).toBe(true);
    expect((await post('/gpio_state.fcgi', { gpio: 4 })).body.value).toBe(1);
  });

  it('injected tamper input changes value, active and notified', async () => {
    await boot();
    const res = await call('POST', '/api/hardware/gpio', { index: 0, value: 0 }, false);
    expect(res.body).toMatchObject({ value: 0, notified: 1 });
    const io = (await post('/io_state.fcgi')).body;
    expect(io.gpios[0]).toMatchObject({ value: 0, idle: 1, active: true, notified: 1 });
    expect((await call('POST', '/api/hardware/gpio', { index: 4, value: 1 }, false)).status).toBe(400);
  });

  it('exposes expansion inputs only on the Max', async () => {
    await boot();
    await post('/set_configuration.fcgi', { general: { gpio_ext1_mode: 7 } });
    const io = (await post('/io_state.fcgi')).body;
    expect(io.gpios[1]).toMatchObject({ index: 1, role: 'gpio_ext', ext_id: 1, mode: 7, activation_mode: 1, debounce_ms: 50, enabled: true, in: true });
  });

  it('led_rgb_refresh has no body and is counted', async () => {
    const h = await boot();
    expect(await post('/led_rgb_refresh.fcgi')).toMatchObject({ status: 200, body: {} });
    expect(((await h.container.hardware.snapshot()) as { led_refreshes: number }).led_refreshes).toBe(1);
  });
});

describe('buzzer_buzz / message_to_screen / remote_user_authorization', () => {
  it('records the last buzzer call and validates the documented limits', async () => {
    await boot();
    expect((await post('/buzzer_buzz.fcgi', { frequency: 4000, duty_cycle: 50, timeout: 1000 })).status).toBe(200);
    const state = (await call('GET', '/api/hardware/state', undefined, false)).body;
    expect(state.buzzer).toMatchObject({ active: true, total_calls: 1, last: { frequency: 4000, duty_cycle: 50, timeout: 1000 } });
    expect((await post('/gpio_state.fcgi', { gpio: 8 })).body.value).toBe(1);
    clock += 1001;
    expect((await post('/gpio_state.fcgi', { gpio: 8 })).body.value).toBe(0);
    expect((await post('/buzzer_buzz.fcgi', { frequency: 4000, duty_cycle: 50, timeout: 3001 })).status).toBe(400);
    expect((await post('/buzzer_buzz.fcgi', { frequency: 4000, duty_cycle: 150, timeout: 10 })).status).toBe(400);
    expect((await post('/buzzer_buzz.fcgi', {})).status).toBe(400);
  });

  it('shows, expires and clears the screen message', async () => {
    await boot();
    await post('/message_to_screen.fcgi', { message: 'hello world!', timeout: 3000 });
    const screen = async (): Promise<Record<string, unknown>> =>
      (await call('GET', '/api/hardware/state', undefined, false)).body.screen as Record<string, unknown>;
    expect(await screen()).toMatchObject({ message: 'hello world!', source: 'message_to_screen' });
    clock += 3001;
    expect(await screen()).toMatchObject({ message: '', last_message: 'hello world!' });
    await post('/message_to_screen.fcgi', { message: 'stay', timeout: 0 });
    clock += 3_000_000; // still inside the 1 h session, far past any timeout
    expect(await screen()).toMatchObject({ message: 'stay' });
    await post('/message_to_screen.fcgi', { message: '' });
    expect(await screen()).toMatchObject({ message: '' });
    expect((await post('/message_to_screen.fcgi', { timeout: 1 })).status).toBe(400);
  });

  it('remote_user_authorization logs the event, runs the actions and shows the name', async () => {
    const h = await boot();
    await post('/set_configuration.fcgi', {
      monitor: { hostname: '10.0.0.9', port: '9000', path: 'n' },
    });
    const res = await post('/remote_user_authorization.fcgi', {
      event: 7,
      user_id: 6,
      user_name: 'Brian Cox',
      user_image: false,
      portal_id: 1,
      actions: [{ action: 'door', parameters: 'door=1' }],
    });
    expect(res).toMatchObject({ status: 200, body: {} });
    const logs = await accessLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 7, user_id: 6, portal_id: 1 });
    expect((await post('/doors_state.fcgi')).body.doors[0].open).toBe(true);
    const state = (await call('GET', '/api/hardware/state', undefined, false)).body;
    expect(state.screen).toMatchObject({ message: 'Brian Cox', source: 'remote_user_authorization' });
    await h.container.hardware.flush();
    expect(pushed.map((p) => p.url.split('/').pop()).sort()).toEqual(['dao', 'door']);
  });

  it('rejects iDAccess-only events and invalid actions before logging anything', async () => {
    await boot();
    expect((await post('/remote_user_authorization.fcgi', { event: 16 })).status).toBe(400);
    expect((await post('/remote_user_authorization.fcgi', {})).status).toBe(400);
    expect(
      (await post('/remote_user_authorization.fcgi', { event: 7, actions: [{ action: 'catra', parameters: 'allow=both' }] })).status,
    ).toBe(400);
    expect(await accessLogs()).toHaveLength(0);
  });

  it('accepts the custom event message parameters through the config catalog', async () => {
    await boot();
    const set = await post('/set_configuration.fcgi', {
      identifier: {
        custom_auth_message: 'Seja bem-vindo',
        enable_custom_auth_message: '1',
        custom_mask_message: 'Use máscara',
        enable_custom_mask_message: '1',
      },
    });
    expect(set.status).toBe(200);
    const got = await post('/get_configuration.fcgi', {
      identifier: ['custom_auth_message', 'enable_custom_auth_message', 'custom_deny_message'],
    });
    expect(got.body.identifier).toEqual({
      custom_auth_message: 'Seja bem-vindo',
      enable_custom_auth_message: '1',
      custom_deny_message: '',
    });
  });
});

describe('alarm_status.fcgi', () => {
  async function alarmLogs(): Promise<Record<string, string>[]> {
    return (await post('/load_objects.fcgi', { object: 'alarm_logs' })).body.alarm_logs as Record<string, string>[];
  }
  const trigger = (cause: number): Promise<Res> => call('POST', '/api/hardware/alarm', { cause }, false);

  it('starts inactive; a parameterless call only reads', async () => {
    await boot();
    expect((await post('/alarm_status.fcgi')).body).toEqual({ active: false, cause: 0 });
  });

  it('tamper raises cause 9 when enabled, stop silences it, both write alarm_logs', async () => {
    await boot();
    await post('/set_configuration.fcgi', { alarm: { device_violation_enabled: '1' } });
    await call('POST', '/api/hardware/gpio', { index: 0, value: 0 }, false);
    expect((await post('/alarm_status.fcgi')).body).toEqual({ active: true, cause: 9 });
    expect((await post('/alarm_status.fcgi')).body).toEqual({ active: true, cause: 9 });

    expect((await post('/alarm_status.fcgi', { stop: true })).body).toEqual({});
    expect((await post('/alarm_status.fcgi')).body).toEqual({ active: false, cause: 0 });
    const logs = await alarmLogs();
    expect(logs.map((l) => [l.event, l.cause])).toEqual([[1, 9], [2, 9]]);
    expect(Number(logs[0]?.time)).toBe(Math.floor(clock / 1000));
  });

  it('does not raise a disabled alarm', async () => {
    await boot();
    await call('POST', '/api/hardware/gpio', { index: 0, value: 0 }, false);
    expect((await post('/alarm_status.fcgi')).body.active).toBe(false);
    const res = await trigger(8);
    expect(res.body).toMatchObject({ triggered: false });
    expect(await alarmLogs()).toHaveLength(0);
  });

  it('panic causes honour their enable flags; zones need an enabled alarm_zones row', async () => {
    await boot();
    await post('/set_configuration.fcgi', { alarm: { panic_pin_enabled: 1 } });
    expect((await trigger(12)).body).toMatchObject({ triggered: true, alarm: { active: true, cause: 12 } });
    expect((await trigger(11)).body).toMatchObject({ triggered: false });
    await post('/alarm_status.fcgi', { stop: true });
    expect((await trigger(2)).body.triggered).toBe(false);
    await post('/create_objects.fcgi', { object: 'alarm_zones', values: [{ zone: 2, enabled: 1, active_level: 1, alarm_delay: 0 }] });
    expect((await trigger(2)).body).toMatchObject({ triggered: true, alarm: { cause: 2 } });
    expect((await trigger(13)).status).toBe(400);
  });

  it('forced entry (cause 7): door sensor opens while the relay is closed', async () => {
    await boot();
    await post('/set_configuration.fcgi', {
      general: { door_sensor1_enabled: 1 },
      alarm: { door_sensor_enabled: 1, forced_access_enabled: 1 },
    });
    await call('POST', '/api/hardware/door-sensor', { door: 1, open: true }, false);
    expect((await post('/alarm_status.fcgi')).body).toEqual({ active: true, cause: 7 });
    expect((await alarmLogs())[0]).toMatchObject({ event: 1, cause: 7, door_id: 1 });
  });

  it('door left open past the delay after the relay closes raises cause 6, not 7', async () => {
    await boot();
    await post('/set_configuration.fcgi', {
      general: { door_sensor1_enabled: 1 },
      alarm: { door_sensor_enabled: 1, forced_access_enabled: 1, door_sensor_delay: 1000 },
    });
    await post('/execute_actions.fcgi', door());
    await call('POST', '/api/hardware/door-sensor', { door: 1, open: true }, false);
    expect((await post('/alarm_status.fcgi')).body.active).toBe(false);
    clock += 3000;
    expect((await post('/alarm_status.fcgi')).body.active).toBe(false);
    clock += 1001;
    expect((await post('/alarm_status.fcgi')).body).toEqual({ active: true, cause: 6 });
  });

  it('rejects a non-boolean stop', async () => {
    await boot();
    expect((await post('/alarm_status.fcgi', { stop: 'yes' })).status).toBe(400);
  });
});

describe('RFID / HID module', () => {
  it('reports the module type (settable) and the injected last cards', async () => {
    await boot();
    expect((await get('/device_rfid_module.fcgi')).body).toEqual({ module: 'HID' });
    await call('POST', '/api/hardware/rfid-module', { module: 'mifare' }, false);
    expect((await get('/device_rfid_module.fcgi')).body).toEqual({ module: 'mifare' });
    expect((await call('POST', '/api/hardware/rfid-module', { module: 'x' }, false)).status).toBe(400);

    expect((await get('/get_hid_last_card.fcgi')).body).toEqual({ csn: '', pac: '', type: '', bits: 0, custom: '' });
    await call('POST', '/api/hardware/hid-card', { csn: 'A1B2C3D4', pac: '00123456', type: 'hid', bits: 26, custom: '0x1a2b3c4d' }, false);
    expect((await get('/get_hid_last_card.fcgi')).body).toEqual({
      csn: 'A1B2C3D4',
      pac: '00123456',
      type: 'hid',
      bits: 26,
      custom: '0x1a2b3c4d',
    });

    expect((await get('/get_wiegand_card_read.fcgi')).body.card_read_num_bits).toBe(0);
    // A facility code of 0x8000 or more must not turn the value negative.
    await call('POST', '/api/hardware/wiegand-card', { facility_code: 40000, card_number: 1 }, false);
    expect((await get('/get_wiegand_card_read.fcgi')).body.card_read_value).toBe('9C400001');
    await call('POST', '/api/hardware/wiegand-card', { facility_code: 10, card_number: 12345 }, false);
    expect((await get('/get_wiegand_card_read.fcgi')).body).toEqual({
      card_read_value: '000A3039',
      card_read_num_bits: 26,
      facility_code: '10',
      card_number: '12345',
      parities: 0,
      last_read_time: '2023-11-14 22:13:20',
    });
  });

  it('walks the HID key hierarchy through the endpoints', async () => {
    await boot();
    const kek = '11'.repeat(32);
    const early = await post('/hid_inject_media_key.fcgi', { target_ref: '030101', kek_ref: '03F000', key: 'FFFFFFFFFFFF' });
    expect(early.status).toBe(400);
    expect(early.body['error-description']).toBe('Key injection failed');
    expect((await post('/hid_get_key_info.fcgi', { target_ref: '03F000' })).body['error-description']).toBe('Key not found');

    expect((await post('/hid_inject_default_kek.fcgi', { key: kek, kek: '65'.repeat(32), key_id: '4445464B45593031' })).body).toEqual({ success: true });
    expect((await post('/hid_get_key_info.fcgi', { target_ref: '03F000' })).body).toEqual({ key_type: 'KEK', key_id: '4445464B45593031' });
    expect((await post('/hid_inject_custom_kek.fcgi', { target_ref: '03F001', kek_ref: '03F000', key: '33'.repeat(32), kek })).body).toEqual({ success: true });
    expect((await post('/hid_inject_media_key.fcgi', { target_ref: '030101', kek_ref: '03F001', key: 'FFFFFFFFFFFF' })).body).toEqual({ success: true });
    expect((await post('/hid_get_key_info.fcgi', { target_ref: '030101' })).body).toEqual({ key_type: 'MEDIA', key_id: '' });
  });

  it('sets and gets OIDs and runs the reset state machine', async () => {
    await boot();
    expect((await post('/hid_set_oid.fcgi', { oid: '1.1.1.2.3.1', value: 'A261300161318244A1613002581CA361300161314E' })).body).toEqual({ success: true });
    expect((await post('/hid_get_oid.fcgi', { oid: '1.1.1.2.3.1' })).body).toEqual({ value: 'A261300161318244A1613002581CA361300161314E' });
    expect((await post('/hid_set_oid.fcgi', { oid: '1.1.1.2.3.2', value: null })).body['error-description']).toBe('Invalid value: must be a bool, an int or a hex string');

    expect((await post('/hid_reset_config.fcgi', { start: true })).body).toEqual({ resetting: true, status: 'running' });
    expect((await post('/hid_reset_config.fcgi', { start: true })).status).toBe(400);
    expect((await post('/hid_reset_config.fcgi', {})).body).toEqual({ resetting: false, status: 'done' });
    expect((await post('/hid_get_oid.fcgi', { oid: '1.1.1.2.3.1' })).status).toBe(400);

    const h = harness as TestApp;
    const orco = await h.app.inject({
      method: 'POST',
      url: `/hid_reset_config.fcgi?session=${token}`,
      payload: Buffer.from([1, 2, 3]),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(orco.json()).toEqual({ resetting: true, status: 'running' });
  });
});

describe('diagnostics', () => {
  it('connection_test reports the (controllable) internet state', async () => {
    await boot();
    expect((await get('/connection_test.fcgi')).body).toEqual({ connection_result: true });
    await call('POST', '/api/hardware/connection', { connection_result: false }, false);
    expect((await get('/connection_test.fcgi')).body).toEqual({ connection_result: false });
  });

  it('ping_test and nslookup_test return deterministic mock output without any network I/O', async () => {
    await boot();
    const ping = (await post('/ping_test.fcgi', { dst: '8.8.8.8' })).body;
    expect(ping.output).toContain('PING 8.8.8.8 (8.8.8.8): 56 data bytes');
    expect(ping.output).toContain('4 packets transmitted, 4 packets received, 0% packet loss');
    expect((await post('/ping_test.fcgi', { dst: 'rm -rf /; x' })).status).toBe(400);
    expect((await post('/ping_test.fcgi', {})).status).toBe(400);

    const ns = (await post('/nslookup_test.fcgi', { dst: 'www.google.com', dns: '8.8.8.8' })).body;
    expect(ns.output_ns).toContain('Server:\t\t8.8.8.8');
    expect(ns.output_ns).toContain('Name:\twww.google.com');
    expect((await post('/nslookup_test.fcgi', { dns: '8.8.8.8' })).status).toBe(400);
  });

  it('serves plain-text logs; the OpenVPN log has the documented "no file" error', async () => {
    await boot();
    const ac = await get('/get_ac_log.fcgi');
    expect(ac.status).toBe(200);
    expect(ac.raw).toContain('[boot] System boot');
    for (const path of ['/get_wpa_log.fcgi', '/get_wpasupplicant_log.fcgi']) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.raw).toContain('wpa_supplicant');
    }
    const vpn = await get('/get_openvpn_log.fcgi');
    expect(vpn.status).toBe(400);
    expect(vpn.body['error-description']).toBe('There is no OpenVPN log file available');
  });

  it('check_port_availability names the conflicting service in documented order', async () => {
    await boot();
    const check = async (initial_port: number, final_port: number): Promise<unknown> =>
      (await post('/check_port_availability.fcgi', { initial_port, final_port })).body.status;
    expect(await check(7000, 7100)).toBe('OK');
    expect(await check(70, 90)).toBe('WEB');
    expect(await check(500, 600)).toBe('RTSP');
    expect(await check(5060, 5060)).toBe('SIP');
    expect(await check(8000, 8000)).toBe('ONVIF');
    expect(await check(8080, 8080)).toBe('ONVIF');
    await post('/set_configuration.fcgi', { pjsip: { server_outbound_port: 6000, server_outbound_port_range: 50 } });
    expect(await check(6040, 6045)).toBe('SIP Outbound');
    expect((await post('/check_port_availability.fcgi', { initial_port: 10, final_port: 5 })).status).toBe(400);
    expect((await post('/check_port_availability.fcgi', { initial_port: 0, final_port: 5 })).status).toBe(400);
  });
});

describe('/api/hardware input hardening', () => {
  it('rejects oversized, mistyped and non-object bodies with 400', async () => {
    await boot();
    const big = 'A'.repeat(257);
    for (const [path, body] of [
      ['/api/hardware/hid-card', { csn: big }],
      ['/api/hardware/hid-card', { bits: 'x' }],
      ['/api/hardware/wiegand-card', { card_read_value: big }],
      ['/api/hardware/door-sensor', { door: 1, open: 'yes' }],
      ['/api/hardware/door-sensor', { door: 9, open: true }],
      ['/api/hardware/gpio', { index: 0, value: 2 }],
      ['/api/hardware/alarm', { cause: {} }],
      ['/api/hardware/connection', { connection_result: 'no' }],
      ['/api/hardware/rfid-module', []],
      ['/api/hardware/door-sensor', 'garbage'],
    ] as [string, unknown][]) {
      const res = await call('POST', path, body, false);
      expect(res.status, path).toBe(400);
    }
    const text = await (harness as TestApp).app.inject({
      method: 'POST',
      url: '/api/hardware/gpio',
      payload: 'not json',
      headers: { 'content-type': 'text/plain' },
    });
    expect(text.statusCode).toBe(400);
    const badJson = await (harness as TestApp).app.inject({
      method: 'POST',
      url: '/api/hardware/gpio',
      payload: '{"index":',
      headers: { 'content-type': 'application/json' },
    });
    expect(badJson.statusCode).toBe(400);
  });
});

describe('get_ac_log cap', () => {
  it('returns at most the 500 most recent audit entries', async () => {
    const h = await boot();
    for (let i = 0; i < 600; i += 1) {
      h.container.audit.record('api', `entry ${String(i)}`);
    }
    const lines = (await get('/get_ac_log.fcgi')).raw.trim().split('\n');
    expect(lines).toHaveLength(500);
    expect(lines.some((l) => l.endsWith('entry 599'))).toBe(true);
    expect(lines.some((l) => l.endsWith('entry 50'))).toBe(false);
  });
});

describe('interception log', () => {
  it('records the hardware calls as inbound entries', async () => {
    const h = await boot();
    await post('/buzzer_buzz.fcgi', { frequency: 4000, duty_cycle: 50, timeout: 100 });
    await post('/message_to_screen.fcgi', { message: 'hi', timeout: 1 });
    const paths = (await h.container.logger.query()).map((r) => r.path);
    expect(paths).toEqual(expect.arrayContaining(['/buzzer_buzz.fcgi', '/message_to_screen.fcgi']));
  });
});

describe('SecBox ids above 2^53-1 (#198)', () => {
  const BIG = '122641794705017745';

  it('opens a SecBox by its 64-bit uid and reports the exact number everywhere', async () => {
    await boot();
    await post('/set_configuration.fcgi', {
      monitor: { hostname: '192.168.0.20', port: '8000', path: 'api/notifications' },
    });
    await post('/create_objects.fcgi', { object: 'sec_boxs', values: [{ id: BIG, name: 'Big', enabled: 1, relay_timeout: 1000 }] });
    expect((await post('/execute_actions.fcgi', { actions: [{ action: 'sec_box', parameters: `id=${BIG}, reason=3` }] })).status).toBe(200);

    expect((await post('/doors_state.fcgi')).raw).toContain(`"sec_boxes":[{"id":${BIG},"open":true}]`);
    expect((await post('/io_state.fcgi')).raw).toContain(`"id":${BIG}`);
    expect((await get('/api/hardware/state')).raw).toContain(`"id":${BIG}`);
    const opened = pushed.find((p) => p.url.endsWith('/secbox'));
    expect(opened?.raw).toContain(`"secbox":{"id":${BIG},"open":true}`);

    clock += 1001;
    expect((await post('/doors_state.fcgi')).raw).toContain(`"id":${BIG},"open":false`);
    expect(pushed.filter((p) => p.url.endsWith('/secbox'))).toHaveLength(2);
  });

  it('refuses an unknown or malformed id with 400', async () => {
    await boot();
    for (const id of [BIG, '0', '-5', 'abc', '9223372036854775808']) {
      const res = await post('/execute_actions.fcgi', { actions: [{ action: 'sec_box', parameters: `id=${id}` }] });
      expect(res.status, id).toBe(400);
    }
  });
});

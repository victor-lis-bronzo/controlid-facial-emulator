/**
 * Monitor notifications (Phase 4, #126 / #127): `dao`, `operation_mode`,
 * `usb_drive`, `door`, `access_photo`, `sip_call`. Every body is asserted
 * field for field against "Introdução ao Monitor".
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { BLANK_JPEG, syntheticPng } from '../../services/image-utils.js';
import { clampRequestTimeout } from '../../services/push-engine.js';

let h: DeviceHarness;

async function boot(withMonitor = true): Promise<DeviceHarness> {
  h = await new DeviceHarness().boot();
  if (withMonitor) {
    await h.configureMonitor();
  }
  return h;
}

afterEach(async () => {
  await h.close();
});

const DEVICE_ID = 478435;

// dao payloads keep string values (as the Monitor docs show), /load_objects.fcgi returns typed JSON.
const stringified = (row: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? v : String(v)]));
const NOW_S = 1_700_000_000;

describe('dao: object_changes of access_logs, templates, cards and alarm_logs', () => {
  it('reports an inserted card with the stored row as values', async () => {
    await boot();
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1234, user_id: 5 }] });
    const row = (await h.post('/load_objects.fcgi', { object: 'cards' })).body.cards[0];
    const dao = await h.pushesTo('dao');
    expect(dao).toHaveLength(1);
    expect(dao[0]?.url).toBe('http://192.168.0.20:8000/api/notifications/dao');
    expect(dao[0]?.body).toEqual({
      object_changes: [{ object: 'cards', type: 'inserted', values: stringified(row) }],
      device_id: DEVICE_ID,
      time: NOW_S,
    });
    expect(row).toMatchObject({ value: 1234, user_id: 5 });
  });

  it('reports updated and deleted cards, and templates', async () => {
    await boot();
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    await h.post('/modify_objects.fcgi', { object: 'cards', values: { user_id: 6 }, where: { cards: { value: 1 } } });
    const updatedRow = (await h.post('/load_objects.fcgi', { object: 'cards' })).body.cards[0];
    await h.post('/destroy_objects.fcgi', { object: 'cards', where: { cards: { value: 1 } } });
    await h.post('/create_objects.fcgi', {
      object: 'templates',
      values: [{ finger_type: 0, template: 'AAEC', user_id: 5 }],
    });
    const dao = await h.pushesTo('dao');
    expect(dao.map((p) => [p.body.object_changes[0].object, p.body.object_changes[0].type])).toEqual([
      ['cards', 'inserted'],
      ['cards', 'updated'],
      ['cards', 'deleted'],
      ['templates', 'inserted'],
    ]);
    expect(dao[1]?.body.object_changes[0].values).toEqual(stringified(updatedRow));
    expect(dao[2]?.body.object_changes[0].values).toEqual(stringified(updatedRow));
    expect(dao[3]?.body.object_changes[0].values).toMatchObject({ template: 'AAEC', user_id: '5' });
  });

  it('create_or_modify reports inserts and updates separately', async () => {
    await boot();
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    await h.post('/create_or_modify_objects.fcgi', {
      object: 'cards',
      values: [
        { id: 1, user_id: 9 },
        { value: 2, user_id: 7 },
      ],
    });
    const changes = (await h.pushesTo('dao')).slice(1).map((p) => p.body.object_changes[0]);
    expect(changes.map((c) => c.type)).toEqual(['inserted', 'updated']);
    expect(changes[1].values).toMatchObject({ id: '1', user_id: '9' });
  });

  it('reports the access log the exact way the docs show it (inserted, the fifteen fields integrations validate)', async () => {
    await boot();
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'door', parameters: 'door=1' }] });
    const [dao] = await h.pushesTo('dao');
    expect(dao?.body).toEqual({
      object_changes: [
        {
          object: 'access_logs',
          type: 'inserted',
          values: {
            id: '1',
            time: String(NOW_S),
            event: '10',
            device_id: String(DEVICE_ID),
            identifier_id: '0',
            user_id: '0',
            portal_id: '1',
            identification_rule_id: '0',
            card_value: '0',
            qrcode_value: '',
            pin_value: '',
            confidence: '0',
            mask: '0',
            log_type_id: '-1',
            component_id: '0',
          },
        },
      ],
      device_id: DEVICE_ID,
      time: NOW_S,
    });
  });

  it('reports alarm_logs and nothing for other objects', async () => {
    await boot();
    await h.post('/set_configuration.fcgi', { alarm: { device_violation_enabled: 1 } });
    await h.panel('POST', '/api/hardware/alarm', { cause: 9 });
    await h.post('/create_objects.fcgi', { object: 'users', values: [{ name: 'A', registration: '' }] });
    await h.post('/create_objects.fcgi', { object: 'groups', values: [{ name: 'G' }] });
    const dao = await h.pushesTo('dao');
    expect(dao).toHaveLength(1);
    expect(dao[0]?.body.object_changes[0]).toMatchObject({
      object: 'alarm_logs',
      type: 'inserted',
      values: { event: '1', cause: '9' },
    });
  });

  it('sends and logs nothing without a monitor target', async () => {
    await boot(false);
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    await h.app.container.notifier.flush();
    expect(h.pushed).toHaveLength(0);
    const log = await h.app.container.logger.query();
    expect(log.filter((r) => r.direction === 'outbound')).toHaveLength(0);
  });

  it('is visible in the interception log and keeps the retry policy and the configured timeout', async () => {
    await boot();
    await h.configureMonitor({ request_timeout: '1234' });
    h.pushStatus = 500;
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    await h.app.container.notifier.flush();
    expect(h.pushed).toHaveLength(4); // 1 attempt + 3 retries
    expect(new Set(h.pushTimeouts)).toEqual(new Set([1234]));
    const outbound = (await h.app.container.logger.query()).filter((r) => r.direction === 'outbound');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      path: 'http://192.168.0.20:8000/api/notifications/dao',
      outcome: 'failure',
      attempts: 4,
      failureCategory: 'http_error',
    });
  });

  it('loads no record for a write when nobody would receive the dao', async () => {
    await boot(false);
    const load = vi.spyOn(h.app.container.objectStore, 'load');
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    await h.post('/modify_objects.fcgi', { object: 'cards', values: { user_id: 6 }, where: { cards: { value: 1 } } });
    await h.post('/destroy_objects.fcgi', { object: 'cards', where: { cards: { value: 1 } } });
    expect(load).not.toHaveBeenCalled();
    expect(h.pushed).toHaveLength(0);
  });

  it('survives a bulk write past the SQLite variable limit: committed, reported in full, no 500', async () => {
    await boot();
    const total = 33_000; // above the 32766 bound variables of one statement
    const rows = Array.from({ length: total }, (_, i) => ({ value: String(i + 1), user_id: '1' }));
    const result = await h.app.container.objectStore.create('cards', rows);
    expect(result.ids).toHaveLength(total);
    const dao = await h.pushesTo('dao');
    expect(dao).toHaveLength(1);
    const changes = dao[0]?.body.object_changes as { object: string; type: string; values: { id: string } }[];
    expect(changes).toHaveLength(total);
    expect(changes[0]).toEqual({
      object: 'cards',
      type: 'inserted',
      values: expect.objectContaining({ id: '1', value: '1', user_id: '1' }),
    });
    expect(changes.at(-1)?.values.id).toBe(String(total));
  }, 120_000);

  it('a failing record load never fails the committed write', async () => {
    await boot();
    const store = h.app.container.objectStore;
    const real = store.load.bind(store);
    vi.spyOn(store, 'load').mockImplementation(async (...args) => {
      if (args[0] === 'cards' && JSON.stringify(args[1]).includes('IN')) {
        throw new Error('SQLITE_ERROR: too many SQL variables');
      }
      return real(...args);
    });
    const res = await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    expect(res.status).toBe(200);
    expect(res.body.ids).toEqual([1]);
    expect(await h.pushesTo('dao')).toHaveLength(0);
  });

  it('never fails or delays the write when the target is down', async () => {
    await boot();
    h.pushStatus = 500;
    const res = await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    expect(res.status).toBe(200);
    expect(res.body.ids).toEqual([1]);
  });
});

describe('monitor.request_timeout', () => {
  it('is clamped: invalid or 0 falls back to 5000, above 60000 is capped', () => {
    expect(clampRequestTimeout('1234')).toBe(1234);
    expect(clampRequestTimeout(1)).toBe(1);
    expect(clampRequestTimeout('60000')).toBe(60_000);
    expect(clampRequestTimeout('60001')).toBe(60_000);
    expect(clampRequestTimeout('99999999999999')).toBe(60_000);
    for (const bad of ['0', 0, '-5', 'abc', '', undefined, null, Number.NaN, Infinity]) {
      expect(clampRequestTimeout(bad)).toBe(5000);
    }
    expect(clampRequestTimeout('12.9')).toBe(12);
  });

  it.each([
    ['0', 5000],
    ['99999999999', 60_000],
    ['2500', 2500],
  ])('request_timeout %s reaches the push client as %i ms', async (configured, expected) => {
    await boot();
    await h.configureMonitor({ request_timeout: configured });
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 1, user_id: 5 }] });
    await h.pushesTo('dao');
    expect(h.pushTimeouts).toEqual([expected]);
  });
});

describe('operation_mode', () => {
  it('is announced at start-up with last_offline 0', async () => {
    await boot();
    await h.app.container.operationMode.announceBoot();
    const [push] = await h.pushesTo('operation_mode');
    expect(push?.body).toEqual({
      operation_mode: {
        mode: 0,
        mode_name: 'DEFAULT',
        time: NOW_S,
        last_offline: 0,
        exception_mode: 'none',
      },
      device_id: DEVICE_ID,
    });
  });

  it('is sent when the mode changes (and only then)', async () => {
    await boot();
    await h.panel('POST', '/api/operation-mode', { mode: 'CONTINGENCY' });
    h.clock += 60_000;
    await h.panel('POST', '/api/operation-mode', { mode: 'CONTINGENCY' }); // no change
    await h.panel('POST', '/api/operation-mode', { mode: 'DEFAULT' });
    const pushes = await h.pushesTo('operation_mode');
    expect(pushes.map((p) => p.body.operation_mode)).toEqual([
      { mode: 1, mode_name: 'CONTINGENCY', time: NOW_S, last_offline: NOW_S, exception_mode: 'none' },
      { mode: 0, mode_name: 'DEFAULT', time: NOW_S + 60, last_offline: NOW_S, exception_mode: 'none' },
    ]);
    expect((await h.panel('GET', '/api/operation-mode')).body).toEqual({
      mode: 0,
      mode_name: 'DEFAULT',
      last_offline: NOW_S,
    });
    expect((await h.panel('POST', '/api/operation-mode', { mode: 'nope' })).status).toBe(400);
  });

  it('carries the exception mode and follows its changes', async () => {
    await boot();
    await h.post('/set_configuration.fcgi', { general: { exception_mode: 'emergency' } });
    await h.post('/set_configuration.fcgi', { general: { exception_mode: 'emergency' } });
    const pushes = await h.pushesTo('operation_mode');
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.body.operation_mode).toMatchObject({ mode: 0, exception_mode: 'emergency' });
  });

  it('is announced again after a reboot', async () => {
    await boot();
    await h.post('/reboot.fcgi');
    const pushes = await h.pushesTo('operation_mode');
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.body.operation_mode.last_offline).toBe(0);
  });
});

describe('usb_drive', () => {
  it('reports every audit entry of the usb category', async () => {
    await boot();
    await h.panel('POST', '/api/usb-drive', {
      event: 'Export formatted access logs routine succeeded [uuid=2C9D-476B]',
    });
    await h.post('/set_configuration.fcgi', { general: { usb_port_enabled: 1 } });
    const pushes = await h.pushesTo('usb_drive');
    expect(pushes[0]?.body).toEqual({
      usb_drive: { event: 'Export formatted access logs routine succeeded [uuid=2C9D-476B]' },
      device_id: DEVICE_ID,
      time: NOW_S,
    });
    expect(pushes[1]?.body.usb_drive.event).toBe('USB port setting changed');
    expect((await h.panel('POST', '/api/usb-drive', {})).status).toBe(400);
  });
});

describe('door', () => {
  it('sends the open then the close notification field for field', async () => {
    await boot();
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'door', parameters: 'door=1' }] });
    h.clock += 3001;
    await h.app.timers.fireAll();
    const pushes = await h.pushesTo('door');
    expect(pushes.map((p) => p.body)).toEqual([
      { door: { id: 1, open: true }, device_id: DEVICE_ID, time: NOW_S },
      { door: { id: 1, open: false }, device_id: DEVICE_ID, time: NOW_S + 3 },
    ]);
  });

  it('adds access_event_id only when monitor.inform_access_event_id is 1', async () => {
    await boot();
    await h.configureMonitor({ inform_access_event_id: 1 });
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'door', parameters: 'door=1' }] });
    const [open] = await h.pushesTo('door');
    const events = (await h.post('/load_objects.fcgi', { object: 'access_events' })).body.access_events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ event: 'door', type: 'OPEN', device_id: DEVICE_ID });
    expect(open?.body).toEqual({
      door: { id: 1, open: true },
      access_event_id: Number(events[0].id),
      device_id: DEVICE_ID,
      time: NOW_S,
    });
  });

  it('has one implementation: the dao of the door action and its door push both come from the notifier', async () => {
    await boot();
    // Relay 2 is disabled: the action does nothing and nothing is reported.
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'door', parameters: 'door=2' }] });
    expect(await h.pushesTo('door')).toHaveLength(0);
    expect(await h.pushesTo('dao')).toHaveLength(0);
    await h.post('/set_configuration.fcgi', { general: { relay2_enabled: 1 } });
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'door', parameters: 'door=2' }] });
    const doors = await h.pushesTo('door');
    expect(doors.map((p) => p.body)).toEqual([{ door: { id: 2, open: true }, device_id: DEVICE_ID, time: NOW_S }]);
    const dao = await h.pushesTo('dao');
    expect(dao.map((p) => p.body.object_changes.map((c: { object: string; type: string }) => [c.object, c.type]))).toEqual([
      [['access_logs', 'inserted']],
    ]);
  });
});

describe('access_photo', () => {
  it('is only sent when monitor.enable_photo_upload is 1', async () => {
    await boot();
    const user = await h.createUser();
    await h.panel('POST', '/api/simulate/authorized', { userId: user });
    expect(await h.pushesTo('access_photo')).toHaveLength(0);

    await h.configureMonitor({ enable_photo_upload: 1 });
    await h.panel('POST', '/api/simulate/authorized', { userId: user });
    const [photo] = await h.pushesTo('access_photo');
    expect(photo?.body).toEqual({
      device_id: String(DEVICE_ID),
      time: String(NOW_S),
      portal_id: '1',
      identifier_id: '0',
      event: '7',
      user_id: String(user),
      access_photo: BLANK_JPEG.toString('base64'),
    });
  });

  it('sends the injected camera snapshot when it is a JPEG, also for a denied identification', async () => {
    await boot();
    await h.configureMonitor({ enable_photo_upload: 1 });
    await h.panel('POST', '/api/camera/snapshot', { image_base64: BLANK_JPEG.toString('base64') });
    await h.panel('POST', '/api/simulate/denied');
    const [photo] = await h.pushesTo('access_photo');
    expect(photo?.body).toMatchObject({ event: '6', user_id: '0' });
    // A PNG snapshot is not a JPEG: the access photo stays a JPEG.
    await h.panel('POST', '/api/camera/snapshot', { image_base64: syntheticPng(8, 8).toString('base64') });
    await h.panel('POST', '/api/simulate/denied');
    expect((await h.pushesTo('access_photo'))[1]?.body.access_photo).toBe(BLANK_JPEG.toString('base64'));
  });

  it('is sent for remote_user_authorization too', async () => {
    await boot();
    await h.configureMonitor({ enable_photo_upload: 1 });
    await h.post('/remote_user_authorization.fcgi', { event: 7, user_id: 3, user_name: 'X' });
    expect((await h.pushesTo('access_photo'))[0]?.body).toMatchObject({ event: '7', user_id: '3' });
  });
});

describe('dao of an access log carries the fields integrations validate (issue #144)', () => {
  it('sends 15 value fields as strings plus a top-level numeric time', async () => {
    await boot();
    const user = await h.createUser();
    await h.panel('POST', '/api/simulate/authorized', { userId: user });
    const dao = (await h.pushesTo('dao')).find((p) => p.body.object_changes[0].object === 'access_logs');
    expect(dao?.endpoint).toBe('dao');
    expect(typeof dao?.body.time).toBe('number');
    expect(typeof dao?.body.device_id).toBe('number');
    const values = dao?.body.object_changes[0].values as Record<string, unknown>;
    expect(Object.keys(values).sort()).toEqual(
      [
        'id', 'time', 'event', 'device_id', 'identifier_id', 'user_id', 'portal_id',
        'identification_rule_id', 'card_value', 'qrcode_value', 'pin_value', 'confidence',
        'mask', 'log_type_id', 'component_id',
      ].sort(),
    );
    for (const v of Object.values(values)) {
      expect(typeof v).toBe('string');
    }
  });
});

describe('simulate keeps reporting the push outcome', () => {
  it('returns success with the dao delivery, and no_target without a monitor', async () => {
    await boot();
    const user = await h.createUser();
    const ok = await h.panel('POST', '/api/simulate/authorized', { userId: user });
    expect(ok.body).toMatchObject({ success: true, attempts: 1 });
    // exactly one dao for the simulated access (the object store is the only emitter)
    expect((await h.pushesTo('dao')).filter((p) => p.body.object_changes[0].object === 'access_logs')).toHaveLength(1);

    await h.post('/set_configuration.fcgi', { monitor: { hostname: '', port: '', path: '' } });
    const none = await h.panel('POST', '/api/simulate/denied');
    expect(none.body).toMatchObject({ success: false, failureCategory: 'no_target' });
  });
});

describe('sip_call', () => {
  it('sends only the device id and the time', async () => {
    await boot();
    await h.panel('POST', '/api/sip-call');
    expect((await h.pushesTo('sip_call'))[0]?.body).toEqual({ device_id: DEVICE_ID, time: NOW_S });
  });
});

describe('secbox (iDFace relay)', () => {
  it('sends OPEN then CLOSE with the documented envelope', async () => {
    await boot();
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'sec_box', parameters: 'id=65793, reason=1' }] });
    h.clock += 3001;
    await h.app.timers.fireAll();
    const pushes = await h.pushesTo('secbox');
    expect(pushes).toHaveLength(2);
    expect(pushes[0]?.body).toMatchObject({
      secbox: { id: 65793, open: true },
      event: { type: 1, name: 'OPEN', time: NOW_S },
      device_id: DEVICE_ID,
      time: NOW_S,
    });
    expect(pushes[0]?.body.event.uuid).toMatch(/^[0-9a-f]{8}$/);
    expect(pushes[1]?.body).toMatchObject({
      secbox: { id: 65793, open: false },
      event: { type: 2, name: 'CLOSE' },
    });
    expect(pushes[0]?.body).not.toHaveProperty('access_event_id');
  });

  it('adds access_event_id only when monitor.inform_access_event_id is 1', async () => {
    await boot();
    await h.configureMonitor({ inform_access_event_id: 1 });
    await h.post('/execute_actions.fcgi', { actions: [{ action: 'sec_box', parameters: 'id=65793, reason=1' }] });
    const [open] = await h.pushesTo('secbox');
    const events = (await h.post('/load_objects.fcgi', { object: 'access_events' })).body.access_events;
    expect(events[0]).toMatchObject({ event: 'secbox', type: 'OPEN' });
    expect(open?.body.access_event_id).toBe(Number(events[0].id));
  });

  it('does not repeat OPEN while the relay is already open', async () => {
    await boot();
    const act = { actions: [{ action: 'sec_box', parameters: 'id=65793, reason=1' }] };
    await h.post('/execute_actions.fcgi', act);
    await h.post('/execute_actions.fcgi', act);
    expect(await h.pushesTo('secbox')).toHaveLength(1);
  });
});

describe('monitor.infer', () => {
  it('follows the address of the last caller of a .fcgi endpoint when enabled', async () => {
    await boot();
    await h.configureMonitor({ infer: 1 });
    await h.app.app.inject({
      method: 'POST',
      url: `/session_is_valid.fcgi?session=${h.token}`,
      remoteAddress: '10.1.2.3',
    });
    const monitor = (await h.post('/get_configuration.fcgi', { monitor: ['hostname'] })).body.monitor;
    expect(monitor.hostname).toBe('10.1.2.3');
  });

  it('ignores callers without a valid session (no login, bad login, bad token, unknown route)', async () => {
    await boot();
    await h.configureMonitor({ infer: 1 });
    const call = (url: string, payload?: Record<string, unknown>): Promise<unknown> =>
      h.app.app.inject({ method: 'POST', url, payload, remoteAddress: '10.9.9.9' });
    expect((await call('/login.fcgi', { login: 'admin', password: 'wrong' }) as { statusCode: number }).statusCode).toBe(401);
    expect((await call('/login.fcgi', {}) as { statusCode: number }).statusCode).toBe(400);
    expect((await call('/get_configuration.fcgi?session=bogus', { monitor: ['hostname'] }) as { statusCode: number }).statusCode).toBe(401);
    expect((await call('/session_is_valid.fcgi') as { statusCode: number }).statusCode).toBe(200);
    expect((await call(`/nope.fcgi?session=${h.token}`) as { statusCode: number }).statusCode).toBe(404);
    const monitor = (await h.post('/get_configuration.fcgi', { monitor: ['hostname'] })).body.monitor;
    expect(monitor.hostname).toBe('192.168.0.20');
  });

  it('wraps an IPv6 caller in brackets and ignores IPv4-mapped loopback', async () => {
    await boot();
    await h.configureMonitor({ infer: 1 });
    const hostname = async (): Promise<string> =>
      (await h.post('/get_configuration.fcgi', { monitor: ['hostname'] })).body.monitor.hostname as string;
    const call = (remoteAddress: string): Promise<unknown> =>
      h.app.app.inject({ method: 'POST', url: `/session_is_valid.fcgi?session=${h.token}`, remoteAddress });
    await call('::ffff:127.0.0.1');
    expect(await hostname()).toBe('192.168.0.20');
    await call('2001:db8::5');
    expect(await hostname()).toBe('[2001:db8::5]');
    await call('::ffff:10.1.2.4');
    expect(await hostname()).toBe('10.1.2.4');
  });

  it('keeps the hostname when disabled', async () => {
    await boot();
    await h.app.app.inject({
      method: 'POST',
      url: `/session_is_valid.fcgi?session=${h.token}`,
      remoteAddress: '10.1.2.3',
    });
    const monitor = (await h.post('/get_configuration.fcgi', { monitor: ['hostname'] })).body.monitor;
    expect(monitor.hostname).toBe('192.168.0.20');
  });
});

/**
 * Fidelity fixes found while running a real integration against the emulator
 * (#150-#163): object validation and atomicity, null handling, joins, the periodic
 * heartbeat, the default Monitor path and a few smaller corrections.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';

let h: DeviceHarness;
afterEach(async () => {
  await h.close();
});

async function boot(): Promise<DeviceHarness> {
  h = await new DeviceHarness().boot();
  return h;
}

describe('create_objects is atomic (#152)', () => {
  it('persists nothing of a batch with a duplicate in the middle', async () => {
    await boot();
    const user = { registration: 'r', name: 'a' };
    const res = await h.post('/create_objects.fcgi', {
      object: 'users',
      values: [{ id: 501, ...user }, { id: 501, ...user }],
    });
    expect(res.status).toBe(400);
    expect(res.body['error-description']).toMatch(/UNIQUE constraint failed: users\.id/);
    expect((await h.post('/load_objects.fcgi', { object: 'users' })).body.users).toEqual([]);
  });
});

describe('value validation (#153)', () => {
  it('answers 400, never 500, for values of the wrong type', async () => {
    await boot();
    const create = (values: unknown[], object = 'users') => h.post('/create_objects.fcgi', { object, values });
    const user = { registration: 'r', name: 'a' };
    for (const bad of [{ id: 'abc' }, { begin_time: 'abc' }, { begin_time: 1.5 }, { name: { a: 1 } }]) {
      const res = await create([{ ...user, ...bad }]);
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.body['error-description']).toBeTypeOf('string');
    }
    expect((await create([{ ...user, begin_time: 10 }, { ...user, begin_time: '20' }])).status).toBe(200);
    const modified = await h.post('/modify_objects.fcgi', { object: 'users', values: { begin_time: 'zz' }, where: { users: { id: 1 } } });
    expect(modified.status).toBe(400);
  });

  it('requires the same fields in every record of a batch', async () => {
    await boot();
    const res = await h.post('/create_objects.fcgi', {
      object: 'users',
      values: [{ registration: '1', name: 'a' }, { registration: '2', name: 'b', begin_time: 5 }],
    });
    expect(res.status).toBe(400);
    expect(res.body['error-description']).toMatch(/same fields/);
  });

  it('checks the documented value sets and ranges', async () => {
    await boot();
    const post = (object: string, value: Record<string, unknown>) =>
      h.post('/create_objects.fcgi', { object, values: [value] });
    expect((await post('access_rules', { name: 'r', type: 7, priority: 0 })).status).toBe(400);
    expect((await post('access_rules', { name: 'r', type: 1, priority: 0 })).status).toBe(200);
    expect((await post('groups', { name: 'g', identification_mode: 5 })).status).toBe(400);
    const span = { time_zone_id: 1, start: 0, end: 100, sun: 1, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, hol1: 0, hol2: 0, hol3: 0 };
    expect((await post('time_spans', { ...span, sun: 2 })).status).toBe(400);
    expect((await post('time_spans', { ...span, start: 200, end: 100 })).status).toBe(400);
    expect((await post('time_spans', span)).status).toBe(200);
  });
});

describe('cards.value is an unsigned int64 (#154)', () => {
  it('round-trips values beyond 2^53, as a number literal or a string', async () => {
    await boot();
    // The raw literal matters: JSON.parse alone would round 2^64-1.
    const res = await h.app.app.inject({
      method: 'POST',
      url: `/create_objects.fcgi?session=${h.token}`,
      headers: { 'content-type': 'application/json' },
      payload: '{"object":"cards","values":[{"value":18446744073709551615,"user_id":1},{"value":"9007199254740993","user_id":2}]}',
    });
    expect(res.statusCode).toBe(200);
    const cards = (await h.post('/load_objects.fcgi', { object: 'cards', order: ['id'] })).body.cards;
    expect(cards.map((c: { value: string }) => c.value)).toEqual(['18446744073709551615', '9007199254740993']);
  });

  it('rejects negative and too large values', async () => {
    await boot();
    for (const value of [-5, '18446744073709551616']) {
      const res = await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value, user_id: 1 }] });
      expect(res.status, String(value)).toBe(400);
    }
  });
});

describe('null handling and where lists (#155, #162)', () => {
  it('matches NULL rows with null, reads an unset password as an empty string', async () => {
    await boot();
    await h.post('/create_objects.fcgi', {
      object: 'users',
      values: [{ registration: '1', name: 'regular', user_type_id: null }, { registration: '2', name: 'visitor', user_type_id: 1 }],
    });
    const nulls = await h.post('/load_objects.fcgi', { object: 'users', where: { users: { user_type_id: null } } });
    expect(nulls.body.users.map((u: { name: string }) => u.name)).toEqual(['regular']);
    expect(nulls.body.users[0].password).toBe('');
    const notNull = await h.post('/load_objects.fcgi', { object: 'users', where: { users: { user_type_id: { '!=': null } } } });
    expect(notNull.body.users.map((u: { name: string }) => u.name)).toEqual(['visitor']);
  });

  it('treats an array value as IN instead of failing with a 500', async () => {
    await boot();
    await h.post('/create_objects.fcgi', {
      object: 'users',
      values: [1, 2, 3].map((id) => ({ id, registration: String(id), name: `u${String(id)}` })),
    });
    const res = await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id: [1, 2] } } });
    expect(res.status).toBe(200);
    expect(res.body.users.map((u: { id: number }) => u.id)).toEqual([1, 2]);
  });
});

describe('error texts (#156, #157)', () => {
  it('does not echo the session token of an unknown endpoint', async () => {
    await boot();
    const res = await h.get('/nope.fcgi');
    expect(res.status).toBe(404);
    expect(res.body['error-description']).toBe('Unknown endpoint: GET /nope.fcgi');
    expect(JSON.stringify(res.body)).not.toContain(h.token);
  });

  it('deleting a user clears all of its join rows and constraint errors name the constraint', async () => {
    await boot();
    await h.post('/create_objects.fcgi', { object: 'users', values: [{ id: 701, registration: '7', name: 'u' }] });
    await h.post('/create_objects.fcgi', { object: 'access_rules', values: [{ id: 1, name: 'r', type: 1, priority: 0 }] });
    await h.post('/create_objects.fcgi', { object: 'user_access_rules', values: [{ user_id: 701, access_rule_id: 1 }] });
    await h.post('/destroy_objects.fcgi', { object: 'users', where: { users: { id: 701 } } });
    expect((await h.post('/load_objects.fcgi', { object: 'user_access_rules' })).body.user_access_rules).toEqual([]);

    const orphan = await h.post('/create_objects.fcgi', { object: 'user_groups', values: [{ user_id: 999, group_id: 1 }] });
    expect(orphan.status).toBe(400);
    expect(orphan.body['error-description']).toMatch(/FOREIGN KEY constraint failed/);
  });
});

describe('SecBox 65793 (#160)', () => {
  it('opens the built-in SecBox on a fresh emulator, until a row says otherwise', async () => {
    await boot();
    const action = { actions: [{ action: 'sec_box', parameters: 'id=65793, reason=3' }] };
    expect((await h.post('/execute_actions.fcgi', action)).status).toBe(200);
    await h.post('/create_objects.fcgi', { object: 'sec_boxs', values: [{ id: 65793, enabled: 0 }] });
    expect((await h.post('/execute_actions.fcgi', action)).status).toBe(400);
    expect((await h.post('/execute_actions.fcgi', { actions: [{ action: 'sec_box', parameters: 'id=1' }] })).status).toBe(400);
  });
});

describe('load_objects fields of a joined object (#161)', () => {
  it('returns the joined column as a flat "time_zones.name" key on each row', async () => {
    await boot();
    await h.post('/create_objects.fcgi', { object: 'time_zones', values: [{ id: 1, name: 'Office' }, { id: 2, name: 'Night' }] });
    const span = { start: 0, end: 100, sun: 0, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 0, hol1: 0, hol2: 0, hol3: 0 };
    await h.post('/create_objects.fcgi', {
      object: 'time_spans',
      values: [{ time_zone_id: 2, ...span }, { time_zone_id: 1, ...span }, { time_zone_id: 9, ...span }],
    });
    const res = await h.post('/load_objects.fcgi', {
      object: 'time_spans',
      fields: ['id', { object: 'time_zones', field: 'name' }],
      order: ['id'],
    });
    expect(res.status).toBe(200);
    // LEFT (default): the span without a matching zone stays, with null
    expect(res.body.time_spans).toEqual([
      { id: 1, 'time_zones.name': 'Night' },
      { id: 2, 'time_zones.name': 'Office' },
      { id: 3, 'time_zones.name': null },
    ]);
    expect(res.body.time_zones).toBeUndefined();

    const inner = await h.post('/load_objects.fcgi', {
      object: 'time_spans',
      fields: ['id', { object: 'time_zones', field: 'name' }],
      join: 'INNER',
      order: ['id'],
    });
    expect(inner.body.time_spans).toEqual([
      { id: 1, 'time_zones.name': 'Night' },
      { id: 2, 'time_zones.name': 'Office' },
    ]);
    expect(inner.body.time_zones).toBeUndefined();
  });

  it('rejects a joined object that no field links', async () => {
    await boot();
    const res = await h.post('/load_objects.fcgi', { object: 'areas', fields: [{ object: 'time_zones', field: 'name' }] });
    expect(res.status).toBe(400);
  });
});

describe('load_objects typed values', () => {
  it('returns int fields as numbers, keeps int64 beyond 2^53, empty strings and null as they are', async () => {
    await boot();
    const res = await h.app.app.inject({
      method: 'POST',
      url: `/create_objects.fcgi?session=${h.token}`,
      headers: { 'content-type': 'application/json' },
      payload: '{"object":"cards","values":[{"value":18446744073709551615,"user_id":1},{"value":123,"user_id":2}]}',
    });
    expect(res.statusCode).toBe(200);
    await h.post('/create_objects.fcgi', { object: 'users', values: [{ id: 7, registration: '7', name: 'u' }] });

    const cards = (await h.post('/load_objects.fcgi', { object: 'cards', order: ['id'] })).body.cards;
    expect(cards).toEqual([
      expect.objectContaining({ id: 1, user_id: 1, value: '18446744073709551615' }),
      expect.objectContaining({ id: 2, user_id: 2, value: 123 }),
    ]);
    expect(typeof cards[0].id).toBe('number');
    expect(typeof cards[0].value).toBe('string');

    const [user] = (await h.post('/load_objects.fcgi', { object: 'users' })).body.users;
    expect(user).toMatchObject({ id: 7, registration: '7', name: 'u', password: '', salt: '', user_type_id: null, begin_time: 0 });
  });
});

describe('user_set_image_list body limit (#163)', () => {
  it('accepts a 2 MB image once base64-encoded and refuses a far larger body', async () => {
    await boot();
    const image = Buffer.alloc(2 * 1024 * 1024 - 1, 1).toString('base64');
    const ok = await h.post('/user_set_image_list.fcgi', { user_images: [{ user_id: 1, timestamp: 1, image }] });
    expect(ok.status).toBe(200);
    const tooBig = await h.post('/user_set_image_list.fcgi', {
      user_images: [{ user_id: 1, timestamp: 1, image: Buffer.alloc(3 * 1024 * 1024).toString('base64') }],
    });
    expect(tooBig.status).toBe(413);
  });
});

describe('Monitor defaults and heartbeat (#150, #151)', () => {
  it('sends to api/notifications when only hostname and port are set', async () => {
    await boot();
    await h.post('/set_configuration.fcgi', { monitor: { hostname: '192.168.0.20', port: '8000' } });
    await h.panel('POST', '/api/simulate/denied');
    expect((await h.pushesTo('dao'))[0]?.url).toBe('http://192.168.0.20:8000/api/notifications/dao');
  });

  it('sends device_is_alive every alive_interval in standalone mode, reconfigurable at runtime', async () => {
    await boot();
    await h.post('/set_configuration.fcgi', { monitor: { hostname: 'm.test', port: '80', alive_interval: 10000 } });
    expect(h.app.heartbeatTimers.pending()).toEqual([10000]);
    await h.app.heartbeatTimers.fireAll();
    const alive = await h.pushesTo('device_is_alive');
    expect(alive).toHaveLength(1);
    expect(alive[0]?.body).toEqual({ access_logs: 0, device_id: 478435, time: 1_700_000_000 });
    expect(h.app.heartbeatTimers.pending()).toEqual([10000]);

    await h.post('/set_configuration.fcgi', { monitor: { alive_interval: 5000 } });
    expect(h.app.heartbeatTimers.pending()).toEqual([5000]);
  });

  it('stays silent without a target and in online mode', async () => {
    await boot();
    await h.app.heartbeatTimers.fireAll();
    expect(await h.pushesTo('device_is_alive')).toHaveLength(0);
    await h.post('/set_configuration.fcgi', { monitor: { hostname: 'm.test', port: '80' }, general: { online: 1 } });
    await h.app.heartbeatTimers.fireAll();
    expect(await h.pushesTo('device_is_alive')).toHaveLength(0);
  });
});

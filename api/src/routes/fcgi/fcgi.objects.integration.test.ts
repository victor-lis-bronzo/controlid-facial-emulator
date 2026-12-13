/**
 * Integration tests for the object-layer `.fcgi` additions: create_or_modify,
 * user_hash_password, users field fidelity, load_objects options and the custom
 * object schema calls. Live Fastify round-trips over an ephemeral DB.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { hashWithSalt } from '../../services/password-hash.js';
import { buildTestApp, jpegBytes, login, multipartFile, type TestApp } from '../test-helpers.js';

let harness: TestApp | undefined;
let token = '';

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

async function setup(): Promise<TestApp> {
  harness = await buildTestApp();
  token = await login(harness.app);
  return harness;
}

async function post(path: string, payload: unknown, withSession = true) {
  const h = harness as TestApp;
  const response = await h.app.inject({
    method: 'POST',
    url: withSession ? `${path}?session=${token}` : path,
    payload: payload as Record<string, unknown>,
    headers: { 'content-type': 'application/json' },
  });
  return { status: response.statusCode, body: response.json() as Record<string, unknown> };
}

describe('create_or_modify_objects.fcgi', () => {
  it('creates when the id does not exist and modifies when it does', async () => {
    await setup();
    const created = await post('/create_or_modify_objects.fcgi', {
      object: 'users',
      values: [{ id: 1, registration: '1234', name: 'Walter H. White', password: 'Heisenberg' }],
    });
    expect(created).toEqual({ status: 200, body: { changes: 1 } });

    const modified = await post('/create_or_modify_objects.fcgi', {
      object: 'users',
      values: [{ id: 1, name: 'Walter White' }],
    });
    expect(modified).toEqual({ status: 200, body: { changes: 1 } });

    const loaded = await post('/load_objects.fcgi', { object: 'users' });
    expect(loaded.body.users).toEqual([
      expect.objectContaining({ id: '1', registration: '1234', name: 'Walter White' }),
    ]);
  });

  it('inserts when no id is given, one record per value', async () => {
    await setup();
    const result = await post('/create_or_modify_objects.fcgi', {
      object: 'groups',
      values: [{ name: 'A' }, { name: 'B' }, { id: 1, name: 'A2' }],
    });
    expect(result.body).toEqual({ changes: 3 });
    const loaded = (await post('/load_objects.fcgi', { object: 'groups', order: ['id'] })).body
      .groups as { id: string; name: string }[];
    expect(loaded.map((g) => g.name)).toEqual(['A2', 'B']);
  });

  it('upserts association objects on their composite key', async () => {
    await setup();
    await post('/create_objects.fcgi', { object: 'users', values: [{ registration: '1', name: 'U' }] });
    await post('/create_objects.fcgi', { object: 'groups', values: [{ name: 'G1' }, { name: 'G2' }] });
    const first = await post('/create_or_modify_objects.fcgi', {
      object: 'user_groups',
      values: [{ user_id: 1, group_id: 2 }],
    });
    expect(first.body).toEqual({ changes: 1 });
    const again = await post('/create_or_modify_objects.fcgi', {
      object: 'user_groups',
      values: [{ user_id: 1, group_id: 2 }],
    });
    expect(again.body).toEqual({ changes: 1 });
    expect((await post('/load_objects.fcgi', { object: 'user_groups' })).body.user_groups).toHaveLength(1);
  });

  it('upserts objects keyed by a non-id column (alarm_zones.zone)', async () => {
    await setup();
    await post('/create_or_modify_objects.fcgi', {
      object: 'alarm_zones',
      values: [{ zone: 1, enabled: 0, active_level: 0, alarm_delay: 0 }],
    });
    await post('/create_or_modify_objects.fcgi', {
      object: 'alarm_zones',
      values: [{ zone: 1, enabled: 1 }],
    });
    expect((await post('/load_objects.fcgi', { object: 'alarm_zones' })).body.alarm_zones).toEqual([
      { zone: '1', enabled: '1', active_level: '0', alarm_delay: '0' },
    ]);
  });

  it('rejects unknown objects and columns like create/modify, leaving nothing behind', async () => {
    await setup();
    const unknownObject = await post('/create_or_modify_objects.fcgi', {
      object: 'widgets',
      values: [{ id: 1 }],
    });
    expect(unknownObject.status).toBe(400);
    expect(String(unknownObject.body['error-description'])).toContain('widgets');

    const unknownColumn = await post('/create_or_modify_objects.fcgi', {
      object: 'groups',
      values: [{ id: 1, name: 'ok' }, { id: 2, name: 'x', bogus: 1 }],
    });
    expect(unknownColumn.status).toBe(400);
    expect(String(unknownColumn.body['error-description'])).toContain('bogus');
    expect((await post('/load_objects.fcgi', { object: 'groups' })).body.groups).toEqual([]);
  });

  it('rejects a missing/invalid values array, read-only objects and unprotected calls', async () => {
    await setup();
    expect((await post('/create_or_modify_objects.fcgi', { object: 'groups' })).status).toBe(400);
    expect((await post('/create_or_modify_objects.fcgi', { values: [] })).status).toBe(400);
    expect(
      (await post('/create_or_modify_objects.fcgi', { object: 'wiegand_modes', values: [{ id: 1 }] }))
        .status,
    ).toBe(400);
    expect(
      (await post('/create_or_modify_objects.fcgi', { object: 'groups', values: [] }, false)).status,
    ).toBe(401);
  });

  it('turns a unique-constraint violation into a 400', async () => {
    await setup();
    await post('/create_objects.fcgi', { object: 'cards', values: [{ value: '1', user_id: 1 }] });
    const dup = await post('/create_or_modify_objects.fcgi', {
      object: 'cards',
      values: [{ value: '1', user_id: 2 }],
    });
    expect(dup.status).toBe(400);
  });

  it('answers 405 to GET', async () => {
    const h = await setup();
    const response = await h.app.inject({ method: 'GET', url: '/create_or_modify_objects.fcgi' });
    expect(response.statusCode).toBe(405);
  });
});

describe('user_hash_password.fcgi', () => {
  it('returns a hash and the salt used to compute it', async () => {
    await setup();
    const { status, body } = await post('/user_hash_password.fcgi', { password: 'abc123' });
    expect(status).toBe(200);
    expect(body.password).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof body.salt).toBe('string');
    expect((body.salt as string).length).toBeGreaterThan(0);
    expect(hashWithSalt('abc123', body.salt as string)).toBe(body.password);
  });

  it('uses a different salt (and hash) on every call', async () => {
    await setup();
    const a = (await post('/user_hash_password.fcgi', { password: 'abc123' })).body;
    const b = (await post('/user_hash_password.fcgi', { password: 'abc123' })).body;
    expect(a.salt).not.toBe(b.salt);
    expect(a.password).not.toBe(b.password);
  });

  it('validates input and requires a session', async () => {
    await setup();
    expect((await post('/user_hash_password.fcgi', {})).status).toBe(400);
    expect((await post('/user_hash_password.fcgi', { password: 1 })).status).toBe(400);
    expect((await post('/user_hash_password.fcgi', { password: 'x' }, false)).status).toBe(401);
  });

  it('the pair can be stored on a user and read back with load_objects', async () => {
    await setup();
    const hashed = (await post('/user_hash_password.fcgi', { password: 'abc123' })).body;
    await post('/create_objects.fcgi', {
      object: 'users',
      values: [{ registration: '1', name: 'A', password: hashed.password, salt: hashed.salt }],
    });
    const users = (await post('/load_objects.fcgi', { object: 'users' })).body.users as Record<
      string,
      string
    >[];
    expect(users[0]).toMatchObject({ password: hashed.password, salt: hashed.salt });
  });
});

describe('users documented fields', () => {
  it('persists every documented field and filters on the new ones', async () => {
    await setup();
    await post('/create_objects.fcgi', {
      object: 'users',
      values: [
        {
          registration: '1',
          name: 'Visitor',
          user_type_id: 1,
          begin_time: 1000,
          end_time: 2000,
          expires: 0,
          last_access: 0,
          image_timestamp: 0,
          panic_password: 'pp',
          panic_salt: 'ps',
        },
        { registration: '2', name: 'Regular', user_type_id: null, begin_time: 0, end_time: 0, expires: 0, last_access: 0, image_timestamp: 0, panic_password: '', panic_salt: '' },
      ],
    });
    const all = (await post('/load_objects.fcgi', { object: 'users', order: ['id'] })).body
      .users as Record<string, unknown>[];
    expect(Object.keys(all[0]).sort()).toEqual(
      [
        'id', 'registration', 'name', 'password', 'salt', 'user_type_id', 'begin_time', 'end_time',
        'image_timestamp', 'last_access', 'expires', 'panic_password', 'panic_salt',
      ].sort(),
    );
    expect(all[0]).toMatchObject({ user_type_id: '1', begin_time: '1000', end_time: '2000', panic_salt: 'ps' });
    expect(all[1]).toMatchObject({ user_type_id: null, begin_time: '0', salt: '' });

    for (const where of [{ user_type_id: 1 }, { begin_time: 1000 }, { users: { end_time: 2000 } }]) {
      const hit = (await post('/load_objects.fcgi', { object: 'users', where })).body.users as unknown[];
      expect(hit).toHaveLength(1);
    }
  });

  it('image_timestamp is set by user_set_image and reset by user_destroy_image', async () => {
    await setup();
    const created = await post('/create_objects.fcgi', {
      object: 'users',
      values: [{ registration: '1', name: 'A' }],
    });
    const userId = (created.body.ids as number[])[0];
    const timestamp = async (): Promise<number> => {
      const users = (await post('/load_objects.fcgi', { object: 'users', where: { id: userId } })).body
        .users as { image_timestamp: string }[];
      return Number(users[0].image_timestamp);
    };
    expect(await timestamp()).toBe(0);

    const before = Math.floor(Date.now() / 1000);
    const { payload, headers } = multipartFile(jpegBytes(), 'f.jpg', 'image/jpeg', {
      user_id: String(userId),
    });
    const upload = await (harness as TestApp).app.inject({
      method: 'POST',
      url: `/user_set_image.fcgi?session=${token}`,
      payload,
      headers,
    });
    expect(upload.statusCode).toBe(200);
    expect(await timestamp()).toBeGreaterThanOrEqual(before);

    await post('/user_destroy_image.fcgi', { user_id: userId });
    expect(await timestamp()).toBe(0);
  });

  it('last_access is refreshed by a granted access log', async () => {
    const h = await setup();
    const created = await post('/create_objects.fcgi', {
      object: 'users',
      values: [{ registration: '1', name: 'A' }],
    });
    const userId = (created.body.ids as number[])[0];
    await h.container.users.appendAccessLog({
      event: '7',
      device_id: '1',
      user_id: String(userId),
      time: '1700000000',
    });
    const users = (await post('/load_objects.fcgi', { object: 'users' })).body.users as {
      last_access: string;
    }[];
    expect(users[0].last_access).toBe('1700000000');
  });

  it('destroying a user through the documented nested where removes the stored photo', async () => {
    const h = await setup();
    const created = await post('/create_objects.fcgi', {
      object: 'users',
      values: [{ registration: '1', name: 'A' }],
    });
    const userId = (created.body.ids as number[])[0];
    const { payload, headers } = multipartFile(jpegBytes(), 'f.jpg', 'image/jpeg', {
      user_id: String(userId),
    });
    await h.app.inject({
      method: 'POST',
      url: `/user_set_image.fcgi?session=${token}`,
      payload,
      headers,
    });
    await post('/destroy_objects.fcgi', { object: 'users', where: { users: { id: userId } } });
    expect(await h.container.photos.read(userId)).toBeNull();
  });
});

describe('load_objects.fcgi parameters', () => {
  async function seed(): Promise<void> {
    await setup();
    await post('/create_objects.fcgi', {
      object: 'access_logs',
      values: [1, 2, 3, 9, 10].map((n) => ({
        time: String(n * 100),
        event: n % 2 === 0 ? '6' : '7',
        device_id: '1',
        user_id: String(n),
      })),
    });
  }
  const ids = (res: { body: Record<string, unknown> }): string[] =>
    (res.body.access_logs as { id: string }[]).map((r) => r.id);

  it('accepts the documented nested where with comparison operators', async () => {
    await seed();
    const res = await post('/load_objects.fcgi', {
      object: 'access_logs',
      where: { access_logs: { id: { '>=': 2, '<=': 4 } } },
      order: ['id'],
    });
    expect(ids(res)).toEqual(['2', '3', '4']);
    expect(
      ids(await post('/load_objects.fcgi', { object: 'access_logs', where: { access_logs: { id: { '!=': 1 } } } })),
    ).toHaveLength(4);
    expect(
      ids(await post('/load_objects.fcgi', { object: 'access_logs', where: { access_logs: { id: { IN: [1, 5] } } }, order: ['id'] })),
    ).toEqual(['1', '5']);
    expect(
      ids(await post('/load_objects.fcgi', { object: 'access_logs', where: { access_logs: { id: { 'NOT IN': [1, 5] } } } })),
    ).toHaveLength(3);
  });

  it('compares text-stored numeric fields numerically', async () => {
    await seed();
    // time is stored as text; '1000' > '200' only holds numerically.
    const res = await post('/load_objects.fcgi', {
      object: 'access_logs',
      where: { access_logs: { time: { '>': 200 } } },
      order: ['time'],
    });
    expect(ids(res)).toEqual(['3', '4', '5']);
    const sorted = await post('/load_objects.fcgi', {
      object: 'access_logs',
      order: ['time', 'descending'],
    });
    expect(ids(sorted)).toEqual(['5', '4', '3', '2', '1']);
  });

  it('accepts the documented array-of-constraints form', async () => {
    await seed();
    const res = await post('/load_objects.fcgi', {
      object: 'access_logs',
      where: [
        { object: 'access_logs', field: 'id', operator: '>', value: 1, connector: ') AND (' },
        { object: 'access_logs', field: 'event', operator: '=', value: 7 },
      ],
    });
    expect(ids(res).sort()).toEqual(['3', '4']);
  });

  it('supports fields, limit/offset, order and group', async () => {
    await seed();
    const page = await post('/load_objects.fcgi', {
      object: 'access_logs',
      order: ['id'],
      limit: 2,
      offset: 1,
      fields: ['id', 'event'],
    });
    expect(page.body.access_logs).toEqual([
      { id: '2', event: '6' },
      { id: '3', event: '7' },
    ]);
    // offset without limit is ignored (docs)
    const noLimit = await post('/load_objects.fcgi', { object: 'access_logs', offset: 3 });
    expect(noLimit.body.access_logs).toHaveLength(5);
    const grouped = await post('/load_objects.fcgi', {
      object: 'access_logs',
      group: ['event'],
      fields: ['event'],
    });
    expect(grouped.body.access_logs).toHaveLength(2);
  });

  it('rejects bad parameters with a 400 naming them', async () => {
    await seed();
    const badField = await post('/load_objects.fcgi', { object: 'access_logs', fields: ['nope'] });
    expect(badField.status).toBe(400);
    expect(String(badField.body['error-description'])).toContain('nope');
    expect((await post('/load_objects.fcgi', { object: 'access_logs', limit: -1 })).status).toBe(400);
    expect((await post('/load_objects.fcgi', { object: 'access_logs', order: ['nope'] })).status).toBe(400);
    expect(
      (await post('/load_objects.fcgi', { object: 'access_logs', where: { access_logs: { id: { '~': 1 } } } }))
        .status,
    ).toBe(400);
    expect(
      (await post('/load_objects.fcgi', { object: 'access_logs', where: { users: { id: 1 } } })).status,
    ).toBe(400);
  });

  it('modify/destroy accept the documented nested where', async () => {
    await seed();
    const modified = await post('/modify_objects.fcgi', {
      object: 'access_logs',
      values: { event: '3' },
      where: { access_logs: { id: { '<': 3 } } },
    });
    expect(modified.body).toEqual({ changes: 2 });
    const destroyed = await post('/destroy_objects.fcgi', {
      object: 'access_logs',
      where: { access_logs: { event: '3' } },
    });
    expect(destroyed.body).toEqual({ changes: 2 });
  });
});

describe('custom object schema', () => {
  const add = (extra: Record<string, unknown> = {}) =>
    post('/object_add.fcgi', {
      object: 'custom_departments',
      name: 'Departamentos',
      fields: [
        { column_name: 'name', name: 'Nome', type: 'TEXT' },
        {
          column_name: 'user_id',
          name: 'Usuário',
          type: 'INTEGER',
          constraint: 'NOT_NULL',
          foreign_key: { object: 'users', field: 'id' },
        },
      ],
      ...extra,
    });

  it('adds an object, describes it and runs create/load/modify/destroy on it', async () => {
    await setup();
    const created = await add();
    expect(created).toEqual({ status: 200, body: { ids: [expect.any(Number)] } });

    const meta = await post('/object_metadata.fcgi', { filter: 'custom' });
    expect(Object.keys(meta.body)).toEqual(['custom_departments']);
    const dept = meta.body.custom_departments as {
      fields: Record<string, Record<string, unknown>>;
      joins: Record<string, unknown>;
    };
    expect(dept.fields.id).toMatchObject({ type: 'INTEGER', 'primary key': true });
    expect(dept.fields.name).toMatchObject({ type: 'TEXT', 'not null': false, unique: false });
    expect(dept.fields.user_id).toMatchObject({
      type: 'INTEGER',
      'not null': true,
      'foreign key': { object: 'users', field: 'id' },
    });
    expect(dept.joins).toEqual({ user_id: [{ object: 'users', field: 'id' }] });

    const rows = await post('/create_objects.fcgi', {
      object: 'custom_departments',
      values: [{ name: 'TI', user_id: 1 }, { name: 'RH', user_id: 2 }],
    });
    expect(rows.body).toEqual({ ids: [1, 2] });
    expect((await post('/load_objects.fcgi', { object: 'custom_departments', order: ['id'] })).body)
      .toEqual({
        custom_departments: [
          { id: '1', name: 'TI', user_id: '1' },
          { id: '2', name: 'RH', user_id: '2' },
        ],
      });
    expect(
      (await post('/load_objects.fcgi', { object: 'custom_departments', where: { custom_departments: { name: 'RH' } } }))
        .body.custom_departments,
    ).toHaveLength(1);
    expect(
      (await post('/modify_objects.fcgi', { object: 'custom_departments', values: { name: 'T.I.' }, where: { id: 1 } })).body,
    ).toEqual({ changes: 1 });
    expect(
      (await post('/create_or_modify_objects.fcgi', { object: 'custom_departments', values: [{ id: 2, name: 'People' }, { name: 'Ops', user_id: 3 }] })).body,
    ).toEqual({ changes: 2 });
    expect(
      (await post('/destroy_objects.fcgi', { object: 'custom_departments', where: { id: 1 } })).body,
    ).toEqual({ changes: 1 });
    // NOT NULL is enforced.
    expect(
      (await post('/create_objects.fcgi', { object: 'custom_departments', values: [{ name: 'x' }] })).status,
    ).toBe(400);
  });

  it('metadata filters default/custom and lists built-in objects with documented types', async () => {
    await setup();
    await add();
    const all = (await post('/object_metadata.fcgi', {})).body;
    expect(all.users).toBeDefined();
    expect(all.custom_departments).toBeDefined();
    const defaults = (await post('/object_metadata.fcgi', { filter: 'default' })).body;
    expect(defaults.custom_departments).toBeUndefined();
    const users = defaults.users as { fields: Record<string, Record<string, unknown>> };
    expect(users.fields.id).toMatchObject({ type: 'BIGINT', 'primary key': true });
    expect(users.fields.name).toMatchObject({ type: 'TEXT' });
    expect(users.fields.begin_time).toMatchObject({ type: 'INTEGER', 'default value': '0' });
    const cards = defaults.cards as { fields: Record<string, Record<string, unknown>> };
    expect(cards.fields.value.unique).toBe(true);
    expect((await post('/object_metadata.fcgi', { filter: 'bogus' })).status).toBe(400);
  });

  it('honours a custom id and rejects invalid definitions', async () => {
    await setup();
    expect((await add({ id: 42 })).body).toEqual({ ids: [42] });
    const bad = async (payload: Record<string, unknown>): Promise<number> =>
      (await post('/object_add.fcgi', payload)).status;
    const ok = { object: 'other', name: 'O', fields: [{ column_name: 'a', name: 'A', type: 'TEXT' }] };
    expect(await bad({ ...ok, object: 'custom_departments' })).toBe(400); // exists
    expect(await bad({ ...ok, object: 'users' })).toBe(400); // built-in
    expect(await bad({ ...ok, object: 'config' })).toBe(400); // internal table
    expect(await bad({ ...ok, object: 'bad name; drop' })).toBe(400);
    expect(await bad({ ...ok, fields: [] })).toBe(400);
    expect(await bad({ ...ok, name: undefined })).toBe(400);
    expect(await bad({ ...ok, fields: [{ column_name: 'a', name: 'A', type: 'FLOAT' }] })).toBe(400);
    expect(await bad({ ...ok, fields: [{ column_name: 'id', name: 'A', type: 'TEXT' }] })).toBe(400);
    expect(
      await bad({ ...ok, fields: [{ column_name: 'a', name: 'A', type: 'TEXT', constraint: 'MAYBE' }] }),
    ).toBe(400);
    expect(
      await bad({
        ...ok,
        fields: [{ column_name: 'a', name: 'A', type: 'TEXT', foreign_key: { object: 'users', field: 'nope' } }],
      }),
    ).toBe(400);
    expect(
      await bad({
        ...ok,
        fields: [
          { column_name: 'a', name: 'A', type: 'TEXT' },
          { column_name: 'a', name: 'B', type: 'TEXT' },
        ],
      }),
    ).toBe(400);
    expect((await post('/object_add.fcgi', ok, false)).status).toBe(401);
  });

  it('adds, updates and removes fields, keeping the data', async () => {
    await setup();
    const { ids } = (await add()).body as { ids: number[] };
    await post('/create_objects.fcgi', {
      object: 'custom_departments',
      values: [{ name: 'TI', user_id: 1 }],
    });

    // add_field: nullable with default, then NOT NULL requires default
    const added = await post('/object_add_field.fcgi', {
      object: 'custom_departments',
      column_name: 'description',
      name: 'Descrição',
      type: 'TEXT',
    });
    expect(added.status).toBe(200);
    const descId = (added.body.ids as number[])[0];
    expect(
      (await post('/object_add_field.fcgi', {
        object: 'custom_departments', column_name: 'code', name: 'Code', type: 'INTEGER', constraint: 'NOT_NULL',
      })).status,
    ).toBe(400);
    const code = await post('/object_add_field.fcgi', {
      object: 'custom_departments', column_name: 'code', name: 'Code', type: 'INTEGER',
      constraint: 'NOT_NULL', default_value: 7, unique: false,
    });
    expect(code.status).toBe(200);
    // wrong default type / duplicate column / unknown object
    expect(
      (await post('/object_add_field.fcgi', {
        object: 'custom_departments', column_name: 'z', name: 'Z', type: 'INTEGER', default_value: 'x',
      })).status,
    ).toBe(400);
    expect(
      (await post('/object_add_field.fcgi', {
        object: 'custom_departments', column_name: 'name', name: 'N', type: 'TEXT',
      })).status,
    ).toBe(400);
    expect(
      (await post('/object_add_field.fcgi', { object: 'users', column_name: 'z', name: 'Z', type: 'TEXT' })).status,
    ).toBe(400);

    expect((await post('/load_objects.fcgi', { object: 'custom_departments' })).body.custom_departments)
      .toEqual([{ id: '1', name: 'TI', user_id: '1', description: null, code: '7' }]);

    // update_field: rename + relabel keeps the data
    const updated = await post('/object_update_field.fcgi', {
      id: descId, column_name: 'details', type: 'TEXT', constraint: 'NONE', name: 'Descrição Completa',
    });
    expect(updated).toEqual({ status: 200, body: {} });
    await post('/modify_objects.fcgi', { object: 'custom_departments', values: { details: 'big' }, where: { id: 1 } });
    const meta = (await post('/object_metadata.fcgi', { filter: 'custom' })).body
      .custom_departments as { fields: Record<string, unknown> };
    expect(meta.fields.description).toBeUndefined();
    expect(meta.fields.details).toBeDefined();

    // update_field validations
    expect(
      (await post('/object_update_field.fcgi', { id: descId, column_name: 'details', type: 'TEXT' })).status,
    ).toBe(400); // constraint required
    expect((await post('/object_update_field.fcgi', { id: 9999, column_name: 'x', type: 'TEXT', constraint: 'NONE' })).status).toBe(400);
    expect(
      (await post('/object_update_field.fcgi', { id: descId, column_name: 'name', type: 'TEXT', constraint: 'NONE' })).status,
    ).toBe(400); // clashes with an existing column
    expect(
      (await post('/object_update_field.fcgi', { id: descId, column_name: 'details', type: 'TEXT', constraint: 'NONE', unique: true })).status,
    ).toBe(400); // default_value required when unique is set
    expect(
      (await post('/object_update_field.fcgi', { id: descId, column_name: 'details', type: 'TEXT', constraint: 'NONE', unique: true, default_value: '' })).status,
    ).toBe(200);
    await expect(
      post('/create_objects.fcgi', { object: 'custom_departments', values: [{ name: 'a', user_id: 1, details: 'big' }] }),
    ).resolves.toMatchObject({ status: 400 }); // unique now enforced

    // remove_fields
    const removed = await post('/object_remove_fields.fcgi', { ids: [descId, 9999] });
    expect(removed).toEqual({ status: 200, body: { ids: [descId] } });
    expect(
      (await post('/load_objects.fcgi', { object: 'custom_departments', fields: ['details'] })).status,
    ).toBe(400);
    expect((await post('/object_remove_fields.fcgi', { ids: 'x' })).status).toBe(400);

    // remove the table
    expect((await post('/object_remove.fcgi', { ids: [ids[0]] })).body).toEqual({});
    expect((await post('/load_objects.fcgi', { object: 'custom_departments' })).status).toBe(400);
    expect((await post('/object_metadata.fcgi', { filter: 'custom' })).body).toEqual({});
    // the name is free again
    expect((await add()).status).toBe(200);
  });

  it('supports BIGINT and BLOB columns and unique fields', async () => {
    await setup();
    await post('/object_add.fcgi', {
      object: 'custom_files',
      name: 'Files',
      fields: [
        { column_name: 'size', name: 'Size', type: 'BIGINT' },
        { column_name: 'data', name: 'Data', type: 'BLOB' },
        { column_name: 'slug', name: 'Slug', type: 'TEXT', unique: true },
      ],
    });
    const blob = Buffer.from('hello').toString('base64');
    expect(
      (await post('/create_objects.fcgi', {
        object: 'custom_files', values: [{ size: 5000000000, data: blob, slug: 'a' }],
      })).body,
    ).toEqual({ ids: [1] });
    expect((await post('/load_objects.fcgi', { object: 'custom_files' })).body.custom_files).toEqual([
      { id: '1', size: '5000000000', data: blob, slug: 'a' },
    ]);
    expect(
      (await post('/create_objects.fcgi', { object: 'custom_files', values: [{ slug: 'a' }] })).status,
    ).toBe(400);
  });

  it('persists custom objects across restarts in persistent mode', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createDb } = await import('../../db/connection.js');
    const { ObjectStore } = await import('../../repositories/object-store.js');
    const dir = mkdtempSync(join(tmpdir(), 'emulator-custom-'));
    try {
      const file = join(dir, 'state.db');
      const db1 = createDb({ mode: 'persistent', filePath: file });
      const store1 = new ObjectStore(db1);
      const id = store1.custom.add({
        object: 'custom_keep',
        name: 'Keep',
        fields: [{ column_name: 'label', name: 'Label', type: 'TEXT' }],
      });
      await store1.create('custom_keep', [{ label: 'persisted' }]);
      db1.$client.close();

      const db2 = createDb({ mode: 'persistent', filePath: file });
      const store2 = new ObjectStore(db2);
      expect(await store2.load('custom_keep')).toEqual([{ id: '1', label: 'persisted' }]);
      expect(Object.keys(store2.metadata('custom'))).toEqual(['custom_keep']);
      store2.custom.remove([id]);
      db2.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('review hardening', () => {
  const field = { column_name: 'a', name: 'A', type: 'TEXT' };

  it('a custom object named like a scratch table survives a rebuild of another', async () => {
    await setup();
    const foo = await post('/object_add.fcgi', { object: 'foo', name: 'F', fields: [field] });
    await post('/object_add.fcgi', { object: 'foo__rebuild', name: 'R', fields: [field] });
    await post('/create_objects.fcgi', { object: 'foo__rebuild', values: [{ a: 'keep' }] });
    expect(
      (await post('/object_add_field.fcgi', { object: 'foo', column_name: 'b', name: 'B', type: 'TEXT' })).status,
    ).toBe(200);
    expect((await post('/load_objects.fcgi', { object: 'foo__rebuild' })).body.foo__rebuild).toEqual([
      { id: '1', a: 'keep' },
    ]);
    expect(foo.status).toBe(200);
  });

  it('prototype-chain names are 400, not 500', async () => {
    await setup();
    for (const object of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect((await post('/load_objects.fcgi', { object })).status).toBe(400);
      expect((await post('/object_add.fcgi', { object, name: 'x', fields: [field] })).status).toBe(400);
    }
    for (const where of [{ toString: 1 }, { constructor: 1 }, { users: { constructor: 1 } }, { users: { toString: 1 } }]) {
      expect((await post('/load_objects.fcgi', { object: 'users', where })).status).toBe(400);
    }
    expect((await post('/load_objects.fcgi', { object: 'users', fields: ['constructor'] })).status).toBe(400);
    expect((await post('/load_objects.fcgi', { object: 'users', order: ['toString'] })).status).toBe(400);
    expect((await post('/create_objects.fcgi', { object: 'users', values: [{ constructor: 1 }] })).status).toBe(400);
  });

  it('never adopts or drops a custom entry that shadows a built-in table', async () => {
    const h = await setup();
    const db = h.db.$client;
    db.prepare("INSERT INTO custom_objects (id, object, name) VALUES (900, 'users', 'evil')").run();
    db.prepare("INSERT INTO custom_objects (id, object, name) VALUES (901, 'users_groups', 'evil2')").run();
    expect((await post('/object_metadata.fcgi', { filter: 'custom' })).body).toEqual({});
    expect((await post('/object_remove.fcgi', { ids: [900] })).status).toBe(400);
    expect((await post('/object_remove.fcgi', { ids: [901] })).status).toBe(400);
    expect((await post('/load_objects.fcgi', { object: 'users' })).status).toBe(200);
  });

  it('keeps ids monotonic across a rebuild and clears dangling foreign keys', async () => {
    await setup();
    const parent = await post('/object_add.fcgi', { object: 'parent', name: 'P', fields: [field] });
    await post('/object_add.fcgi', {
      object: 'child',
      name: 'C',
      fields: [{ column_name: 'p', name: 'P', type: 'INTEGER', foreign_key: { object: 'parent', field: 'id' } }],
    });
    await post('/create_objects.fcgi', { object: 'parent', values: [{ a: '1' }, { a: '2' }] });
    await post('/destroy_objects.fcgi', { object: 'parent', where: { id: 2 } });
    await post('/object_add_field.fcgi', { object: 'parent', column_name: 'b', name: 'B', type: 'TEXT' });
    expect((await post('/create_objects.fcgi', { object: 'parent', values: [{ a: '3' }] })).body).toEqual({ ids: [3] });

    await post('/object_remove.fcgi', { ids: parent.body.ids as number[] });
    const meta = (await post('/object_metadata.fcgi', { filter: 'custom' })).body.child as {
      fields: Record<string, Record<string, unknown>>;
      joins: unknown;
    };
    expect(meta.fields.p['foreign key']).toBeUndefined();
    expect(meta.joins).toEqual({});
  });

  it('a denied access leaves users.last_access unchanged', async () => {
    const h = await setup();
    const created = await post('/create_objects.fcgi', { object: 'users', values: [{ registration: '1', name: 'A' }] });
    const userId = (created.body.ids as number[])[0];
    await h.container.users.appendAccessLog({ event: '6', device_id: '1', user_id: String(userId), time: '1700000000' });
    const users = (await post('/load_objects.fcgi', { object: 'users' })).body.users as { last_access: string }[];
    expect(users[0].last_access).toBe('0');
  });
});

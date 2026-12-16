/**
 * `GET /api/objects`: the object types the panel's object browser lists (#224).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { OBJECT_REGISTRY } from '../../repositories/object-registry.js';

let h: DeviceHarness;

afterEach(async () => {
  await h.close();
});

interface Column {
  name: string;
  type: string;
  primaryKey: boolean;
  sensitive: boolean;
  blob: boolean;
}
interface ObjectType {
  name: string;
  label: string;
  columns: Column[];
  readOnly: boolean;
  custom: boolean;
  rowCount: number;
}

async function list(): Promise<ObjectType[]> {
  h = await new DeviceHarness().boot();
  const res = await h.panel('GET', '/api/objects');
  expect(res.status).toBe(200);
  return res.body.objects as ObjectType[];
}

describe('GET /api/objects', () => {
  it('lists every registered object type with its columns', async () => {
    const objects = await list();
    expect(objects.map((o) => o.name).sort()).toEqual(Object.keys(OBJECT_REGISTRY).sort());
    const rules = objects.find((o) => o.name === 'access_rules');
    expect(rules?.label).toBe('Regras de acesso');
    expect(rules?.columns).toEqual([
      { name: 'id', type: 'int64', primaryKey: true, sensitive: false, blob: false },
      { name: 'name', type: 'string', primaryKey: false, sensitive: false, blob: false },
      { name: 'type', type: 'int', primaryKey: false, sensitive: false, blob: false },
      { name: 'priority', type: 'int', primaryKey: false, sensitive: false, blob: false },
    ]);
  });

  it('puts the main types first, association tables late and the read-only wiegand_modes last', async () => {
    const names = (await list()).map((o) => o.name);
    expect(names.slice(0, 6)).toEqual(['users', 'groups', 'access_rules', 'portals', 'time_zones', 'access_logs']);
    expect(names.at(-1)).toBe('wiegand_modes');
    expect(names.indexOf('user_groups')).toBeGreaterThan(names.indexOf('contacts'));
    expect(names.indexOf('contacts')).toBeGreaterThan(names.indexOf('actions'));
  });

  it('flags the read-only type, the sensitive columns and the base64 columns', async () => {
    const objects = await list();
    expect(objects.filter((o) => o.readOnly).map((o) => o.name)).toEqual(['wiegand_modes']);
    const users = objects.find((o) => o.name === 'users')!;
    expect(users.columns.filter((c) => c.sensitive).map((c) => c.name)).toEqual([
      'password',
      'salt',
      'panic_password',
      'panic_salt',
    ]);
    expect(users.columns.some((c) => c.name === 'image_path')).toBe(false);
    const templates = objects.find((o) => o.name === 'templates')!;
    expect(templates.columns.find((c) => c.name === 'template')).toMatchObject({ type: 'base64', blob: true });
    const portalActions = objects.find((o) => o.name === 'user_groups')!;
    expect(portalActions.columns.filter((c) => c.primaryKey).map((c) => c.name)).toEqual(['user_id', 'group_id']);
  });

  it('reports the row count and follows writes', async () => {
    const before = await list();
    expect(before.find((o) => o.name === 'users')?.rowCount).toBe(0);
    await h.createUser('Ana');
    await h.createUser('Beto');
    const after = (await h.panel('GET', '/api/objects')).body.objects as ObjectType[];
    expect(after.find((o) => o.name === 'users')?.rowCount).toBe(2);
    expect(after.find((o) => o.name === 'groups')?.rowCount).toBe(0);
  });

  it('includes custom objects, with blob columns, before the association tables', async () => {
    h = await new DeviceHarness().boot();
    const added = await h.post('/object_add.fcgi', {
      object: 'custom_notes',
      name: 'Notas',
      fields: [
        { column_name: 'text', name: 'Texto', type: 'TEXT' },
        { column_name: 'data', name: 'Dados', type: 'BLOB' },
      ],
    });
    expect(added.status).toBe(200);
    const objects = (await h.panel('GET', '/api/objects')).body.objects as ObjectType[];
    const note = objects.find((o) => o.name === 'custom_notes')!;
    expect(note).toMatchObject({ custom: true, readOnly: false, rowCount: 0, label: 'custom_notes' });
    expect(note.columns.map((c) => [c.name, c.type, c.blob])).toEqual([
      ['id', 'int', false],
      ['text', 'string', false],
      ['data', 'base64', true],
    ]);
    const names = objects.map((o) => o.name);
    expect(names.indexOf('custom_notes')).toBeLessThan(names.indexOf('user_groups'));
  });
});

describe('load_objects.fcgi paging and filtering the browser relies on', () => {
  it('pages with limit/offset in id order and filters on one column', async () => {
    h = await new DeviceHarness().boot();
    for (const name of ['Ana', 'Beto', 'Caio', 'Ana Paula']) {
      await h.createUser(name);
    }
    const page = await h.post('/load_objects.fcgi', {
      object: 'users',
      fields: ['id', 'name'],
      order: ['id'],
      limit: 2,
      offset: 2,
    });
    expect((page.body.users as { name: string }[]).map((u) => u.name)).toEqual(['Caio', 'Ana Paula']);

    const filtered = await h.post('/load_objects.fcgi', {
      object: 'users',
      fields: ['id', 'name'],
      where: [{ object: 'users', field: 'name', operator: 'LIKE', value: '%Ana%' }],
    });
    expect((filtered.body.users as { name: string }[]).map((u) => u.name)).toEqual(['Ana', 'Ana Paula']);
  });
});

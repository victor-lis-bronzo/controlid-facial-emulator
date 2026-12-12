/**
 * Registry fidelity tests: the ObjectStore registry is diffed against a fixture
 * of the fields documented in the official "Lista de Objetos" page, and the
 * documented uniqueness / defaults / read-only rules are exercised end to end.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DrizzleDb } from '../db/connection.js';
import { DOCUMENTED_OBJECTS } from './documented-objects.js';
import { ValidationError } from './errors.js';
import { OBJECT_REGISTRY } from './object-registry.js';
import { ObjectStore } from './object-store.js';

describe('registry vs documented fields', () => {
  it('registers exactly the documented objects', () => {
    expect(Object.keys(OBJECT_REGISTRY).sort()).toEqual(Object.keys(DOCUMENTED_OBJECTS).sort());
  });

  for (const [object, fields] of Object.entries(DOCUMENTED_OBJECTS)) {
    it(`${object}: columns match the documented fields`, () => {
      expect(Object.keys(OBJECT_REGISTRY[object].columns).sort()).toEqual(
        Object.keys(fields).sort(),
      );
    });
  }

  it('never exposes the internal users.image_path column', () => {
    expect(OBJECT_REGISTRY.users.columns.image_path).toBeUndefined();
  });
});

describe('documented constraints, defaults and lookups', () => {
  let db: DrizzleDb;
  let store: ObjectStore;

  beforeEach(() => {
    db = createDb({ mode: 'ephemeral' });
    store = new ObjectStore(db);
  });
  afterEach(() => {
    db.$client.close();
  });

  it('enforces documented unique fields', async () => {
    await store.create('cards', [{ value: '123', user_id: '1' }]);
    await expect(store.create('cards', [{ value: '123', user_id: '2' }])).rejects.toThrowError(
      ValidationError,
    );
    await store.create('qrcodes', [{ value: 'abc', user_id: '1' }]);
    await expect(store.create('qrcodes', [{ value: 'abc', user_id: '2' }])).rejects.toThrowError(
      ValidationError,
    );
    await store.create('uhf_tags', [{ value: 'CAFE', user_id: '1' }]);
    await expect(store.create('uhf_tags', [{ value: 'CAFE', user_id: '2' }])).rejects.toThrowError(
      ValidationError,
    );
    await store.create('pins', [{ value: '1111', user_id: '1' }]);
    await expect(store.create('pins', [{ value: '1111', user_id: '2' }])).rejects.toThrowError(
      ValidationError,
    );
    // one PIN per user
    await expect(store.create('pins', [{ value: '2222', user_id: '1' }])).rejects.toThrowError(
      ValidationError,
    );
  });

  it('applies documented defaults on create', async () => {
    const { ids } = await store.create('users', [{ registration: '1', name: 'A' }]);
    const [user] = await store.load('users', { id: ids[0] });
    expect(user).toMatchObject({
      salt: '',
      begin_time: '0',
      end_time: '0',
      image_timestamp: '0',
      last_access: '0',
      expires: '0',
      panic_password: '',
      panic_salt: '',
      user_type_id: null,
    });

    await store.create('cards', [{ value: '1', user_id: '1' }]);
    expect((await store.load('cards'))[0]).toMatchObject({ credential_type: '0', secret: '' });
    await store.create('pins', [{ value: '1', user_id: '1' }]);
    expect((await store.load('pins'))[0]).toMatchObject({ pin_type: '0' });
    await store.create('groups', [{ name: 'G' }]);
    expect((await store.load('groups'))[0]).toMatchObject({ identification_mode: null });
    await store.create('access_logs', [{ time: '1', event: '7', device_id: '1' }]);
    expect((await store.load('access_logs'))[0]).toMatchObject({
      log_type_id: '-1',
      qrcode_value: '',
      uhf_tag: '',
      pin_value: '',
      confidence: '0',
      mask: '0',
    });
  });

  it('stores and filters the new documented columns', async () => {
    await store.create('portals', [{ name: 'P', area_from_id: 1, area_to_id: 2 }]);
    expect(await store.load('portals', { area_to_id: 2 })).toHaveLength(1);
    await store.create('access_rules', [{ name: 'R', type: 0, priority: 5 }]);
    expect(await store.load('access_rules', { type: 0 })).toHaveLength(1);
    await store.create('timed_alarms', [
      { name: 'T', time: '3600', sun: '0', mon: '1', tue: '1', wed: '1', thu: '1', fri: '1', sat: '0' },
    ]);
    expect(await store.load('timed_alarms', { time: '3600' })).toHaveLength(1);
    await store.create('devices', [{ name: 'D', ip: '1.2.3.4', public_key: 'AAAA' }]);
    expect((await store.load('devices'))[0]).toMatchObject({ public_key: 'AAAA' });
    await store.create('contacts', [{ name: 'C', number: '100', info: 'x', user_id: 3 }]);
    expect((await store.load('contacts'))[0]).toMatchObject({ info: 'x', user_id: '3' });
    await store.create('network_interlocking_rules', [
      { ip: '1.1.1.1', login: 'l', password: 'p', portal_name: 'n', enabled: '1', port: '8080' },
    ]);
    expect((await store.load('network_interlocking_rules'))[0]).toMatchObject({ port: '8080' });
    await store.create('scheduled_unlocks', [{ name: 'S', timestamp: 99 }]);
    expect((await store.load('scheduled_unlocks'))[0]).toMatchObject({ timestamp: '99' });
    await store.create('sec_boxs', [{ id: 65793, give_up_enabled: '1', rex_mode: '0' }]);
    expect((await store.load('sec_boxs'))[0]).toMatchObject({ give_up_enabled: '1', rex_mode: '0' });
  });

  describe('wiegand_modes (read-only lookup)', () => {
    it('is seeded and filterable', async () => {
      const all = await store.load('wiegand_modes');
      expect(all.length).toBeGreaterThan(0);
      const w26 = await store.load('wiegand_modes', { name: '26' });
      expect(w26[0]).toMatchObject({ size: '26', inverted_facility: '0', inverted_card: '0' });
      expect(Object.keys(w26[0]).sort()).toEqual(
        Object.keys(DOCUMENTED_OBJECTS.wiegand_modes).sort(),
      );
    });

    it('rejects create, modify, destroy and upsert', async () => {
      await expect(store.create('wiegand_modes', [{ name: 'x', size: 1 }])).rejects.toThrowError(
        /read-only/,
      );
      await expect(store.modify('wiegand_modes', { name: 'x' }, { id: 1 })).rejects.toThrowError(
        ValidationError,
      );
      await expect(store.destroy('wiegand_modes', { id: 1 })).rejects.toThrowError(ValidationError);
      await expect(
        store.createOrModify('wiegand_modes', [{ id: 1, name: 'x' }]),
      ).rejects.toThrowError(ValidationError);
      expect(await store.load('wiegand_modes', { id: 1 })).toHaveLength(1);
    });
  });

  describe('group_compatibility is one-directional', () => {
    it('stores each direction as its own record', async () => {
      await store.create('group_compatibility', [{ group_id: 1, compatible_group_id: 2 }]);
      expect(await store.load('group_compatibility', { group_id: 1, compatible_group_id: 2 })).toHaveLength(1);
      expect(await store.load('group_compatibility', { group_id: 2, compatible_group_id: 1 })).toEqual([]);
      await store.create('group_compatibility', [{ group_id: 2, compatible_group_id: 1 }]);
      expect(await store.load('group_compatibility')).toHaveLength(2);
      await expect(
        store.create('group_compatibility', [{ group_id: 1, compatible_group_id: 2 }]),
      ).rejects.toThrowError(ValidationError);
    });
  });

  describe.each([
    ['scheduled_unlock_access_rules', { scheduled_unlock_id: 1, access_rule_id: 2 }, { access_rule_id: '2' }],
    ['contact_contact_groups', { contact_id: 1, contact_group_id: 2 }, { contact_id: '1' }],
  ])('%s (association)', (object, record, filter) => {
    it('create/load/destroy and rejects duplicates', async () => {
      await store.create(object, [record]);
      expect(await store.load(object, filter)).toEqual([
        Object.fromEntries(Object.entries(record).map(([k, v]) => [k, String(v)])),
      ]);
      await expect(store.create(object, [record])).rejects.toThrowError(ValidationError);
      expect((await store.destroy(object, filter)).changes).toBe(1);
      expect(await store.load(object)).toEqual([]);
    });
  });

  it('contact_groups and kiosk_buttons support the documented fields', async () => {
    await store.create('contact_groups', [{ name: 'Root', description: 'd', parent_id: null }]);
    await store.create('contact_groups', [{ name: 'Child', description: 'd2', parent_id: 1 }]);
    expect((await store.load('contact_groups', { parent_id: 1 }))[0]).toMatchObject({ name: 'Child' });
    await store.create('kiosk_buttons', [
      {
        color: '#ff0000',
        text: 'Hi',
        text_color: '#ffffff',
        font: 'Arial',
        icon_name: 'i',
        action: 'directory',
        font_size: 12,
        icon_width: 24,
        icon_height: 24,
      },
    ]);
    expect((await store.load('kiosk_buttons'))[0]).toMatchObject({ action: 'directory', font_size: '12' });
    expect((await store.modify('kiosk_buttons', { text: 'Bye' }, { id: 1 })).changes).toBe(1);
    expect((await store.destroy('kiosk_buttons', { id: 1 })).changes).toBe(1);
  });

  it('actions use `id` as their primary key', async () => {
    const { ids } = await store.create('actions', [
      { name: 'Open', action: 'open.sh', parameters: '', run_at: '0' },
    ]);
    expect(ids).toEqual([1]);
    expect((await store.load('actions', { id: 1 }))[0]).toMatchObject({ id: '1' });
  });
});

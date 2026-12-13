/**
 * Unit tests for {@link ObjectStore} and {@link UserRepository} edge cases.
 *
 * Covers (Req 4.2, 4.3, 4.5):
 *   - Empty store / no-match filter → empty collection (4.2).
 *   - Unrecognized/invalid filter parameter → ValidationError naming it (4.5).
 *   - Biometry returns structured synthetic data (4.3).
 *   - create + load + modify + destroy happy path for `users`.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createDb, type DrizzleDb } from '../db/connection.js';
import { ObjectStore } from './object-store.js';
import { UserRepository } from './user-repository.js';
import { InMemoryPhotoStorage } from './photo-storage-memory.js';
import { ValidationError } from './errors.js';
import { groups, portals, accessRules, timeZones } from '../db/schema.js';

describe('ObjectStore', () => {
  let db: DrizzleDb;
  let store: ObjectStore;

  beforeEach(() => {
    db = createDb({ mode: 'ephemeral' });
    store = new ObjectStore(db);
  });

  afterEach(() => {
    db.$client.close();
  });

  describe('load — empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('access_logs');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('access_logs', [
        { time: '1000', event: '7', device_id: '1', user_id: '8' },
      ]);
      const rows = await store.load('access_logs', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('access_logs', [
        { time: '1000', event: '7', device_id: '1' },
      ]);
      await expect(
        store.load('access_logs', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('access_logs', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });

    it('exposes the rejected parameter name on the error', async () => {
      let caught: unknown;
      try {
        await store.load('users', { bogus_field: 1 });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as ValidationError).parameter).toBe('bogus_field');
    });

    it('throws ValidationError for an unknown object type', async () => {
      await expect(store.load('widgets')).rejects.toThrowError(ValidationError);
      await expect(store.load('widgets')).rejects.toThrowError(/widgets/);
    });
  });

  describe('users CRUD happy path', () => {
    it('creates, loads, modifies, and destroys users', async () => {
      // create
      const created = await store.create('users', [
        { registration: '0123', name: 'Walter White', password: 'Heisenberg' },
        { registration: '0456', name: 'Jesse Pinkman', password: null },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('users');
      expect(all).toHaveLength(2);
      const walter = all.find((u) => u.name === 'Walter White');
      expect(walter).toMatchObject({
        registration: '0123',
        name: 'Walter White',
        password: 'Heisenberg',
      });
      // id is returned as a string (device wire shape)
      expect(typeof walter?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('users', {
        registration: '0123',
        name: 'Walter White',
      });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ name: 'Walter White' });

      // modify
      const modified = await store.modify(
        'users',
        { name: 'Heisenberg' },
        { registration: '0123' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('users', { registration: '0123' });
      expect(afterModify[0]).toMatchObject({ name: 'Heisenberg' });

      // destroy
      const destroyed = await store.destroy('users', { registration: '0456' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('users');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Heisenberg' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('users', [{ registration: '1', name: 'A', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — change_logs empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('change_logs');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('change_logs', [
        { operation_type: 'insert', table_name: 'users', table_id: '1', timestamp: '1000' },
      ]);
      const rows = await store.load('change_logs', { table_name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — change_logs filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('change_logs', [
        { operation_type: 'insert', table_name: 'users', table_id: '1', timestamp: '1000' },
      ]);
      await expect(
        store.load('change_logs', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('change_logs', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('change_logs CRUD happy path', () => {
    it('creates, loads, modifies, and destroys change_logs', async () => {
      // create
      const created = await store.create('change_logs', [
        { operation_type: 'insert', table_name: 'users', table_id: '1', timestamp: '1000' },
        { operation_type: 'update', table_name: 'cards', table_id: '2', timestamp: '2000' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('change_logs');
      expect(all).toHaveLength(2);
      const insert = all.find((r) => r.operation_type === 'insert');
      expect(insert).toMatchObject({
        operation_type: 'insert',
        table_name: 'users',
        table_id: '1',
        timestamp: '1000',
      });
      // id is returned as a string (device wire shape)
      expect(typeof insert?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('change_logs', {
        table_name: 'users',
        operation_type: 'insert',
      });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ table_name: 'users' });

      // modify
      const modified = await store.modify(
        'change_logs',
        { operation_type: 'delete' },
        { table_name: 'users' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('change_logs', { table_name: 'users' });
      expect(afterModify[0]).toMatchObject({ operation_type: 'delete' });

      // destroy
      const destroyed = await store.destroy('change_logs', { table_name: 'cards' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('change_logs');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ table_name: 'users' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('change_logs', [
          { operation_type: 'insert', table_name: 'users', table_id: '1', timestamp: '1000', nope: 'x' },
        ]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — templates empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('templates');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('templates', [
        { finger_type: '0', template: 'YmFzZTY0', user_id: '1' },
      ]);
      const rows = await store.load('templates', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — templates filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('templates', [
        { finger_type: '0', template: 'YmFzZTY0', user_id: '1' },
      ]);
      await expect(
        store.load('templates', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('templates', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('templates CRUD happy path', () => {
    it('creates, loads, modifies, and destroys templates', async () => {
      // create
      const created = await store.create('templates', [
        { finger_type: '0', finger_position: null, template: 'YmFzZTY0LW9uZQ==', user_id: '1' },
        { finger_type: '1', finger_position: '2', template: 'YmFzZTY0LXR3bw==', user_id: '2' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('templates');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({
        finger_type: '0',
        template: 'YmFzZTY0LW9uZQ==',
        user_id: '1',
      });
      expect(first?.finger_position ?? null).toBeNull();
      // id is returned as a string (device wire shape)
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('templates', {
        user_id: '2',
        finger_type: '1',
      });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ user_id: '2' });

      // modify
      const modified = await store.modify(
        'templates',
        { finger_type: '0' },
        { user_id: '2' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('templates', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ finger_type: '0' });

      // destroy
      const destroyed = await store.destroy('templates', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('templates');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('templates', [{ finger_type: '0', user_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — cards empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('cards');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('cards', [{ value: '123456', user_id: '1' }]);
      const rows = await store.load('cards', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — cards filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('cards', [{ value: '123456', user_id: '1' }]);
      await expect(
        store.load('cards', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('cards', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('cards CRUD happy path', () => {
    it('creates, loads, modifies, and destroys cards', async () => {
      // create
      const created = await store.create('cards', [
        { value: '111111', user_id: '1' },
        { value: '222222', user_id: '2' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('cards');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ value: '111111', user_id: '1' });
      // id is returned as a string (device wire shape)
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('cards', { user_id: '2', value: '222222' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ user_id: '2' });

      // modify
      const modified = await store.modify('cards', { value: '333333' }, { user_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('cards', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ value: '333333' });

      // destroy
      const destroyed = await store.destroy('cards', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('cards');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('cards', [{ value: '1', user_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — qrcodes empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('qrcodes');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('qrcodes', [{ value: 'qr-abc', user_id: '1' }]);
      const rows = await store.load('qrcodes', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — qrcodes filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('qrcodes', [{ value: 'qr-abc', user_id: '1' }]);
      await expect(
        store.load('qrcodes', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('qrcodes', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('qrcodes CRUD happy path', () => {
    it('creates, loads, modifies, and destroys qrcodes', async () => {
      // create
      const created = await store.create('qrcodes', [
        { value: 'qr-one', user_id: '1' },
        { value: 'qr-two', user_id: '2' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('qrcodes');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ value: 'qr-one', user_id: '1' });
      // id is returned as a string (device wire shape)
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('qrcodes', { user_id: '2', value: 'qr-two' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ user_id: '2' });

      // modify
      const modified = await store.modify('qrcodes', { value: 'qr-changed' }, { user_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('qrcodes', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ value: 'qr-changed' });

      // destroy
      const destroyed = await store.destroy('qrcodes', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('qrcodes');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('qrcodes', [{ value: '1', user_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — uhf_tags empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('uhf_tags');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('uhf_tags', [{ value: 'tag-abc', user_id: '1' }]);
      const rows = await store.load('uhf_tags', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — uhf_tags filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('uhf_tags', [{ value: 'tag-abc', user_id: '1' }]);
      await expect(
        store.load('uhf_tags', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('uhf_tags', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('uhf_tags CRUD happy path', () => {
    it('creates, loads, modifies, and destroys uhf_tags', async () => {
      // create
      const created = await store.create('uhf_tags', [
        { value: 'tag-one', user_id: '1' },
        { value: 'tag-two', user_id: '2' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('uhf_tags');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ value: 'tag-one', user_id: '1' });
      // id is returned as a string (device wire shape)
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('uhf_tags', { user_id: '2', value: 'tag-two' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ user_id: '2' });

      // modify
      const modified = await store.modify('uhf_tags', { value: 'tag-changed' }, { user_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('uhf_tags', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ value: 'tag-changed' });

      // destroy
      const destroyed = await store.destroy('uhf_tags', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('uhf_tags');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('uhf_tags', [{ value: '1', user_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — pins empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('pins');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('pins', [{ value: '1234', user_id: '1' }]);
      const rows = await store.load('pins', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — pins filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('pins', [{ value: '1234', user_id: '1' }]);
      await expect(
        store.load('pins', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('pins', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('pins CRUD happy path', () => {
    it('creates, loads, modifies, and destroys pins', async () => {
      // create
      const created = await store.create('pins', [
        { value: '1111', user_id: '1' },
        { value: '2222', user_id: '2' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('pins');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ value: '1111', user_id: '1' });
      // id is returned as a string (device wire shape)
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('pins', { user_id: '2', value: '2222' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ user_id: '2' });

      // modify
      const modified = await store.modify('pins', { value: '3333' }, { user_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('pins', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ value: '3333' });

      // destroy
      const destroyed = await store.destroy('pins', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('pins');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('pins', [{ value: '1', user_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — alarm_zones empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('alarm_zones');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('alarm_zones', [
        { zone: '1', enabled: '1', active_level: '1', alarm_delay: '0' },
      ]);
      const rows = await store.load('alarm_zones', { zone: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — alarm_zones filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('alarm_zones', [
        { zone: '1', enabled: '1', active_level: '1', alarm_delay: '0' },
      ]);
      await expect(
        store.load('alarm_zones', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('alarm_zones', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('alarm_zones CRUD happy path', () => {
    it('creates, loads, modifies, and destroys alarm_zones', async () => {
      // create — `zone` is the device-assigned identifier, not store-generated
      const created = await store.create('alarm_zones', [
        { zone: '1', enabled: '1', active_level: '1', alarm_delay: '0' },
        { zone: '2', enabled: '0', active_level: '0', alarm_delay: '5' },
      ]);
      expect(created.ids).toEqual([1, 2]);

      // load all
      const all = await store.load('alarm_zones');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.zone === '1');
      expect(first).toMatchObject({ zone: '1', enabled: '1', active_level: '1', alarm_delay: '0' });

      // load filtered (AND semantics)
      const filtered = await store.load('alarm_zones', { zone: '2', enabled: '0' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ zone: '2' });

      // modify
      const modified = await store.modify('alarm_zones', { enabled: '1' }, { zone: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('alarm_zones', { zone: '2' });
      expect(afterModify[0]).toMatchObject({ enabled: '1' });

      // destroy
      const destroyed = await store.destroy('alarm_zones', { zone: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('alarm_zones');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ zone: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('alarm_zones', [
          { zone: '1', enabled: '1', active_level: '1', alarm_delay: '0', nope: 'x' },
        ]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — user_roles empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('user_roles');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('user_roles', [{ user_id: '1', role: '1' }]);
      const rows = await store.load('user_roles', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — user_roles filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('user_roles', [{ user_id: '1', role: '1' }]);
      await expect(
        store.load('user_roles', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('user_roles', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('user_roles CRUD happy path', () => {
    it('creates, loads, modifies, and destroys user_roles', async () => {
      // create — `user_id` is the device-assigned identifier, not store-generated
      const created = await store.create('user_roles', [
        { user_id: '1', role: '1' },
        { user_id: '2', role: '0' },
      ]);
      expect(created.ids).toEqual([1, 2]);

      // load all
      const all = await store.load('user_roles');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ user_id: '1', role: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('user_roles', { user_id: '2', role: '0' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ user_id: '2' });

      // modify
      const modified = await store.modify('user_roles', { role: '1' }, { user_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('user_roles', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ role: '1' });

      // destroy
      const destroyed = await store.destroy('user_roles', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('user_roles');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('user_roles', [{ user_id: '1', role: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — scheduled_unlocks empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('scheduled_unlocks');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('scheduled_unlocks', [{ name: 'Lunch break' }]);
      const rows = await store.load('scheduled_unlocks', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — scheduled_unlocks filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('scheduled_unlocks', [{ name: 'Lunch break' }]);
      await expect(
        store.load('scheduled_unlocks', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('scheduled_unlocks', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('scheduled_unlocks CRUD happy path', () => {
    it('creates, loads, modifies, and destroys scheduled_unlocks', async () => {
      // create
      const created = await store.create('scheduled_unlocks', [
        { name: 'Lunch break', message: 'Door open for lunch' },
        { name: 'Holiday', message: null },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('scheduled_unlocks');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'Lunch break');
      expect(first).toMatchObject({ name: 'Lunch break', message: 'Door open for lunch' });
      expect(typeof first?.id).toBe('string');
      const second = all.find((r) => r.name === 'Holiday');
      expect(second?.message ?? null).toBeNull();

      // load filtered (AND semantics)
      const filtered = await store.load('scheduled_unlocks', { name: 'Holiday' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify(
        'scheduled_unlocks',
        { message: 'Now with a message' },
        { name: 'Holiday' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('scheduled_unlocks', { name: 'Holiday' });
      expect(afterModify[0]).toMatchObject({ message: 'Now with a message' });

      // destroy
      const destroyed = await store.destroy('scheduled_unlocks', { name: 'Lunch break' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('scheduled_unlocks');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Holiday' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('scheduled_unlocks', [{ name: 'x', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — actions empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('actions');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('actions', [
        { id: '1', name: 'Open door', action: 'open.sh', parameters: '', run_at: '0' },
      ]);
      const rows = await store.load('actions', { id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — actions filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('actions', [
        { id: '1', name: 'Open door', action: 'open.sh', parameters: '', run_at: '0' },
      ]);
      await expect(
        store.load('actions', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('actions', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('actions CRUD happy path', () => {
    it('creates, loads, modifies, and destroys actions', async () => {
      // create — `id` is the device-assigned identifier, not store-generated
      const created = await store.create('actions', [
        { id: '1', name: 'Open door', action: 'open.sh', parameters: '', run_at: '0' },
        { id: '2', name: 'Close door', action: 'close.sh', parameters: '', run_at: '1' },
      ]);
      expect(created.ids).toEqual([1, 2]);

      // load all
      const all = await store.load('actions');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.id === '1');
      expect(first).toMatchObject({ id: '1', name: 'Open door', action: 'open.sh' });

      // load filtered (AND semantics)
      const filtered = await store.load('actions', { id: '2', run_at: '1' });
      expect(filtered).toHaveLength(1);
      expect(filtered[0]).toMatchObject({ id: '2' });

      // modify
      const modified = await store.modify('actions', { run_at: '2' }, { id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('actions', { id: '2' });
      expect(afterModify[0]).toMatchObject({ run_at: '2' });

      // destroy
      const destroyed = await store.destroy('actions', { id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('actions');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('actions', [
          { id: '1', name: 'x', action: 'x', parameters: '', run_at: '0', nope: 'x' },
        ]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — areas empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('areas');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('areas', [{ name: 'Warehouse' }]);
      const rows = await store.load('areas', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — areas filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('areas', [{ name: 'Warehouse' }]);
      await expect(
        store.load('areas', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('areas', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('areas CRUD happy path', () => {
    it('creates, loads, modifies, and destroys areas', async () => {
      // create
      const created = await store.create('areas', [{ name: 'Warehouse' }, { name: 'Office' }]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('areas');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'Warehouse');
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('areas', { name: 'Office' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('areas', { name: 'HQ' }, { name: 'Office' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('areas', { name: 'HQ' });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('areas', { name: 'Warehouse' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('areas');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'HQ' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('areas', [{ name: 'x', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — time_spans empty and no-match (Req 4.2)', () => {
    const baseSpan = {
      time_zone_id: '1',
      start: '0',
      end: '3600',
      sun: '1',
      mon: '1',
      tue: '1',
      wed: '1',
      thu: '1',
      fri: '1',
      sat: '1',
      hol1: '0',
      hol2: '0',
      hol3: '0',
    };

    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('time_spans');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('time_spans', [baseSpan]);
      const rows = await store.load('time_spans', { time_zone_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — time_spans filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('time_spans', [
        {
          time_zone_id: '1',
          start: '0',
          end: '3600',
          sun: '1',
          mon: '1',
          tue: '1',
          wed: '1',
          thu: '1',
          fri: '1',
          sat: '1',
          hol1: '0',
          hol2: '0',
          hol3: '0',
        },
      ]);
      await expect(
        store.load('time_spans', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('time_spans', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('time_spans CRUD happy path', () => {
    const span1 = {
      time_zone_id: '1',
      start: '0',
      end: '3600',
      sun: '1',
      mon: '1',
      tue: '1',
      wed: '1',
      thu: '1',
      fri: '1',
      sat: '1',
      hol1: '0',
      hol2: '0',
      hol3: '0',
    };
    const span2 = { ...span1, time_zone_id: '2', sun: '0' };

    it('creates, loads, modifies, and destroys time_spans', async () => {
      // create
      const created = await store.create('time_spans', [span1, span2]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('time_spans');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.time_zone_id === '1');
      expect(first).toMatchObject(span1);
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('time_spans', { time_zone_id: '2', sun: '0' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('time_spans', { end: '7200' }, { time_zone_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('time_spans', { time_zone_id: '2' });
      expect(afterModify[0]).toMatchObject({ end: '7200' });

      // destroy
      const destroyed = await store.destroy('time_spans', { time_zone_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('time_spans');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ time_zone_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('time_spans', [{ ...span1, nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — contingency_cards empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('contingency_cards');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('contingency_cards', [{ value: '123456' }]);
      const rows = await store.load('contingency_cards', { value: '999999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — contingency_cards filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('contingency_cards', [{ value: '123456' }]);
      await expect(
        store.load('contingency_cards', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('contingency_cards', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('contingency_cards CRUD happy path', () => {
    it('creates, loads, modifies, and destroys contingency_cards', async () => {
      // create
      const created = await store.create('contingency_cards', [
        { value: '111111' },
        { value: '222222' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('contingency_cards');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.value === '111111');
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('contingency_cards', { value: '222222' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify(
        'contingency_cards',
        { value: '333333' },
        { value: '222222' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('contingency_cards', { value: '333333' });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('contingency_cards', { value: '111111' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('contingency_cards');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ value: '333333' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('contingency_cards', [{ value: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — holidays empty and no-match (Req 4.2)', () => {
    const baseHoliday = {
      name: 'New Year',
      start: '0',
      end: '86400',
      hol1: '1',
      hol2: '0',
      hol3: '0',
      repeats: '1',
    };

    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('holidays');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('holidays', [baseHoliday]);
      const rows = await store.load('holidays', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — holidays filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('holidays', [
        { name: 'New Year', start: '0', end: '86400', hol1: '1', hol2: '0', hol3: '0', repeats: '1' },
      ]);
      await expect(
        store.load('holidays', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('holidays', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('holidays CRUD happy path', () => {
    const holiday1 = {
      name: 'New Year',
      start: '0',
      end: '86400',
      hol1: '1',
      hol2: '0',
      hol3: '0',
      repeats: '1',
    };
    const holiday2 = { ...holiday1, name: 'Labor Day', hol1: '0', hol2: '1' };

    it('creates, loads, modifies, and destroys holidays', async () => {
      // create
      const created = await store.create('holidays', [holiday1, holiday2]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('holidays');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'New Year');
      expect(first).toMatchObject(holiday1);
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('holidays', { name: 'Labor Day', hol2: '1' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('holidays', { repeats: '0' }, { name: 'Labor Day' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('holidays', { name: 'Labor Day' });
      expect(afterModify[0]).toMatchObject({ repeats: '0' });

      // destroy
      const destroyed = await store.destroy('holidays', { name: 'New Year' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('holidays');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Labor Day' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('holidays', [{ ...holiday1, nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — alarm_logs empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('alarm_logs');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('alarm_logs', [{ event: '1', cause: '3', time: '1000' }]);
      const rows = await store.load('alarm_logs', { cause: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — alarm_logs filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('alarm_logs', [{ event: '1', cause: '3', time: '1000' }]);
      await expect(
        store.load('alarm_logs', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('alarm_logs', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('alarm_logs CRUD happy path', () => {
    it('creates, loads, modifies, and destroys alarm_logs', async () => {
      // create
      const created = await store.create('alarm_logs', [
        { event: '1', cause: '3', user_id: '5', time: '1000', access_log_id: '10', door_id: '1' },
        { event: '2', cause: '7', user_id: null, time: '2000', access_log_id: null, door_id: null },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('alarm_logs');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.event === '1');
      expect(first).toMatchObject({ event: '1', cause: '3', user_id: '5', time: '1000' });
      expect(typeof first?.id).toBe('string');
      const second = all.find((r) => r.event === '2');
      expect(second?.user_id ?? null).toBeNull();

      // load filtered (AND semantics)
      const filtered = await store.load('alarm_logs', { event: '2', cause: '7' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('alarm_logs', { cause: '9' }, { event: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('alarm_logs', { event: '2' });
      expect(afterModify[0]).toMatchObject({ cause: '9' });

      // destroy
      const destroyed = await store.destroy('alarm_logs', { event: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('alarm_logs');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ event: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('alarm_logs', [{ event: '1', cause: '3', time: '1000', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — devices empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('devices');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('devices', [{ name: 'Front door', ip: '192.168.0.10' }]);
      const rows = await store.load('devices', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — devices filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('devices', [{ name: 'Front door', ip: '192.168.0.10' }]);
      await expect(
        store.load('devices', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('devices', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('devices CRUD happy path', () => {
    it('creates, loads, modifies, and destroys devices', async () => {
      // create
      const created = await store.create('devices', [
        { name: 'Front door', ip: '192.168.0.10' },
        { name: 'Back door', ip: '192.168.0.11' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('devices');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'Front door');
      expect(first).toMatchObject({ name: 'Front door', ip: '192.168.0.10' });
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('devices', { name: 'Back door', ip: '192.168.0.11' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('devices', { ip: '192.168.0.99' }, { name: 'Back door' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('devices', { name: 'Back door' });
      expect(afterModify[0]).toMatchObject({ ip: '192.168.0.99' });

      // destroy
      const destroyed = await store.destroy('devices', { name: 'Front door' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('devices');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Back door' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('devices', [{ name: 'x', ip: '0.0.0.0', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — catra_infos empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('catra_infos');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('catra_infos', [{ left_turns: '10' }]);
      const rows = await store.load('catra_infos', { left_turns: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — catra_infos filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('catra_infos', [{ left_turns: '10' }]);
      await expect(
        store.load('catra_infos', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('catra_infos', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('catra_infos CRUD happy path', () => {
    it('creates, loads, modifies, and destroys catra_infos', async () => {
      // create
      const created = await store.create('catra_infos', [
        { left_turns: '10', right_turns: '5', entrance_turns: '8', exit_turns: '7' },
        { left_turns: null, right_turns: null, entrance_turns: null, exit_turns: null },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('catra_infos');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.left_turns === '10');
      expect(first).toMatchObject({ left_turns: '10', right_turns: '5' });
      expect(typeof first?.id).toBe('string');
      const second = all.find((r) => r.left_turns === null);
      expect(second).toBeDefined();

      // load filtered (AND semantics)
      const filtered = await store.load('catra_infos', { left_turns: '10', right_turns: '5' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('catra_infos', { left_turns: '99' }, { left_turns: '10' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('catra_infos', { left_turns: '99' });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('catra_infos', { left_turns: '99' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('catra_infos');
      expect(remaining).toHaveLength(1);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('catra_infos', [{ left_turns: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — log_types empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('log_types');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('log_types', [{ name: 'Access Granted' }]);
      const rows = await store.load('log_types', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — log_types filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('log_types', [{ name: 'Access Granted' }]);
      await expect(
        store.load('log_types', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('log_types', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('log_types CRUD happy path', () => {
    it('creates, loads, modifies, and destroys log_types', async () => {
      // create
      const created = await store.create('log_types', [
        { name: 'Access Granted' },
        { name: 'Access Denied' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('log_types');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'Access Granted');
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('log_types', { name: 'Access Denied' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('log_types', { name: 'Denied' }, { name: 'Access Denied' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('log_types', { name: 'Denied' });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('log_types', { name: 'Access Granted' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('log_types');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Denied' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('log_types', [{ name: 'x', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — sec_boxs empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('sec_boxs');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('sec_boxs', [{ id: '65793', name: 'SecBox 1' }]);
      const rows = await store.load('sec_boxs', { id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — sec_boxs filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('sec_boxs', [{ id: '65793', name: 'SecBox 1' }]);
      await expect(
        store.load('sec_boxs', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('sec_boxs', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('sec_boxs CRUD happy path', () => {
    it('creates, loads, modifies, and destroys sec_boxs', async () => {
      // create — `id` is a device-assigned constant, not store-generated
      const created = await store.create('sec_boxs', [
        { id: '65793', version: '1', name: 'SecBox 1', enabled: '1' },
      ]);
      expect(created.ids).toEqual([65793]);

      // load all
      const all = await store.load('sec_boxs');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ id: '65793', name: 'SecBox 1', enabled: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('sec_boxs', { id: '65793', enabled: '1' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('sec_boxs', { enabled: '0' }, { id: '65793' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('sec_boxs', { id: '65793' });
      expect(afterModify[0]).toMatchObject({ enabled: '0' });

      // destroy
      const destroyed = await store.destroy('sec_boxs', { id: '65793' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('sec_boxs');
      expect(remaining).toHaveLength(0);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('sec_boxs', [{ id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — contacts empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('contacts');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('contacts', [{ name: 'Security', number: '911' }]);
      const rows = await store.load('contacts', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — contacts filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('contacts', [{ name: 'Security', number: '911' }]);
      await expect(
        store.load('contacts', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('contacts', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('contacts CRUD happy path', () => {
    it('creates, loads, modifies, and destroys contacts', async () => {
      // create
      const created = await store.create('contacts', [
        { name: 'Security', number: '911' },
        { name: 'Reception', number: null },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('contacts');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'Security');
      expect(first).toMatchObject({ name: 'Security', number: '911' });
      expect(typeof first?.id).toBe('string');
      const second = all.find((r) => r.name === 'Reception');
      expect(second?.number ?? null).toBeNull();

      // load filtered (AND semantics)
      const filtered = await store.load('contacts', { name: 'Reception' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('contacts', { number: '100' }, { name: 'Reception' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('contacts', { name: 'Reception' });
      expect(afterModify[0]).toMatchObject({ number: '100' });

      // destroy
      const destroyed = await store.destroy('contacts', { name: 'Security' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('contacts');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Reception' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('contacts', [{ name: 'x', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — timed_alarms empty and no-match (Req 4.2)', () => {
    const baseAlarm = {
      name: 'Morning bell',
      time: '28800',
      sun: '0',
      mon: '1',
      tue: '1',
      wed: '1',
      thu: '1',
      fri: '1',
      sat: '0',
    };

    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('timed_alarms');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('timed_alarms', [baseAlarm]);
      const rows = await store.load('timed_alarms', { name: 'nonexistent' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — timed_alarms filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('timed_alarms', [
        { name: 'Morning bell', time: '28800', sun: '0', mon: '1', tue: '1', wed: '1', thu: '1', fri: '1', sat: '0' },
      ]);
      await expect(
        store.load('timed_alarms', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('timed_alarms', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('timed_alarms CRUD happy path', () => {
    const alarm1 = {
      name: 'Morning bell',
      time: '28800',
      sun: '0',
      mon: '1',
      tue: '1',
      wed: '1',
      thu: '1',
      fri: '1',
      sat: '0',
    };
    const alarm2 = { ...alarm1, name: 'Evening bell', time: '64800' };

    it('creates, loads, modifies, and destroys timed_alarms', async () => {
      // create
      const created = await store.create('timed_alarms', [alarm1, alarm2]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('timed_alarms');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.name === 'Morning bell');
      expect(first).toMatchObject(alarm1);
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('timed_alarms', { name: 'Evening bell', time: '64800' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('timed_alarms', { time: '72000' }, { name: 'Evening bell' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('timed_alarms', { name: 'Evening bell' });
      expect(afterModify[0]).toMatchObject({ time: '72000' });

      // destroy
      const destroyed = await store.destroy('timed_alarms', { name: 'Morning bell' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('timed_alarms');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ name: 'Evening bell' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('timed_alarms', [{ ...alarm1, nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — access_events empty and no-match (Req 4.2)', () => {
    const baseEvent = { event: 'door', type: 'OPEN', identification: 'd1', device_id: '1', timestamp: '1000' };

    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('access_events');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('access_events', [baseEvent]);
      const rows = await store.load('access_events', { device_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — access_events filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('access_events', [
        { event: 'door', type: 'OPEN', identification: 'd1', device_id: '1', timestamp: '1000' },
      ]);
      await expect(
        store.load('access_events', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('access_events', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('access_events CRUD happy path', () => {
    it('creates, loads, modifies, and destroys access_events', async () => {
      // create
      const created = await store.create('access_events', [
        { event: 'door', type: 'OPEN', identification: 'd1', device_id: '1', timestamp: '1000' },
        { event: 'catra', type: 'TURN_LEFT', identification: 'c1', device_id: '2', timestamp: '2000' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('access_events');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.event === 'door');
      expect(first).toMatchObject({ event: 'door', type: 'OPEN', device_id: '1' });
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('access_events', { event: 'catra', device_id: '2' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('access_events', { type: 'CLOSE' }, { event: 'door' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('access_events', { event: 'door' });
      expect(afterModify[0]).toMatchObject({ type: 'CLOSE' });

      // destroy
      const destroyed = await store.destroy('access_events', { event: 'catra' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('access_events');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ event: 'door' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('access_events', [
          { event: 'door', type: 'OPEN', identification: 'd1', device_id: '1', timestamp: '1000', nope: 'x' },
        ]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — custom_thresholds empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('custom_thresholds');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('custom_thresholds', [{ user_id: '1', threshold: '50' }]);
      const rows = await store.load('custom_thresholds', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — custom_thresholds filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('custom_thresholds', [{ user_id: '1', threshold: '50' }]);
      await expect(
        store.load('custom_thresholds', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('custom_thresholds', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('custom_thresholds CRUD happy path', () => {
    it('creates, loads, modifies, and destroys custom_thresholds', async () => {
      // create
      const created = await store.create('custom_thresholds', [
        { user_id: '1', threshold: '50' },
        { user_id: '2', threshold: '70' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('custom_thresholds');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ user_id: '1', threshold: '50' });
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('custom_thresholds', { user_id: '2', threshold: '70' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('custom_thresholds', { threshold: '90' }, { user_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('custom_thresholds', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ threshold: '90' });

      // destroy
      const destroyed = await store.destroy('custom_thresholds', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('custom_thresholds');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('custom_thresholds', [{ user_id: '1', threshold: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('user_groups (reuses the admin-panel users_groups table)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('user_groups');
      expect(rows).toEqual([]);
    });

    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await expect(
        store.load('user_groups', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('user_groups', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });

    it('creates, loads, modifies, and destroys user_groups, visible from the admin-panel table too', async () => {
      const userCreated = await store.create('users', [{ registration: '1', name: 'A' }]);
      const userId = userCreated.ids[0];
      const group1Id = Number(db.insert(groups).values({ name: 'G1' }).run().lastInsertRowid);
      const group2Id = Number(db.insert(groups).values({ name: 'G2' }).run().lastInsertRowid);

      // create
      const created = await store.create('user_groups', [
        { user_id: String(userId), group_id: String(group1Id) },
      ]);
      expect(created.ids).toHaveLength(1);

      // load all
      const all = await store.load('user_groups');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ user_id: String(userId), group_id: String(group1Id) });

      // visible via the admin-panel's underlying table too (same row)
      const rawRows = db.select().from(groups).all();
      expect(rawRows.map((g) => g.id).sort()).toEqual([group1Id, group2Id].sort());

      // modify — move the association from group1 to group2
      const modified = await store.modify(
        'user_groups',
        { group_id: String(group2Id) },
        { user_id: String(userId), group_id: String(group1Id) },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('user_groups', { group_id: String(group2Id) });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('user_groups', { group_id: String(group2Id) });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('user_groups');
      expect(remaining).toHaveLength(0);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('user_groups', [{ user_id: '1', group_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('portal_access_rules (reuses the admin-panel access_rule_portals table)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('portal_access_rules');
      expect(rows).toEqual([]);
    });

    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await expect(
        store.load('portal_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('portal_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });

    it('creates, loads, modifies, and destroys portal_access_rules', async () => {
      const portal1Id = Number(db.insert(portals).values({ name: 'P1' }).run().lastInsertRowid);
      const portal2Id = Number(db.insert(portals).values({ name: 'P2' }).run().lastInsertRowid);
      const ruleId = Number(db.insert(accessRules).values({ name: 'R1' }).run().lastInsertRowid);

      // create
      const created = await store.create('portal_access_rules', [
        { portal_id: String(portal1Id), access_rule_id: String(ruleId) },
      ]);
      expect(created.ids).toHaveLength(1);

      // load all
      const all = await store.load('portal_access_rules');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ portal_id: String(portal1Id), access_rule_id: String(ruleId) });

      // modify — move the rule from portal1 to portal2
      const modified = await store.modify(
        'portal_access_rules',
        { portal_id: String(portal2Id) },
        { portal_id: String(portal1Id), access_rule_id: String(ruleId) },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('portal_access_rules', { portal_id: String(portal2Id) });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('portal_access_rules', { portal_id: String(portal2Id) });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('portal_access_rules');
      expect(remaining).toHaveLength(0);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('portal_access_rules', [{ portal_id: '1', access_rule_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('group_access_rules (reuses the admin-panel access_rule_groups table)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('group_access_rules');
      expect(rows).toEqual([]);
    });

    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await expect(
        store.load('group_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('group_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });

    it('creates, loads, modifies, and destroys group_access_rules', async () => {
      const group1Id = Number(db.insert(groups).values({ name: 'G1' }).run().lastInsertRowid);
      const group2Id = Number(db.insert(groups).values({ name: 'G2' }).run().lastInsertRowid);
      const ruleId = Number(db.insert(accessRules).values({ name: 'R1' }).run().lastInsertRowid);

      // create
      const created = await store.create('group_access_rules', [
        { group_id: String(group1Id), access_rule_id: String(ruleId) },
      ]);
      expect(created.ids).toHaveLength(1);

      // load all
      const all = await store.load('group_access_rules');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ group_id: String(group1Id), access_rule_id: String(ruleId) });

      // modify — move the rule from group1 to group2
      const modified = await store.modify(
        'group_access_rules',
        { group_id: String(group2Id) },
        { group_id: String(group1Id), access_rule_id: String(ruleId) },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('group_access_rules', { group_id: String(group2Id) });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('group_access_rules', { group_id: String(group2Id) });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('group_access_rules');
      expect(remaining).toHaveLength(0);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('group_access_rules', [{ group_id: '1', access_rule_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });

    it('destroying a group still referenced by group_access_rules throws ValidationError (400), not a raw 500', async () => {
      const groupId = Number(db.insert(groups).values({ name: 'G1' }).run().lastInsertRowid);
      const ruleId = Number(db.insert(accessRules).values({ name: 'R1' }).run().lastInsertRowid);
      await store.create('group_access_rules', [
        { group_id: String(groupId), access_rule_id: String(ruleId) },
      ]);

      await expect(store.destroy('groups', { id: groupId })).rejects.toThrowError(ValidationError);

      const remainingGroups = await store.load('groups', { id: groupId });
      expect(remainingGroups).toHaveLength(1);
    });
  });

  describe('access_rule_time_zones (reuses the admin-panel access_rule_time_zones table)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('access_rule_time_zones');
      expect(rows).toEqual([]);
    });

    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await expect(
        store.load('access_rule_time_zones', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('access_rule_time_zones', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });

    it('creates, loads, modifies, and destroys access_rule_time_zones', async () => {
      const ruleId = Number(db.insert(accessRules).values({ name: 'R1' }).run().lastInsertRowid);
      const tz1Id = Number(db.insert(timeZones).values({ name: 'TZ1' }).run().lastInsertRowid);
      const tz2Id = Number(db.insert(timeZones).values({ name: 'TZ2' }).run().lastInsertRowid);

      // create
      const created = await store.create('access_rule_time_zones', [
        { access_rule_id: String(ruleId), time_zone_id: String(tz1Id) },
      ]);
      expect(created.ids).toHaveLength(1);

      // load all
      const all = await store.load('access_rule_time_zones');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ access_rule_id: String(ruleId), time_zone_id: String(tz1Id) });

      // modify — move the rule from tz1 to tz2
      const modified = await store.modify(
        'access_rule_time_zones',
        { time_zone_id: String(tz2Id) },
        { access_rule_id: String(ruleId), time_zone_id: String(tz1Id) },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('access_rule_time_zones', { time_zone_id: String(tz2Id) });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('access_rule_time_zones', { time_zone_id: String(tz2Id) });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('access_rule_time_zones');
      expect(remaining).toHaveLength(0);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('access_rule_time_zones', [{ access_rule_id: '1', time_zone_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — user_access_rules empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('user_access_rules');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('user_access_rules', [{ user_id: '1', access_rule_id: '1' }]);
      const rows = await store.load('user_access_rules', { user_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — user_access_rules filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('user_access_rules', [{ user_id: '1', access_rule_id: '1' }]);
      await expect(
        store.load('user_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('user_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('user_access_rules CRUD happy path', () => {
    it('creates, loads, modifies, and destroys user_access_rules', async () => {
      // create
      const created = await store.create('user_access_rules', [
        { user_id: '1', access_rule_id: '1' },
        { user_id: '2', access_rule_id: '1' },
      ]);
      expect(created.ids).toHaveLength(2);

      // load all
      const all = await store.load('user_access_rules');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.user_id === '1');
      expect(first).toMatchObject({ user_id: '1', access_rule_id: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('user_access_rules', { user_id: '2', access_rule_id: '1' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify(
        'user_access_rules',
        { access_rule_id: '2' },
        { user_id: '2' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('user_access_rules', { user_id: '2' });
      expect(afterModify[0]).toMatchObject({ access_rule_id: '2' });

      // destroy
      const destroyed = await store.destroy('user_access_rules', { user_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('user_access_rules');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ user_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('user_access_rules', [{ user_id: '1', access_rule_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — access_log_access_rules empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('access_log_access_rules');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('access_log_access_rules', [{ access_log_id: '1', access_rule_id: '1' }]);
      const rows = await store.load('access_log_access_rules', { access_log_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — access_log_access_rules filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('access_log_access_rules', [{ access_log_id: '1', access_rule_id: '1' }]);
      await expect(
        store.load('access_log_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('access_log_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('access_log_access_rules CRUD happy path', () => {
    it('creates, loads, modifies, and destroys access_log_access_rules', async () => {
      // create
      const created = await store.create('access_log_access_rules', [
        { access_log_id: '1', access_rule_id: '1' },
        { access_log_id: '2', access_rule_id: '1' },
      ]);
      expect(created.ids).toHaveLength(2);

      // load all
      const all = await store.load('access_log_access_rules');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.access_log_id === '1');
      expect(first).toMatchObject({ access_log_id: '1', access_rule_id: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('access_log_access_rules', {
        access_log_id: '2',
        access_rule_id: '1',
      });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify(
        'access_log_access_rules',
        { access_rule_id: '2' },
        { access_log_id: '2' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('access_log_access_rules', { access_log_id: '2' });
      expect(afterModify[0]).toMatchObject({ access_rule_id: '2' });

      // destroy
      const destroyed = await store.destroy('access_log_access_rules', { access_log_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('access_log_access_rules');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ access_log_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('access_log_access_rules', [{ access_log_id: '1', access_rule_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — portal_actions empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('portal_actions');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('portal_actions', [{ portal_id: '1', action_id: '1' }]);
      const rows = await store.load('portal_actions', { portal_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — portal_actions filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('portal_actions', [{ portal_id: '1', action_id: '1' }]);
      await expect(
        store.load('portal_actions', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('portal_actions', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('portal_actions CRUD happy path', () => {
    it('creates, loads, modifies, and destroys portal_actions', async () => {
      // create
      const created = await store.create('portal_actions', [
        { portal_id: '1', action_id: '1' },
        { portal_id: '2', action_id: '1' },
      ]);
      expect(created.ids).toHaveLength(2);

      // load all
      const all = await store.load('portal_actions');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.portal_id === '1');
      expect(first).toMatchObject({ portal_id: '1', action_id: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('portal_actions', { portal_id: '2', action_id: '1' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('portal_actions', { action_id: '2' }, { portal_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('portal_actions', { portal_id: '2' });
      expect(afterModify[0]).toMatchObject({ action_id: '2' });

      // destroy
      const destroyed = await store.destroy('portal_actions', { portal_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('portal_actions');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ portal_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('portal_actions', [{ portal_id: '1', action_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — alarm_zone_time_zones empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('alarm_zone_time_zones');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('alarm_zone_time_zones', [{ alarm_zone_id: '1', time_zone_id: '1' }]);
      const rows = await store.load('alarm_zone_time_zones', { alarm_zone_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — alarm_zone_time_zones filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('alarm_zone_time_zones', [{ alarm_zone_id: '1', time_zone_id: '1' }]);
      await expect(
        store.load('alarm_zone_time_zones', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('alarm_zone_time_zones', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('alarm_zone_time_zones CRUD happy path', () => {
    it('creates, loads, modifies, and destroys alarm_zone_time_zones', async () => {
      // create
      const created = await store.create('alarm_zone_time_zones', [
        { alarm_zone_id: '1', time_zone_id: '1' },
        { alarm_zone_id: '2', time_zone_id: '1' },
      ]);
      expect(created.ids).toHaveLength(2);

      // load all
      const all = await store.load('alarm_zone_time_zones');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.alarm_zone_id === '1');
      expect(first).toMatchObject({ alarm_zone_id: '1', time_zone_id: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('alarm_zone_time_zones', {
        alarm_zone_id: '2',
        time_zone_id: '1',
      });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify(
        'alarm_zone_time_zones',
        { time_zone_id: '2' },
        { alarm_zone_id: '2' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('alarm_zone_time_zones', { alarm_zone_id: '2' });
      expect(afterModify[0]).toMatchObject({ time_zone_id: '2' });

      // destroy
      const destroyed = await store.destroy('alarm_zone_time_zones', { alarm_zone_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('alarm_zone_time_zones');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ alarm_zone_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('alarm_zone_time_zones', [{ alarm_zone_id: '1', time_zone_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — contingency_card_access_rules empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('contingency_card_access_rules');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('contingency_card_access_rules', [{ access_rule_id: '5' }]);
      const rows = await store.load('contingency_card_access_rules', { access_rule_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — contingency_card_access_rules filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('contingency_card_access_rules', [{ access_rule_id: '5' }]);
      await expect(
        store.load('contingency_card_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('contingency_card_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('contingency_card_access_rules CRUD happy path', () => {
    it('creates, loads, modifies, and destroys contingency_card_access_rules', async () => {
      // create
      const created = await store.create('contingency_card_access_rules', [{ access_rule_id: '5' }]);
      expect(created.ids).toHaveLength(1);

      // load all
      const all = await store.load('contingency_card_access_rules');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ access_rule_id: '5' });

      // modify
      const modified = await store.modify(
        'contingency_card_access_rules',
        { access_rule_id: '6' },
        { access_rule_id: '5' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('contingency_card_access_rules', { access_rule_id: '6' });
      expect(afterModify).toHaveLength(1);

      // destroy
      const destroyed = await store.destroy('contingency_card_access_rules', { access_rule_id: '6' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('contingency_card_access_rules');
      expect(remaining).toHaveLength(0);
    });

    it('defaults access_rule_id to 1 when not supplied on create', async () => {
      const created = await store.create('contingency_card_access_rules', [{}]);
      expect(created.ids).toHaveLength(1);
      const all = await store.load('contingency_card_access_rules');
      expect(all).toEqual([{ access_rule_id: '1' }]);
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('contingency_card_access_rules', [{ access_rule_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — area_access_rules empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('area_access_rules');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('area_access_rules', [{ area_id: '1', access_rule_id: '1' }]);
      const rows = await store.load('area_access_rules', { area_id: '999' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — area_access_rules filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('area_access_rules', [{ area_id: '1', access_rule_id: '1' }]);
      await expect(
        store.load('area_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('area_access_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('area_access_rules CRUD happy path', () => {
    it('creates, loads, modifies, and destroys area_access_rules', async () => {
      // create
      const created = await store.create('area_access_rules', [
        { area_id: '1', access_rule_id: '1' },
        { area_id: '2', access_rule_id: '1' },
      ]);
      expect(created.ids).toHaveLength(2);

      // load all
      const all = await store.load('area_access_rules');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.area_id === '1');
      expect(first).toMatchObject({ area_id: '1', access_rule_id: '1' });

      // load filtered (AND semantics)
      const filtered = await store.load('area_access_rules', { area_id: '2', access_rule_id: '1' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify('area_access_rules', { access_rule_id: '2' }, { area_id: '2' });
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('area_access_rules', { area_id: '2' });
      expect(afterModify[0]).toMatchObject({ access_rule_id: '2' });

      // destroy
      const destroyed = await store.destroy('area_access_rules', { area_id: '1' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('area_access_rules');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ area_id: '2' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('area_access_rules', [{ area_id: '1', access_rule_id: '1', nope: 'x' }]),
      ).rejects.toThrowError(/nope/);
    });
  });

  describe('load — network_interlocking_rules empty and no-match (Req 4.2)', () => {
    it('returns an empty array when the store is empty', async () => {
      const rows = await store.load('network_interlocking_rules');
      expect(rows).toEqual([]);
    });

    it('returns an empty array when no record matches the filters', async () => {
      await store.create('network_interlocking_rules', [
        { ip: '192.168.0.10', login: 'admin', password: 'secret', portal_name: 'Gate A', enabled: '1' },
      ]);
      const rows = await store.load('network_interlocking_rules', { ip: '10.0.0.1' });
      expect(rows).toEqual([]);
    });
  });

  describe('load — network_interlocking_rules filter validation (Req 4.5)', () => {
    it('throws ValidationError naming an unrecognized filter parameter', async () => {
      await store.create('network_interlocking_rules', [
        { ip: '192.168.0.10', login: 'admin', password: 'secret', portal_name: 'Gate A', enabled: '1' },
      ]);
      await expect(
        store.load('network_interlocking_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(ValidationError);
      await expect(
        store.load('network_interlocking_rules', { not_a_column: 'x' }),
      ).rejects.toThrowError(/not_a_column/);
    });
  });

  describe('network_interlocking_rules CRUD happy path', () => {
    it('creates, loads, modifies, and destroys network_interlocking_rules', async () => {
      // create
      const created = await store.create('network_interlocking_rules', [
        { ip: '192.168.0.10', login: 'admin', password: 'secret', portal_name: 'Gate A', enabled: '1' },
        { ip: '192.168.0.11', login: 'admin', password: 'secret', portal_name: 'Gate B', enabled: '1' },
      ]);
      expect(created.ids).toHaveLength(2);
      expect(created.ids[0]).toBeGreaterThan(0);
      expect(created.ids[1]).toBe(created.ids[0] + 1);

      // load all
      const all = await store.load('network_interlocking_rules');
      expect(all).toHaveLength(2);
      const first = all.find((r) => r.portal_name === 'Gate A');
      expect(first).toMatchObject({ ip: '192.168.0.10', login: 'admin', enabled: '1' });
      expect(typeof first?.id).toBe('string');

      // load filtered (AND semantics)
      const filtered = await store.load('network_interlocking_rules', { portal_name: 'Gate B' });
      expect(filtered).toHaveLength(1);

      // modify
      const modified = await store.modify(
        'network_interlocking_rules',
        { enabled: '0' },
        { portal_name: 'Gate B' },
      );
      expect(modified.changes).toBe(1);
      const afterModify = await store.load('network_interlocking_rules', { portal_name: 'Gate B' });
      expect(afterModify[0]).toMatchObject({ enabled: '0' });

      // destroy
      const destroyed = await store.destroy('network_interlocking_rules', { portal_name: 'Gate A' });
      expect(destroyed.changes).toBe(1);
      const remaining = await store.load('network_interlocking_rules');
      expect(remaining).toHaveLength(1);
      expect(remaining[0]).toMatchObject({ portal_name: 'Gate B' });
    });

    it('throws ValidationError when creating with an unknown column', async () => {
      await expect(
        store.create('network_interlocking_rules', [
          { ip: '1.1.1.1', login: 'a', password: 'b', portal_name: 'x', enabled: '1', nope: 'x' },
        ]),
      ).rejects.toThrowError(/nope/);
    });
  });
});

describe('UserRepository', () => {
  let db: DrizzleDb;
  let repo: UserRepository;

  beforeEach(() => {
    db = createDb({ mode: 'ephemeral' });
    repo = new UserRepository(db, new InMemoryPhotoStorage());
  });

  afterEach(() => {
    db.$client.close();
  });

  it('lists users feeding the identity picker (Req 7.3)', async () => {
    const store = new ObjectStore(db);
    await store.create('users', [
      { registration: '0123', name: 'Walter White' },
      { registration: '0456', name: 'Jesse Pinkman' },
    ]);
    const list = await repo.list();
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ registration: '0123', name: 'Walter White' });
    expect(typeof list[0]?.id).toBe('number');
  });

  it('returns null image when the user has no image or does not exist', async () => {
    const store = new ObjectStore(db);
    await store.create('users', [{ registration: '0123', name: 'Walter White' }]);
    const list = await repo.list();
    const id = list[0]!.id;
    await expect(repo.getImage(id)).resolves.toBeNull();
    await expect(repo.getImage(999999)).resolves.toBeNull();
  });

  it('returns structured synthetic biometry data (Req 4.3)', async () => {
    const biometry = await repo.getBiometry(42);
    expect(biometry).toMatchObject({
      user_id: '42',
      type: 'face',
      synthetic: true,
    });
    expect(typeof biometry.template).toBe('string');
    expect(biometry.template.length).toBeGreaterThan(0);
    // Deterministic for the same user id.
    const again = await repo.getBiometry(42);
    expect(again.template).toBe(biometry.template);
  });

  it('appends an access log filling device-shape defaults and returns it (Req 4.1)', async () => {
    const record = await repo.appendAccessLog({
      event: '7',
      device_id: '478435',
      user_id: '8',
    });
    expect(record).toMatchObject({
      event: '7',
      device_id: '478435',
      user_id: '8',
      identifier_id: '0',
      portal_id: '1',
      identification_rule_id: '0',
      card_value: '0',
      log_type_id: '-1',
    });
    expect(typeof record.id).toBe('string');
    expect(record.time).toMatch(/^\d+$/);

    // The appended row is queryable via load (reflects the event, Req 4.1).
    const store = new ObjectStore(db);
    const loaded = await store.load('access_logs', { user_id: '8' });
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({ event: '7', user_id: '8' });
  });
});

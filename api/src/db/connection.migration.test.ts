/**
 * Persisted databases created by an older release must keep working: the
 * bootstrap adds the new columns, renames the columns the docs name differently,
 * enforces the documented uniqueness and seeds the lookup tables, without
 * dropping any data.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from './connection.js';
import { ObjectStore } from '../repositories/object-store.js';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'emulator-migration-'));
  file = join(dir, 'legacy.db');
  const legacy = new Database(file);
  legacy.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, registration TEXT NOT NULL,
      name TEXT NOT NULL, password TEXT, image_path TEXT);
    INSERT INTO users (registration, name, password, image_path) VALUES ('7', 'Old', 'pw', 'x.jpg');
    CREATE TABLE actions (group_id INTEGER PRIMARY KEY, name TEXT NOT NULL, action TEXT NOT NULL,
      parameters TEXT NOT NULL, run_at TEXT NOT NULL);
    INSERT INTO actions VALUES (4, 'Open', 'open.sh', '', '0');
    CREATE TABLE timed_alarms (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
      start TEXT NOT NULL, sun TEXT NOT NULL, mon TEXT NOT NULL, tue TEXT NOT NULL,
      wed TEXT NOT NULL, thu TEXT NOT NULL, fri TEXT NOT NULL, sat TEXT NOT NULL);
    INSERT INTO timed_alarms (name, start, sun, mon, tue, wed, thu, fri, sat)
      VALUES ('Bell', '3600', '0', '1', '1', '1', '1', '1', '0');
    CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT NOT NULL, user_id TEXT NOT NULL);
    INSERT INTO cards (value, user_id) VALUES ('dup', '1'), ('dup', '2');
    CREATE TABLE portals (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL);
    INSERT INTO portals (name) VALUES ('Door');
  `);
  legacy.close();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('persistent database created by an older version', () => {
  it('is upgraded in place, keeping its data', async () => {
    const db = createDb({ mode: 'persistent', filePath: file });
    const store = new ObjectStore(db);

    expect(await store.load('users')).toEqual([
      expect.objectContaining({
        registration: '7',
        name: 'Old',
        password: 'pw',
        salt: '',
        begin_time: '0',
        image_timestamp: '0',
      }),
    ]);
    expect(await store.load('actions')).toEqual([
      expect.objectContaining({ id: '4', name: 'Open' }),
    ]);
    expect(await store.load('timed_alarms')).toEqual([
      expect.objectContaining({ name: 'Bell', time: '3600' }),
    ]);
    expect(await store.load('portals')).toEqual([
      expect.objectContaining({ name: 'Door', area_from_id: null, area_to_id: null }),
    ]);
    expect(await store.load('wiegand_modes', { name: '26' })).toHaveLength(1);

    // New writes work on the upgraded tables.
    await store.create('portals', [{ name: 'P2', area_from_id: 1, area_to_id: 2 }]);
    expect(await store.load('portals', { area_from_id: 1 })).toHaveLength(1);
    db.$client.close();
  });

  it('is idempotent across restarts and tolerates legacy duplicates', async () => {
    createDb({ mode: 'persistent', filePath: file }).$client.close();
    const db = createDb({ mode: 'persistent', filePath: file });
    const store = new ObjectStore(db);
    // The duplicate card values predate the unique constraint and are kept.
    expect(await store.load('cards', { value: 'dup' })).toHaveLength(2);
    // Other tables get their unique indexes.
    await store.create('qrcodes', [{ value: 'a', user_id: '1' }]);
    await expect(store.create('qrcodes', [{ value: 'a', user_id: '2' }])).rejects.toThrow();
    db.$client.close();
  });
});

describe('sec_boxs from an older release (#198)', () => {
  it('turns the INTEGER id into TEXT, keeping every row and column', async () => {
    const old = join(dir, 'secbox.db');
    const legacy = new Database(old);
    legacy.exec(`
      CREATE TABLE sec_boxs (id INTEGER PRIMARY KEY, version TEXT, name TEXT, enabled TEXT,
        relay_timeout TEXT, door_sensor_enabled TEXT, door_sensor_idle TEXT, auto_close_enabled TEXT);
      INSERT INTO sec_boxs (id, name, enabled, relay_timeout) VALUES
        (65793, 'Default', '1', '3000'), (122641794705017745, 'Big', '1', '500');
    `);
    legacy.close();

    const db = createDb({ mode: 'persistent', filePath: old });
    const store = new ObjectStore(db);
    expect(await store.load('sec_boxs', {}, { order: ['id'] })).toEqual([
      expect.objectContaining({ id: '65793', name: 'Default', relay_timeout: '3000' }),
      expect.objectContaining({ id: '122641794705017745', name: 'Big', relay_timeout: '500' }),
    ]);
    expect(
      (db.$client.prepare("SELECT type FROM pragma_table_info('sec_boxs') WHERE name = 'id'").get() as { type: string }).type,
    ).toBe('TEXT');
    db.$client.close();

    // Opening it again changes nothing.
    const again = createDb({ mode: 'persistent', filePath: old });
    expect(await new ObjectStore(again).load('sec_boxs')).toHaveLength(2);
    again.$client.close();
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, type DrizzleDb } from '../db/connection.js';
import { ObjectStore } from './object-store.js';

let db: DrizzleDb;
let store: ObjectStore;
beforeEach(() => {
  db = createDb({ mode: 'ephemeral' });
  store = new ObjectStore(db);
});
afterEach(() => {
  db.$client.close();
});

describe('sec_boxs ids (#198)', () => {
  it('keeps a 64-bit uid exact through create, load, filter, modify and destroy', async () => {
    await store.create('sec_boxs', [{ id: '122641794705017745', name: 'Big', enabled: '1' }]);
    expect(await store.load('sec_boxs')).toEqual([expect.objectContaining({ id: '122641794705017745' })]);
    expect(await store.load('sec_boxs', { id: '122641794705017745' })).toHaveLength(1);
    expect(await store.load('sec_boxs', { id: '122641794705017744' })).toHaveLength(0);
    expect((await store.modify('sec_boxs', { name: 'Renamed' }, { id: '122641794705017745' })).changes).toBe(1);
    expect((await store.destroy('sec_boxs', { id: '122641794705017745' })).changes).toBe(1);
  });

  it('rejects an id beyond the signed 64-bit range', async () => {
    await expect(store.create('sec_boxs', [{ id: '9223372036854775808' }])).rejects.toThrow(/64-bit/);
  });

  it('assigns the next free number when the id is omitted', async () => {
    await store.create('sec_boxs', [{ id: '65793' }]);
    const created = await store.create('sec_boxs', [{ name: 'auto' }]);
    expect(created.ids).toEqual([65794]);
    expect((await store.load('sec_boxs', { name: 'auto' }))[0]).toMatchObject({ id: '65794' });
  });
});

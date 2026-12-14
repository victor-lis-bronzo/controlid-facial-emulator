/**
 * `load_objects.fcgi` constraints on a field of another object (#192): `where`, `order` and
 * `group` entries naming the linked object, with the `LEFT` / `INNER` join.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';

let h: DeviceHarness;
beforeEach(async () => {
  h = await new DeviceHarness().boot();
  await h.post('/create_objects.fcgi', {
    object: 'time_zones',
    values: [{ id: 1, name: 'Office' }, { id: 2, name: 'Night' }],
  });
  const span = { start: 0, end: 100, sun: 0, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 0, hol1: 0, hol2: 0, hol3: 0 };
  await h.post('/create_objects.fcgi', {
    object: 'time_spans',
    values: [
      { time_zone_id: 2, ...span },
      { time_zone_id: 1, ...span },
      { time_zone_id: 1, ...span },
      { time_zone_id: 9, ...span },
    ],
  });
});
afterEach(async () => {
  await h.close();
});

const load = (extra: Record<string, unknown>) =>
  h.post('/load_objects.fcgi', { object: 'time_spans', fields: ['id', { object: 'time_zones', field: 'name' }], order: ['id'], ...extra });

describe('where on the linked object', () => {
  it('filters by the nested form', async () => {
    const res = await load({ where: { time_zones: { name: 'Office' } } });
    expect(res.status).toBe(200);
    expect(res.body.time_spans).toEqual([
      { id: 2, 'time_zones.name': 'Office' },
      { id: 3, 'time_zones.name': 'Office' },
    ]);
  });

  it('combines constraints of both objects, with operators', async () => {
    const res = await load({ where: { time_spans: { id: { '>': 2 } }, time_zones: { name: { LIKE: 'o%' } } } });
    expect(res.body.time_spans).toEqual([{ id: 3, 'time_zones.name': 'Office' }]);
  });

  it('filters by the array form', async () => {
    const res = await load({
      where: [
        { object: 'time_zones', field: 'id', operator: '=', value: 2 },
        { object: 'time_spans', field: 'id', operator: '>=', value: 1 },
      ],
    });
    expect(res.body.time_spans).toEqual([{ id: 1, 'time_zones.name': 'Night' }]);
  });

  it('never matches a span without a zone, even under LEFT', async () => {
    const res = await load({ where: { time_zones: { name: { '!=': 'Night' } } }, join: 'LEFT' });
    expect(res.body.time_spans.map((r: { id: number }) => r.id)).toEqual([2, 3]);
  });

  it('answers 400 for a field the linked object does not have', async () => {
    expect((await load({ where: { time_zones: { nope: 1 } } })).status).toBe(400);
  });

  it('answers 400 when no field links the objects', async () => {
    const res = await h.post('/load_objects.fcgi', { object: 'areas', where: { time_zones: { name: 'x' } } });
    expect(res.status).toBe(400);
  });
});

describe('order and group by the linked object', () => {
  it('orders by a field of the linked object, ascending and descending', async () => {
    const asc = await load({ order: [{ object: 'time_zones', field: 'name' }, 'id'], join: 'INNER' });
    expect(asc.body.time_spans.map((r: { id: number }) => r.id)).toEqual([1, 2, 3]);
    const desc = await load({ order: [{ object: 'time_zones', field: 'name' }, 'descending'], join: 'INNER' });
    expect(desc.body.time_spans.map((r: { id: number }) => r.id).slice(0, 2).sort()).toEqual([2, 3]);
  });

  it('puts the span without a zone first when ordering ascending under LEFT', async () => {
    const res = await load({ order: [{ object: 'time_zones', field: 'name' }] });
    expect(res.body.time_spans[0].id).toBe(4);
  });

  it('groups by a field of the linked object', async () => {
    const res = await load({ group: [{ object: 'time_zones', field: 'name' }], join: 'INNER' });
    expect(res.body.time_spans.map((r: { 'time_zones.name': string }) => r['time_zones.name']).sort()).toEqual(['Night', 'Office']);
  });

  it('applies limit and offset after the filter', async () => {
    const res = await load({ where: { time_zones: { name: 'Office' } }, limit: 1, offset: 1 });
    expect(res.body.time_spans).toEqual([{ id: 3, 'time_zones.name': 'Office' }]);
  });
});

describe('without fields of the linked object', () => {
  it('still filters by it and returns whole rows', async () => {
    const res = await h.post('/load_objects.fcgi', { object: 'time_spans', where: { time_zones: { id: 1 } }, order: ['id'] });
    expect(res.status).toBe(200);
    expect(res.body.time_spans.map((r: { id: number }) => r.id)).toEqual([2, 3]);
    expect(Object.keys(res.body.time_spans[0])).not.toContain('time_zones.name');
  });
});

/** The access decision engine through the routes (#131–#136). */
import { afterEach, describe, expect, it } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { buildTestApp, login, type TestApp } from '../test-helpers.js';

/** 2023-11-14 22:13:20 UTC, a Tuesday. */
const NOW_MS = 1_700_000_000_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

let t: TestApp;
let session = '';

async function post(url: string, payload: unknown = {}): Promise<Body> {
  const target = url.startsWith('/api') ? url : `${url}?session=${session}`;
  const response = await t.app.inject({ method: 'POST', url: target, payload: payload as object });
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
}

const create = async (object: string, values: Body): Promise<number> =>
  (await post('/create_objects.fcgi', { object, values: [values] })).ids?.[0];
const load = async (object: string): Promise<Body[]> =>
  (await post('/load_objects.fcgi', { object }))[object];
const present = (input: Record<string, unknown>): Promise<Body> => post('/api/simulate/identify', input);
const configure = (patch: Record<string, unknown>): Promise<Body> => post('/set_configuration.fcgi', patch);

/** A user in a group, with a card and a permission rule on portal 1. */
async function world(): Promise<{ user: number; group: number; rule: number }> {
  t = await buildTestApp({ now: () => NOW_MS });
  session = await login(t.app);
  const user = await create('users', { name: 'Ana', registration: '1' });
  const group = await create('groups', { name: 'staff' });
  await create('user_groups', { user_id: user, group_id: group });
  const rule = await create('access_rules', { name: 'open', type: 1, priority: 0 });
  await create('portals', { name: 'front', area_from_id: 1, area_to_id: 2 });
  await create('group_access_rules', { group_id: group, access_rule_id: rule });
  await create('portal_access_rules', { portal_id: 1, access_rule_id: rule });
  await create('cards', { value: 100, user_id: user });
  return { user, group, rule };
}

afterEach(async () => {
  await t.close();
});

describe('standalone decision', () => {
  it('grants: opens the door, logs event 7 with the rule, refreshes last_access', async () => {
    const { user, rule } = await world();
    const outcome = await present({ type: 'card', card_value: 100 });
    expect(outcome).toMatchObject({ source: 'local', event: 7, granted: true, reason: 'allow_rule', doors: [1], rule_ids: [rule] });
    expect((await post('/doors_state.fcgi')).doors[0].open).toBe(true);
    expect(await load('access_logs')).toEqual([
      expect.objectContaining({ event: '7', user_id: String(user), card_value: '100', identification_rule_id: String(rule), portal_id: '1' }),
    ]);
    expect(await load('access_log_access_rules')).toHaveLength(1);
    expect((await load('users'))[0].last_access).toBe('1700000000');
  });

  it('logs 3 for an unknown credential and 6 when a block rule matches', async () => {
    const { group } = await world();
    expect(await present({ type: 'card', card_value: 5 })).toMatchObject({ event: 3, reason: 'not_identified', user: null, doors: [] });
    const block = await create('access_rules', { name: 'block', type: 0, priority: 0 });
    await create('group_access_rules', { group_id: group, access_rule_id: block });
    await create('portal_access_rules', { portal_id: 1, access_rule_id: block });
    expect(await present({ type: 'card', card_value: 100 })).toMatchObject({ event: 6, reason: 'block_rule', rule_ids: [block] });
    expect((await post('/doors_state.fcgi')).doors[0].open).toBe(false);
  });

  it('honors time zones against the device clock (set_system_time)', async () => {
    const { rule } = await world();
    const zone = await create('time_zones', { name: 'morning' });
    await create('time_spans', { time_zone_id: zone, start: 0, end: 43_199, sun: 1, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, hol1: 0, hol2: 0, hol3: 0 });
    await create('access_rule_time_zones', { access_rule_id: rule, time_zone_id: zone });
    const denied = await present({ type: 'card', card_value: 100 });
    expect(denied).toMatchObject({ event: 6, reason: 'no_active_rule' });
    expect(denied.trace[0]).toMatchObject({ rule_id: rule, active: false, time_zones: [{ id: zone, active: false }] });
    await post('/set_system_time.fcgi', { day: 15, month: 11, year: 2023, hour: 9, minute: 0, second: 0 });
    session = await login(t.app);
    expect((await present({ type: 'card', card_value: 100 })).event).toBe(7);
  });

  it('also reads the time ranges created in the admin panel', async () => {
    const { rule } = await world();
    const zone = await t.container.timeZones.create('late', [{ days: ['tue'], startTime: '22:00', endTime: '23:00' }]);
    await create('access_rule_time_zones', { access_rule_id: rule, time_zone_id: zone.id });
    expect((await present({ type: 'card', card_value: 100 })).event).toBe(7);
  });

  it('identifies a face by the user photo and records the confidence', async () => {
    const { user } = await world();
    const { syntheticPng } = await import('../../services/image-utils.js');
    await t.container.face.setImage(user, syntheticPng(320, 320, 3), { match: false });
    const outcome = await present({ type: 'face', user_id: user });
    expect(outcome).toMatchObject({ event: 7, user: { id: user, name: 'Ana' } });
    expect((await load('access_logs'))[0]).toMatchObject({ confidence: '1800', mask: '0' });
  });
});

describe('special cases', () => {
  it('antipassback denies a repeated access', async () => {
    await world();
    await configure({ identifier: { antipassback_enabled: '1', antipassback_timeout: '5' } });
    expect((await present({ type: 'card', card_value: 100 })).event).toBe(7);
    expect(await present({ type: 'card', card_value: 100 })).toMatchObject({ event: 6, reason: 'antipassback' });
  });

  it('a panic PIN opens the door and raises alarm cause 12', async () => {
    const { user } = await world();
    await create('pins', { value: '777', user_id: user, pin_type: 1 });
    await configure({ identifier: { pin_identification_enabled: '1' }, alarm: { panic_pin_enabled: '1' } });
    const outcome = await present({ type: 'pin', pin: '777' });
    expect(outcome).toMatchObject({ event: 7, duress: true, alarm: { triggered: true } });
    expect(await load('alarm_logs')).toEqual([
      expect.objectContaining({ cause: '12', access_log_id: String(outcome.access_log_id) }),
    ]);
  });

  it('two-person: 8 for the first, 7 when a compatible second presents, 5 on timeout', async () => {
    const { user, group, rule } = await world();
    const escort = await create('groups', { name: 'escort' });
    const second = await create('users', { name: 'Bia', registration: '2' });
    await create('user_groups', { user_id: second, group_id: escort });
    await create('group_access_rules', { group_id: escort, access_rule_id: rule });
    await create('cards', { value: 200, user_id: second });
    await create('group_compatibility', { group_id: group, compatible_group_id: escort });

    expect(await present({ type: 'card', card_value: 100 })).toMatchObject({ event: 8, doors: [] });
    expect(await present({ type: 'card', card_value: 200 })).toMatchObject({ event: 7, doors: [1] });

    await present({ type: 'card', card_value: 100 });
    await t.timers.fireAll();
    await expect.poll(async () => (await load('access_logs')).at(-1)).toMatchObject({ event: '5', user_id: String(user) });
    // Too late: the second person is now on their own.
    expect((await present({ type: 'card', card_value: 200 })).event).toBe(7);
  });

  it('in contingency, decides locally and accepts contingency cards', async () => {
    await world();
    await create('contingency_cards', { value: 555 });
    await configure({ general: { online: '1' } });
    expect((await present({ type: 'card', card_value: 555 })).source).toBe('online');
    await post('/api/operation-mode', { mode: 'CONTINGENCY' });
    expect(await present({ type: 'card', card_value: 555 })).toMatchObject({ source: 'local', event: 7, reason: 'contingency_card' });
    expect(await present({ type: 'card', card_value: 100 })).toMatchObject({ source: 'local', event: 7 });
  });
});

describe('notifications and online mode', () => {
  it('emits door and dao to the monitor on a granted access', async () => {
    const h = await new DeviceHarness().boot();
    t = h as unknown as TestApp;
    await h.configureMonitor();
    await h.post('/create_objects.fcgi', { object: 'users', values: [{ name: 'Ana', registration: '1' }] });
    await h.post('/api/simulate/identify', { type: 'card', card_value: 1 });
    await h.post('/create_objects.fcgi', { object: 'portals', values: [{ name: 'p', area_from_id: 1, area_to_id: 2 }] });
    await h.post('/create_objects.fcgi', { object: 'access_rules', values: [{ name: 'r', type: 1, priority: 0 }] });
    await h.post('/create_objects.fcgi', { object: 'user_access_rules', values: [{ user_id: 1, access_rule_id: 1 }] });
    await h.post('/create_objects.fcgi', { object: 'portal_access_rules', values: [{ portal_id: 1, access_rule_id: 1 }] });
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 9, user_id: 1 }] });
    const outcome = await h.post('/api/simulate/identify', { type: 'card', card_value: 9 });
    expect(outcome.body, JSON.stringify(outcome.body)).toMatchObject({ event: 7 });
    expect((await h.pushesTo('door')).length).toBeGreaterThan(0);
    expect((await h.pushesTo('dao')).length).toBeGreaterThan(0);
  });
});

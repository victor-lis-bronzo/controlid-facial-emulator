/**
 * `GET/PUT /api/device/identity`: the reader's serial and device id, editable at runtime (#222).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { DeviceHarness } from '../device-test-harness.js';
import { createDb } from '../../db/connection.js';
import { buildContainer } from '../../composition/container.js';
import { adoptPersistedDeviceId } from '../../composition/bootstrap.js';
import { TEST_RESOLVED } from '../test-helpers.js';
import { DeviceStateRepository } from '../../repositories/device-state-repository.js';

let h: DeviceHarness;

async function boot(resolved?: ConstructorParameters<typeof DeviceHarness>[0]): Promise<DeviceHarness> {
  h = await new DeviceHarness(resolved).boot();
  return h;
}

afterEach(async () => {
  await h.close();
});

const put = (body: unknown) => h.panel('PUT', '/api/device/identity', body);
const systemInfo = async () => (await h.post('/system_information.fcgi')).body;

describe('GET /api/device/identity', () => {
  it('shows the same values as system_information.fcgi, plus model and firmware', async () => {
    await boot();
    const res = await h.panel('GET', '/api/device/identity');
    const info = await systemInfo();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      deviceId: 478435,
      deviceSerial: '0X010000478435',
      generatedSerial: '0X010000478435',
      serialIsGenerated: true,
      deviceModel: 'idface-max',
      firmwareVersion: '7.14.0',
      firmwareLine: 'V7',
      locked: {},
      persistence: 'ephemeral',
    });
    expect(info.serial).toBe(res.body.deviceSerial);
    expect(info.device_id).toBe(String(res.body.deviceId));
  });

  it('reports which fields an environment variable locks', async () => {
    await boot({ deviceIdLocked: true, deviceSerialLocked: true });
    const res = await h.panel('GET', '/api/device/identity');
    expect(res.body.locked).toEqual({ deviceId: 'EMULATOR_DEVICE_ID', deviceSerial: 'EMULATOR_DEVICE_SERIAL' });
  });
});

describe('PUT /api/device/identity', () => {
  it('changes the device id and the serial that follows it', async () => {
    await boot();
    const res = await put({ deviceId: 1234 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deviceId: 1234, deviceSerial: '0X010000001234', serialIsGenerated: true });
    const info = await systemInfo();
    expect(info.device_id).toBe('1234');
    expect(info.serial).toBe('0X010000001234');
    expect(info.network.mac).toBe('00:14:2D:00:04:D2');
  });

  it('keeps a serial typed by hand when the device id changes, and restores the generated one on null', async () => {
    await boot();
    expect((await put({ deviceSerial: 'ABC123xyz' })).body).toMatchObject({
      deviceSerial: 'ABC123xyz',
      serialIsGenerated: false,
    });
    const afterId = await put({ deviceId: 77 });
    expect(afterId.body).toMatchObject({ deviceId: 77, deviceSerial: 'ABC123xyz', generatedSerial: '0X010000000077' });
    const restored = await put({ deviceSerial: null });
    expect(restored.body).toMatchObject({ deviceSerial: '0X010000000077', serialIsGenerated: true });
    expect((await systemInfo()).serial).toBe('0X010000000077');
  });

  it('accepts a numeric string id and a 17 character serial', async () => {
    await boot();
    expect((await put({ deviceId: '9001', deviceSerial: 'A'.repeat(17) })).status).toBe(200);
    expect((await systemInfo()).device_id).toBe('9001');
  });

  it.each([
    [{ deviceId: 0 }],
    [{ deviceId: -5 }],
    [{ deviceId: 1.5 }],
    [{ deviceId: 'abc' }],
    [{ deviceId: null }],
    [{ deviceSerial: '' }],
    [{ deviceSerial: 'A'.repeat(18) }],
    [{ deviceSerial: 'AB-12' }],
    [{ deviceSerial: 'AB 12' }],
    [{ deviceSerial: 'ÁB12' }],
    [{ deviceSerial: 12 }],
    [{}],
  ])('rejects %j with 400 and changes nothing', async (body) => {
    await boot();
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(res.body['error-description']).toBeTruthy();
    expect(await h.panel('GET', '/api/device/identity')).toMatchObject({
      body: { deviceId: 478435, deviceSerial: '0X010000478435' },
    });
  });

  it('applies nothing when one of two fields is invalid', async () => {
    await boot();
    expect((await put({ deviceId: 55, deviceSerial: 'bad serial' })).status).toBe(400);
    expect((await systemInfo()).device_id).toBe('478435');
  });

  it('refuses a field fixed by an environment variable with 409', async () => {
    await boot({ deviceIdLocked: true, deviceSerialLocked: true });
    const id = await put({ deviceId: 1 });
    expect(id.status).toBe(409);
    expect(id.body['error-description']).toContain('EMULATOR_DEVICE_ID');
    const serial = await put({ deviceSerial: 'ABC' });
    expect(serial.status).toBe(409);
    expect(serial.body['error-description']).toContain('EMULATOR_DEVICE_SERIAL');
    expect((await systemInfo()).serial).toBe('0X010000478435');
  });

  it('edits the unlocked field when only the other one is locked, and a locked serial ignores the id', async () => {
    await boot({ deviceSerialLocked: true });
    expect((await put({ deviceId: 42 })).body).toMatchObject({ deviceId: 42, deviceSerial: '0X010000478435' });
  });

  it('is recorded in the interception log like every other panel action', async () => {
    await boot();
    await put({ deviceId: 4321 });
    const log = (await h.panel('GET', '/api/interception')).body as unknown as {
      method: string;
      path: string;
      body: string;
    }[];
    const entry = log.find((r) => r.method === 'PUT' && r.path === '/api/device/identity');
    expect(entry).toBeDefined();
    expect(JSON.parse(entry?.body ?? '{}')).toEqual({ deviceId: 4321 });
  });
});

describe('services read the identity on each use', () => {
  it('the Monitor payloads, the heartbeat and the AFD file follow an edit without a restart', async () => {
    await boot();
    await h.configureMonitor();
    await put({ deviceId: 8888, deviceSerial: 'SER99' });

    await h.panel('POST', '/api/simulate/denied');
    expect((await h.pushesTo('dao'))[0]?.body.device_id).toBe(8888);

    await h.post('/set_configuration.fcgi', { monitor: { alive_interval: 10000 } });
    await h.app.heartbeatTimers.fireAll();
    expect((await h.pushesTo('device_is_alive'))[0]?.body.device_id).toBe(8888);

    const afd = await h.app.app.inject({ method: 'POST', url: `/export_afd.fcgi?session=${h.token}`, payload: {} });
    expect(String(afd.headers['content-disposition'])).toContain('AFDSER99.txt');
    expect(afd.body).toContain('00000000000SER99');
  });
});

describe('persistence', () => {
  const persistent = { ...TEST_RESOLVED, mode: 'persistent' as const };

  /** One "start": adopt the stored identity, build the container, return it. */
  const start = (db: ReturnType<typeof createDb>) =>
    buildContainer(db, adoptPersistedDeviceId(persistent, {}, db));

  it('keeps an edited id and a hand-typed serial across a restart; restore forgets the serial', () => {
    const db = createDb({ mode: 'ephemeral' });
    const first = start(db);
    first.identity.update({ deviceId: 5150, deviceSerial: 'KEEP123' });

    const second = start(db);
    expect(second.identity.snapshot()).toMatchObject({ deviceId: 5150, deviceSerial: 'KEEP123', serialIsGenerated: false });

    second.identity.update({ deviceSerial: null });
    const third = start(db);
    expect(third.identity.snapshot()).toMatchObject({
      deviceId: 5150,
      deviceSerial: '0X010000005150',
      serialIsGenerated: true,
    });
    db.$client.close();
  });

  it('re-derives the serial of a restarted reader whose serial was never typed', () => {
    const db = createDb({ mode: 'ephemeral' });
    start(db).identity.update({ deviceId: 600 });
    expect(start(db).identity.snapshot()).toMatchObject({ deviceId: 600, deviceSerial: '0X010000000600' });
    db.$client.close();
  });

  it('lets the environment win over a stored value and never stores it', () => {
    const db = createDb({ mode: 'ephemeral' });
    start(db).identity.update({ deviceId: 700, deviceSerial: 'STORED1' });
    // What resolveConfig produces when both variables are set.
    const env = { EMULATOR_DEVICE_ID: '4242', EMULATOR_DEVICE_SERIAL: 'ENVSER' };
    const fixed = buildContainer(
      db,
      adoptPersistedDeviceId(
        { ...persistent, deviceId: 4242, deviceSerial: 'ENVSER', deviceIdLocked: true, deviceSerialLocked: true },
        env,
        db,
      ),
    );
    expect(fixed.identity.snapshot()).toMatchObject({ deviceId: 4242, deviceSerial: 'ENVSER' });
    const state = new DeviceStateRepository(db);
    expect(state.get('device_id')).toBe('700');
    expect(state.get('device_serial')).toBe('STORED1');
    expect(() => fixed.identity.update({ deviceId: 1 })).toThrow(/EMULATOR_DEVICE_ID/);
    db.$client.close();
  });

  it('keeps the edit in memory only in ephemeral mode', () => {
    const db = createDb({ mode: 'ephemeral' });
    const container = buildContainer(db, TEST_RESOLVED);
    container.identity.update({ deviceId: 31337, deviceSerial: 'MEMONLY' });
    const state = new DeviceStateRepository(db);
    expect(state.get('device_id')).toBeUndefined();
    expect(state.get('device_serial')).toBeUndefined();
    expect(buildContainer(db, TEST_RESOLVED).identity.deviceId).toBe(478435);
    db.$client.close();
  });
});

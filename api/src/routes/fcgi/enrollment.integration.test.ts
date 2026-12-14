/**
 * Remote enrollment (#122) and the enrollment-result monitor notifications
 * (#127): `remote_enroll`, `cancel_remote_enroll`, `enroller_state`.
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { DeviceHarness, type Res } from '../device-test-harness.js';
import { login } from '../test-helpers.js';
import { syntheticPng } from '../../services/image-utils.js';
import { hashWithSalt } from '../../services/password-hash.js';

let h: DeviceHarness;

beforeEach(async () => {
  h = await new DeviceHarness().boot();
});
afterEach(async () => {
  await h.close();
});

const DEVICE_ID = 478435;
const NOW_S = 1_700_000_000;
const photo = (seed: number): Buffer => syntheticPng(200, 200, seed);
const complete = (body: unknown): Promise<Res> => h.panel('POST', '/api/enrollment/complete', body);
const state = async (): Promise<Record<string, unknown>> => (await h.get('/enroller_state.fcgi')).body;

/** Start a `sync` enrollment: the request stays open until the capture is injected. */
async function startSync(body: Record<string, unknown>): Promise<{ result: Promise<Res> }> {
  const request = h.post('/remote_enroll.fcgi', { sync: true, ...body });
  for (let i = 0; i < 50 && (await state()).enroller_state === 'NORMAL_STATE'; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return { result: request };
}

describe('enroller_state', () => {
  it('is idle at first, with the documented fields', async () => {
    expect((await h.get('/enroller_state.fcgi')).body).toEqual({
      enroller_state: 'NORMAL_STATE',
      biometry_state: 'NOT_ENROLLING',
      last_enroll: false,
      last_enroll_error: 'UNKNOWN',
    });
    expect((await h.post('/enroller_state.fcgi')).status).toBe(405);
  });

  it.each([
    ['face', 'ENROLL_FACE_STATE'],
    ['card', 'ENROLL_CARD_STATE'],
    ['pin', 'ENROLL_PIN_STATE'],
    ['password', 'ENROLL_PASSWORD_STATE'],
  ])('shows %s enrollment as %s while pending, and idle again once cancelled', async (type, expected) => {
    const request = await startSync({ type });
    expect((await state()).enroller_state).toBe(expected);
    expect(((await h.panel('GET', '/api/enrollment')).body as { pending: { type: string } }).pending.type).toBe(type);
    await h.post('/cancel_remote_enroll.fcgi');
    expect((await request.result).body).toEqual({
      success: false,
      user_id: 0,
      device_id: DEVICE_ID,
      error: 'CANCELLED',
    });
    expect(await state()).toMatchObject({
      enroller_state: 'NORMAL_STATE',
      last_enroll: false,
      last_enroll_error: 'CANCELLED',
    });
  });
});

describe('remote_enroll: validation', () => {
  it('needs a known type, a boolean sync / save and user_id when saving', async () => {
    expect((await h.post('/remote_enroll.fcgi', {})).status).toBe(400);
    expect((await h.post('/remote_enroll.fcgi', { type: 'iris' })).status).toBe(400);
    expect((await h.post('/remote_enroll.fcgi', { type: 'face', save: 'yes' })).status).toBe(400);
    expect((await h.post('/remote_enroll.fcgi', { type: 'face', save: true })).status).toBe(400);
    expect((await h.post('/remote_enroll.fcgi', { type: 'face', message: 3 })).status).toBe(400);
    expect((await state()).enroller_state).toBe('NORMAL_STATE');
  });

  it('refuses fingerprint enrollment: the devices have no fingerprint reader', async () => {
    const res = await h.post('/remote_enroll.fcgi', { type: 'biometry', user_id: 1, save: true });
    expect(res.status).toBe(400);
    expect(res.body['error-description']).toContain('no fingerprint reader');
  });

  it('refuses a second enrollment while one is in progress', async () => {
    const request = await startSync({ type: 'card' });
    expect((await h.post('/remote_enroll.fcgi', { type: 'pin' })).status).toBe(400);
    await h.post('/cancel_remote_enroll.fcgi');
    await request.result;
  });

  it('save for a user that does not exist fails at once with USER_NONEXISTENT', async () => {
    const res = await h.post('/remote_enroll.fcgi', { type: 'face', user_id: 999, save: true, sync: true });
    expect(res.body).toEqual({ success: false, user_id: 999, device_id: DEVICE_ID, error: 'USER_NONEXISTENT' });
    expect(await state()).toMatchObject({ enroller_state: 'NORMAL_STATE', last_enroll: false });
    expect((await state()).last_enroll_error).toBe('USER_NONEXISTENT');
  });

  it('cancel with nothing pending is a no-op', async () => {
    expect((await h.post('/cancel_remote_enroll.fcgi')).body).toEqual({});
    expect((await state()).last_enroll_error).toBe('UNKNOWN');
  });

  it('completing with nothing pending is rejected', async () => {
    expect((await complete({ value: 1 })).status).toBe(400);
  });
});

describe('face', () => {
  it('sync + save: stores the photo on the user and answers with user_image', async () => {
    const user = await h.createUser();
    const request = await startSync({ type: 'face', user_id: user, save: true });
    const done = await complete({ image_base64: photo(1).toString('base64') });
    expect(done.body).toMatchObject({ enroller_state: 'NORMAL_STATE', last_enroll: true });
    expect((await request.result).body).toEqual({
      success: true,
      user_id: user,
      device_id: DEVICE_ID,
      user_image: photo(1).toString('base64'),
    });
    expect((await h.get(`/user_get_image.fcgi?user_id=${user}`)).rawBytes.equals(photo(1))).toBe(true);
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [user] });
  });

  it('sync answers with face_template when online_client.extract_face_template is 1', async () => {
    await h.post('/set_configuration.fcgi', { online_client: { extract_face_template: 1 } });
    const request = await startSync({ type: 'face' });
    await complete({ image_base64: photo(1).toString('base64') });
    const body = (await request.result).body;
    expect(body.user_image).toBeUndefined();
    expect(Buffer.from(body.face_template, 'base64')).toHaveLength(1024);
    expect(body.user_id).toBe(0);
  });

  it('async + not saved: pushes user_image to the monitor and stores nothing', async () => {
    await h.configureMonitor();
    const user = await h.createUser();
    expect((await h.post('/remote_enroll.fcgi', { type: 'face', user_id: user })).body).toEqual({});
    expect((await state()).enroller_state).toBe('ENROLL_FACE_STATE');
    await complete({ image_base64: photo(1).toString('base64') });
    const [push] = await h.pushesTo('user_image');
    expect(push?.body).toEqual({
      user_id: user,
      user_image: photo(1).toString('base64'),
      device_id: DEVICE_ID,
      time: NOW_S,
    });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [] });
    expect(await h.pushesTo('face_template')).toHaveLength(0);
  });

  it('async + not saved: pushes face_template when enroller.return_face_template is 1', async () => {
    await h.configureMonitor();
    await h.post('/set_configuration.fcgi', { enroller: { return_face_template: 1 } });
    await h.post('/remote_enroll.fcgi', { type: 'face', user_id: 5 });
    await complete({ image_base64: photo(1).toString('base64') });
    const [push] = await h.pushesTo('face_template');
    expect(Object.keys(push?.body ?? {}).sort()).toEqual(['device_id', 'face_template', 'time', 'user_id']);
    expect(Buffer.from(push?.body.face_template, 'base64')).toHaveLength(1024);
    expect(await h.pushesTo('user_image')).toHaveLength(0);
  });

  it('async + save: stores it and notifies nothing', async () => {
    await h.configureMonitor();
    const user = await h.createUser();
    await h.post('/remote_enroll.fcgi', { type: 'face', user_id: user, save: true });
    await complete({ image_base64: photo(1).toString('base64') });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [user] });
    expect(await h.pushesTo('user_image')).toHaveLength(0);
  });

  it('sync + save past the licence limit fails with TEMPLATE_LIMIT_REACHED and stores nothing', async () => {
    h.app.container.capacity.maxFaces = (): number => 1;
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    const request = await startSync({ type: 'face', user_id: b, save: true });
    await complete({ image_base64: photo(2).toString('base64') });
    expect((await request.result).body).toEqual({
      success: false,
      user_id: b,
      device_id: DEVICE_ID,
      error: 'TEMPLATE_LIMIT_REACHED',
    });
    expect(await state()).toMatchObject({ last_enroll: false, last_enroll_error: 'TEMPLATE_LIMIT_REACHED' });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
  });

  it('async + save past the licence limit records TEMPLATE_LIMIT_REACHED and stores nothing', async () => {
    h.app.container.capacity.maxFaces = (): number => 1;
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    await h.post('/remote_enroll.fcgi', { type: 'face', user_id: b, save: true });
    await complete({ image_base64: photo(2).toString('base64') });
    expect(await state()).toMatchObject({ last_enroll: false, last_enroll_error: 'TEMPLATE_LIMIT_REACHED' });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
  });

  it('replacing the face of a user that already has one is allowed at the limit', async () => {
    h.app.container.capacity.maxFaces = (): number => 1;
    const a = await h.createUser('A');
    await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    const request = await startSync({ type: 'face', user_id: a, save: true });
    await complete({ image_base64: photo(3).toString('base64') });
    expect((await request.result).body).toMatchObject({ success: true, user_id: a });
  });

  it('a face that belongs to another user fails with FACE_EXISTS and the match info', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    await h.call('POST', `/user_set_image.fcgi?user_id=${a}&timestamp=1`, undefined, {
      contentType: 'application/octet-stream',
      raw: photo(1),
    });
    const request = await startSync({ type: 'face', user_id: b, save: true });
    await complete({ image_base64: photo(1).toString('base64') });
    expect((await request.result).body).toEqual({
      success: false,
      user_id: b,
      device_id: DEVICE_ID,
      error: 'FACE_EXISTS',
      info: { match_user_id: a, match_confidence: 1000 },
    });
    expect(await state()).toMatchObject({ last_enroll: false, last_enroll_error: 'FACE_EXISTS' });
    expect((await h.get('/user_list_images.fcgi')).body).toEqual({ user_ids: [a] });
  });

  it('the same user may re-enroll the face he already has', async () => {
    const a = await h.createUser('A');
    for (let i = 0; i < 2; i += 1) {
      const request = await startSync({ type: 'face', user_id: a, save: true });
      await complete({ image_base64: photo(1).toString('base64') });
      expect((await request.result).body.success).toBe(true);
    }
  });

  it('an unusable capture is rejected and the enrollment stays pending', async () => {
    const request = await startSync({ type: 'face' });
    expect((await complete({})).status).toBe(400);
    expect((await complete({ image_base64: Buffer.from('nope').toString('base64') })).status).toBe(400);
    expect((await state()).enroller_state).toBe('ENROLL_FACE_STATE');
    await complete({ image_base64: photo(1).toString('base64') });
    expect((await request.result).body.success).toBe(true);
  });

  it('a failure can be injected', async () => {
    const request = await startSync({ type: 'face' });
    expect((await complete({ error: 'NOPE' })).status).toBe(400);
    await complete({ error: 'TEMPLATE_LIMIT_REACHED' });
    expect((await request.result).body).toMatchObject({ success: false, error: 'TEMPLATE_LIMIT_REACHED' });
    expect((await state()).last_enroll_error).toBe('TEMPLATE_LIMIT_REACHED');
  });
});

describe('card', () => {
  it('sync + save: stores the card for the user and answers with card_value and num_bits', async () => {
    const user = await h.createUser();
    const request = await startSync({ type: 'card', user_id: user, save: true });
    await complete({ value: 123456789, num_bits: 34 });
    expect((await request.result).body).toEqual({
      success: true,
      user_id: user,
      device_id: DEVICE_ID,
      card_value: 123456789,
      num_bits: 34,
    });
    const cards = (await h.post('/load_objects.fcgi', { object: 'cards' })).body.cards;
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ value: 123456789, user_id: user });
  });

  it('async + not saved: pushes the card notification', async () => {
    await h.configureMonitor();
    await h.post('/remote_enroll.fcgi', { type: 'card', user_id: 7 });
    await complete({ value: '132456789' });
    expect((await h.pushesTo('card'))[0]?.body).toEqual({
      user_id: 7,
      value: 132456789,
      device_id: DEVICE_ID,
      time: NOW_S,
    });
  });

  it('a card owned by another user fails with CARD_EXISTS', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    await h.post('/create_objects.fcgi', { object: 'cards', values: [{ value: 55, user_id: a }] });
    const request = await startSync({ type: 'card', user_id: b, save: true });
    await complete({ value: 55 });
    expect((await request.result).body).toMatchObject({ success: false, error: 'CARD_EXISTS' });
    expect((await h.post('/load_objects.fcgi', { object: 'cards' })).body.cards).toHaveLength(1);
  });

  it('rejects a malformed card number', async () => {
    const request = await startSync({ type: 'card' });
    expect((await complete({ value: 'abc' })).status).toBe(400);
    await h.post('/cancel_remote_enroll.fcgi');
    await request.result;
  });
});

describe('pin and password', () => {
  it('pin: save stores it (one per user), sync answers with pin_value, duplicates fail with PIN_EXISTS', async () => {
    const a = await h.createUser('A');
    const b = await h.createUser('B');
    let request = await startSync({ type: 'pin', user_id: a, save: true });
    await complete({ value: '1324' });
    expect((await request.result).body).toEqual({ success: true, user_id: a, device_id: DEVICE_ID, pin_value: '1324' });
    expect((await h.post('/load_objects.fcgi', { object: 'pins' })).body.pins[0]).toMatchObject({
      value: '1324',
      user_id: a,
    });

    request = await startSync({ type: 'pin', user_id: b, save: true });
    await complete({ value: '1324' });
    expect((await request.result).body).toMatchObject({ success: false, error: 'PIN_EXISTS' });

    request = await startSync({ type: 'pin', user_id: a, save: true });
    await complete({ value: '9999' });
    await request.result;
    expect((await h.post('/load_objects.fcgi', { object: 'pins' })).body.pins).toHaveLength(1);
    expect((await h.post('/load_objects.fcgi', { object: 'pins' })).body.pins[0].value).toBe('9999');
  });

  it('password: save stores the hash and salt on the user', async () => {
    const a = await h.createUser();
    const request = await startSync({ type: 'password', user_id: a, save: true });
    await complete({ value: 'secret1' });
    expect((await request.result).body).toEqual({ success: true, user_id: a, device_id: DEVICE_ID, password_value: 'secret1' });
    const user = (await h.post('/load_objects.fcgi', { object: 'users', where: { users: { id: a } } })).body.users[0];
    expect(user.password).toBe(hashWithSalt('secret1', user.salt));
  });

  it('async + not saved: pushes pin and password, and the interception log never holds the value', async () => {
    await h.configureMonitor();
    await h.post('/remote_enroll.fcgi', { type: 'pin', user_id: 3 });
    await complete({ value: '4321' });
    await h.post('/remote_enroll.fcgi', { type: 'password', user_id: 3 });
    await complete({ value: 'hunter2' });
    expect((await h.pushesTo('pin'))[0]?.body).toEqual({ user_id: 3, value: '4321', device_id: DEVICE_ID, time: NOW_S });
    expect((await h.pushesTo('password'))[0]?.body).toEqual({
      user_id: 3,
      value: 'hunter2',
      device_id: DEVICE_ID,
      time: NOW_S,
    });
    const log = JSON.stringify(await h.app.container.logger.query());
    expect(log).not.toContain('4321');
    expect(log).not.toContain('hunter2');
    expect(log).toContain('[REDACTED]');
  });
});

describe('the user disappears while the enrollment is pending', () => {
  it('a deleted user ends the enrollment with USER_NONEXISTENT instead of leaving it pending', async () => {
    const user = await h.createUser();
    const request = await startSync({ type: 'face', user_id: user, save: true });
    await h.post('/destroy_objects.fcgi', { object: 'users', where: { users: { id: user } } });
    const done = await complete({ image_base64: photo(1).toString('base64') });
    expect(done.body).toMatchObject({
      enroller_state: 'NORMAL_STATE',
      last_enroll: false,
      last_enroll_error: 'USER_NONEXISTENT',
    });
    expect((await request.result).body).toEqual({
      success: false,
      user_id: user,
      device_id: DEVICE_ID,
      error: 'USER_NONEXISTENT',
    });
    expect(h.app.timers.pending()).toEqual([]);
  });

  it('the same holds for a card', async () => {
    const user = await h.createUser();
    const request = await startSync({ type: 'card', user_id: user, save: true });
    await h.post('/destroy_objects.fcgi', { object: 'users', where: { users: { id: user } } });
    await complete({ value: 77 });
    expect((await request.result).body).toMatchObject({ success: false, error: 'USER_NONEXISTENT' });
    expect((await h.post('/load_objects.fcgi', { object: 'cards' })).body.cards ?? []).toHaveLength(0);
  });
});

describe('general.keep_user_image=0', () => {
  it('a saved face enrollment keeps the template and the timestamp but not the photo', async () => {
    await h.post('/set_configuration.fcgi', { general: { keep_user_image: '0' } });
    const user = await h.createUser();
    const request = await startSync({ type: 'face', user_id: user, save: true });
    await complete({ image_base64: photo(1).toString('base64') });
    expect((await request.result).body.success).toBe(true);
    expect((await h.get(`/user_get_image.fcgi?user_id=${user}`)).status).toBe(404);
    expect((await h.get('/face_template_count_distinct.fcgi')).body).toEqual({ count: 1 });
  });
});

describe('timeout, reboot and factory reset', () => {
  it('times out like the real enrollment', async () => {
    const request = await startSync({ type: 'card' });
    expect(h.app.timers.pending()).toEqual([30_000]); // below nginx's 60 s proxy_read_timeout
    await h.app.timers.fireAll();
    expect((await request.result).body).toMatchObject({ success: false, error: 'TIMEOUT' });
    expect(await state()).toMatchObject({ enroller_state: 'NORMAL_STATE', last_enroll_error: 'TIMEOUT' });
    expect(h.app.timers.pending()).toEqual([]);
  });

  it('completing disarms the timeout', async () => {
    const request = await startSync({ type: 'card' });
    await complete({ value: 1 });
    await request.result;
    expect(h.app.timers.pending()).toEqual([]);
  });

  it('a reboot cancels the pending enrollment', async () => {
    const request = await startSync({ type: 'card' });
    await h.post('/reboot.fcgi');
    expect((await request.result).body).toMatchObject({ error: 'CANCELLED' });
  });

  it('a factory reset clears the last result too', async () => {
    const request = await startSync({ type: 'card' });
    await h.post('/cancel_remote_enroll.fcgi');
    await request.result;
    await h.post('/reset_to_factory_default.fcgi', {});
    h.token = await login(h.app.app); // the reset ended every session
    expect(await state()).toMatchObject({ last_enroll: false, last_enroll_error: 'UNKNOWN' });
  });
});

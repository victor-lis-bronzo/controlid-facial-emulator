/**
 * Online mode (#128, #129) and Push mode (#130): the requests the device makes
 * and what it does with the answers.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createDb } from '../../db/connection.js';
import { InMemoryAssetStorage } from '../../repositories/asset-storage-memory.js';
import { buildContainer, type Container } from '../../composition/container.js';
import { buildApp } from '../../composition/app.js';
import { InMemoryPhotoStorage, ManualSchedule, TEST_RESOLVED, login, jpegBytes } from '../test-helpers.js';
import type { DeviceHttpRequest } from '../../services/device-http.js';
import { encodeIdentifier } from '../../services/online-client-service.js';

interface Sent extends DeviceHttpRequest {
  url: string;
}

const NOW = 1_700_000_000_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

class Harness {
  app!: FastifyInstance;
  container!: Container;
  timers = new ManualSchedule();
  sent: Sent[] = [];
  /** What the server answers; throw to be unreachable. */
  reply: (request: Sent) => { statusCode?: number; body?: unknown } = () => ({});
  private session = '';

  async boot(resolved: typeof TEST_RESOLVED = TEST_RESOLVED): Promise<this> {
    const db = createDb({ mode: 'ephemeral' });
    this.container = buildContainer(db, resolved, {
      now: () => NOW,
      hardwareSchedule: this.timers.schedule,
      photoStorage: new InMemoryPhotoStorage(),
      assetStorage: new InMemoryAssetStorage(),
      pushHttpPost: async () => ({ statusCode: 200 }),
      pushSleep: async () => {},
      deviceHttp: async (url, init) => {
        const request = { url, ...init };
        this.sent.push(request);
        const { statusCode = 200, body = '' } = this.reply(request);
        const bytes =
          Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
        return { statusCode, body: bytes };
      },
    });
    this.app = await buildApp(this.container, TEST_RESOLVED, { env: {} });
    this.session = await login(this.app);
    return this;
  }

  async post(url: string, payload: unknown = {}): Promise<{ status: number; body: Body }> {
    const target = url.startsWith('/api') ? url : `${url}?session=${this.session}`;
    const response = await this.app.inject({ method: 'POST', url: target, payload: payload as object });
    return { status: response.statusCode, body: response.body === '' ? null : response.json() };
  }

  async goOnline(local: 0 | 1, client: Record<string, unknown> = {}): Promise<void> {
    const { body } = await this.post('/create_objects.fcgi', {
      object: 'devices',
      values: [{ name: 'server', ip: 'http://server.test/api', public_key: '' }],
    });
    const result = await this.post('/set_configuration.fcgi', {
      general: { online: '1', local_identification: String(local) },
      online_client: { server_id: String(body.ids[0]), ...client },
    });
    expect(result.status).toBe(200);
  }

  async logs(): Promise<Record<string, string>[]> {
    return (await this.post('/load_objects.fcgi', { object: 'access_logs' })).body.access_logs;
  }

  async close(): Promise<void> {
    await this.app.close();
  }
}

const form = (request: Sent | undefined): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(request?.body ?? ''));

let h: Harness;

afterEach(async () => {
  await h.close();
});

describe('online identification events (#128)', () => {
  it('encodes identifier_id as the docs do', async () => {
    h = await new Harness().boot();
    expect(encodeIdentifier('win0')).toBe(2003398144);
  });

  it('sends the card itself in Enterprise mode', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    const { status } = await h.post('/api/online/identify', { type: 'card', card_value: 123456 });
    expect(status).toBe(200);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      url: 'http://server.test/api/new_card.fcgi',
      method: 'POST',
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(form(h.sent[0])).toMatchObject({
      device_id: '478435',
      identifier_id: '2003398144',
      card_value: '123456',
      panic: '0',
      time: '1700000000',
      portal_id: '1',
      block_read_error: '0',
    });
  });

  it.each([
    [{ type: 'qrcode', qrcode_value: 'abc' }, 'new_qrcode.fcgi', { qrcode_value: 'abc' }],
    [{ type: 'pin', pin: '4321' }, 'new_pin.fcgi', { pin: '4321' }],
    [
      { type: 'user_password', user_id: 9, password: 's3cret' },
      'new_user_id_and_password.fcgi',
      { user_id: '9', password: 's3cret' },
    ],
  ])('sends %o to %s', async (input, endpoint, fields) => {
    h = await new Harness().boot();
    await h.goOnline(0);
    await h.post('/api/online/identify', input);
    expect(h.sent[0]?.url).toBe(`http://server.test/api/${endpoint}`);
    expect(form(h.sent[0])).toMatchObject(fields);
  });

  it('sends a face template (single `template` on firmware V7)', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    await h.post('/api/online/identify', { type: 'face', image_base64: jpegBytes().toString('base64') });
    expect(h.sent[0]?.url).toBe('http://server.test/api/new_face_template.fcgi');
    expect(form(h.sent[0]).template).toMatch(/^[A-Za-z0-9+/]+=*$/);
  });

  it('sends new_user_identified in Pro mode', async () => {
    h = await new Harness().boot();
    await h.goOnline(1);
    const user = await h.post('/create_objects.fcgi', {
      object: 'users',
      values: [{ name: 'Ana', registration: '1' }],
    });
    await h.post('/api/online/identify', { type: 'card', card_value: 7, user_id: user.body.ids[0] });
    expect(h.sent[0]?.url).toBe('http://server.test/api/new_user_identified.fcgi');
    expect(form(h.sent[0])).toMatchObject({
      event: '7',
      user_id: String(user.body.ids[0]),
      user_name: 'Ana',
      card_value: '7',
      user_has_image: '2',
    });
  });

  it('keeps passwords and PINs out of the interception log', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    await h.post('/api/online/identify', { type: 'pin', pin: '998877' });
    await h.post('/api/online/identify', { type: 'user_password', user_id: 1, password: 's3cret-x' });
    const records = await h.container.logger.query();
    expect(JSON.stringify(records)).not.toMatch(/998877|s3cret-x/);
  });

  it('refuses when online mode is off, and a local identification in Enterprise mode', async () => {
    h = await new Harness().boot();
    expect((await h.post('/api/online/identify', { type: 'pin', pin: '1' })).status).toBe(400);
    await h.goOnline(0);
    expect((await h.post('/api/online/identify', { type: 'user', user_id: 1 })).status).toBe(400);
    expect(h.sent).toHaveLength(0);
  });

  it('reports no_target when no server is registered', async () => {
    h = await new Harness().boot();
    await h.post('/set_configuration.fcgi', { general: { online: '1' } });
    const { body } = await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    expect(body).toMatchObject({ success: false, failureCategory: 'no_target', attempts: 0 });
  });

  it('sends new_user_enrolled and face_template_create', async () => {
    h = await new Harness().boot();
    await h.goOnline(1);
    const user = await h.post('/create_objects.fcgi', {
      object: 'users',
      values: [{ name: 'Ana', registration: 'r1' }],
    });
    const id = user.body.ids[0] as number;
    await h.container.userAdmin.setPhoto(id, jpegBytes(), 'image/jpeg');
    h.sent.length = 0;
    await h.post('/api/online/user-enrolled', { user_id: id });
    expect(h.sent[0]?.url).toBe('http://server.test/api/new_user_enrolled.fcgi');
    expect(JSON.parse(h.sent[0]?.body ?? '')).toMatchObject({ user_id: id, image_timestamp: 1700000000 });

    h.sent.length = 0;
    await h.container.online.faceTemplateCreated(id, 'dGVtcGxhdGU=');
    expect(JSON.parse(h.sent[0]?.body ?? '')).toEqual({
      user_id: String(id),
      registration: 'r1',
      device_id: '478435',
      face_template: 'dGVtcGxhdGU=',
    });
  });
});

describe('online audit (#178)', () => {
  it('face_create carries the photo and its size', async () => {
    h = await new Harness().boot();
    await h.goOnline(1);
    h.sent.length = 0;
    const image = jpegBytes().toString('base64');
    await h.container.online.faceCreated(7, image);
    expect(h.sent[0]?.url).toBe('http://server.test/api/face_create.fcgi');
    const body = JSON.parse(h.sent[0]?.body ?? '');
    expect(body).toMatchObject({ user_id: 7, device_id: 478435, face: { image } });
    expect(typeof body.face.width).toBe('number');
    expect(typeof body.face.height).toBe('number');
  });

  it('new_rex_log sends the exit-button event', async () => {
    h = await new Harness().boot();
    await h.goOnline(1);
    h.sent.length = 0;
    expect((await h.post('/api/online/rex-log', { user_id: 3, portal_id: 1 })).status).toBe(200);
    expect(h.sent[0]?.url).toBe('http://server.test/api/new_rex_log.fcgi');
    expect(JSON.parse(h.sent[0]?.body ?? '')).toEqual({
      device_id: 478435,
      rex_log: { time: 1700000000, event: 11, user_id: 3, portal_id: 1 },
    });
  });

  it('event 4 (pending) keeps next_event and neither logs nor opens', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    h.reply = () => ({ body: { result: { event: 4, next_event: 'biometry', user_name: 'Test', user_id: 0 } } });
    const { body } = await h.post('/api/online/identify', { type: 'card', card_value: 9 });
    expect(body.applied).toMatchObject({ event: 4, next_event: 'biometry', access_log_id: null });
    expect(await h.logs()).toHaveLength(0);
  });

  it('is rejected when online mode is off', async () => {
    h = await new Harness().boot();
    expect((await h.post('/api/online/rex-log', {})).status).toBe(400);
  });
});

describe('server result and contingency (#129)', () => {
  it('runs the actions, shows the message and writes the access log', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    h.reply = () => ({
      body: {
        result: {
          event: 7,
          user_id: 6,
          portal_id: 1,
          message: 'Welcome',
          actions: [
            { action: 'door', parameters: 'door=1' },
            { action: 'catra', parameters: 'allow=clockwise' },
          ],
        },
      },
    });
    const { body } = await h.post('/api/online/identify', { type: 'card', card_value: 55 });
    expect(body.applied).toMatchObject({ event: 7, message: 'Welcome' });
    expect(body.applied.actions.map((a: { status: string }) => a.status)).toEqual(['executed', 'rejected']);
    expect((await h.post('/doors_state.fcgi')).body.doors[0].open).toBe(true);
    const logs = await h.logs();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: 7, user_id: 6, card_value: 55 });
  });

  it('does nothing on event 14 (no response)', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    h.reply = () => ({ body: { result: { event: 14, actions: [{ action: 'door', parameters: 'door=1' }] } } });
    await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    expect((await h.post('/doors_state.fcgi')).body.doors[0].open).toBe(false);
    expect(await h.logs()).toHaveLength(0);
  });

  it('fetches the user photo when the result says there is one', async () => {
    h = await new Harness().boot();
    await h.goOnline(0);
    h.reply = (request) =>
      request.method === 'GET' ? { body: jpegBytes(32) } : { body: { result: { event: 7, user_id: 3, user_image: true } } };
    const { body } = await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    expect(h.sent[1]?.url).toBe('http://server.test/api/user_get_image.fcgi?user_id=3');
    expect(body.applied.user_image).toEqual({ fetched: true, bytes: 32 });
  });

  const down = (): never => {
    throw new Error('ECONNREFUSED');
  };

  it('enters contingency after 3 failures and leaves on the first answered device_is_alive', async () => {
    h = await new Harness().boot();
    await h.goOnline(0, { contingency_enabled: '1' });
    h.reply = down;
    const { body } = await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    expect(body).toMatchObject({ success: false, attempts: 3, operation_mode: 'CONTINGENCY' });

    h.sent.length = 0;
    const offline = await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    expect(offline.body.mode).toBe('contingency');
    expect(h.sent).toHaveLength(0);

    await h.timers.fireAll();
    expect(h.sent.map((r) => r.url)).toEqual(['http://server.test/api/device_is_alive.fcgi']);
    expect(JSON.parse(h.sent[0]?.body ?? '')).toEqual({ access_logs: 0 });
    expect(h.container.operationMode.state().mode_name).toBe('CONTINGENCY');

    h.reply = () => ({});
    await h.timers.fireAll();
    expect(h.container.operationMode.state().mode_name).toBe('DEFAULT');
    expect(h.timers.pending()).toEqual([]);
  });

  it('counts failures across events and stays online when contingency is disabled', async () => {
    h = await new Harness().boot();
    await h.goOnline(0, { max_request_attempts: '1' });
    h.reply = down;
    for (let i = 0; i < 4; i += 1) {
      await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    }
    expect(h.container.operationMode.state().mode_name).toBe('DEFAULT');
    await h.post('/set_configuration.fcgi', { online_client: { contingency_enabled: '1' } });
    await h.post('/api/online/identify', { type: 'pin', pin: '1' });
    expect(h.container.operationMode.state().mode_name).toBe('CONTINGENCY');
    await h.post('/set_configuration.fcgi', { general: { online: '0' } });
    expect(h.container.operationMode.state().mode_name).toBe('DEFAULT');
  });
});

describe('Push mode (#130)', () => {
  async function configured(command: unknown): Promise<void> {
    h = await new Harness().boot();
    h.reply = (request) => (request.method === 'GET' ? { body: command } : {});
    const set = await h.post('/set_configuration.fcgi', {
      push_server: { push_remote_address: 'push.test:9000', push_request_period: '5' },
    });
    expect(set.status).toBe(200);
  }

  const results = (): Body => JSON.parse(h.sent.find((r) => r.url.includes('/result'))?.body ?? 'null');

  it('polls every push_request_period and stays idle on an empty answer', async () => {
    await configured('');
    expect(h.timers.pending()).toEqual([5000]);
    await h.timers.fireAll();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]?.url).toMatch(/^http:\/\/push\.test:9000\/push\?deviceId=478435&uuid=[0-9a-f-]{36}$/);
    await expect.poll(() => h.timers.pending()).toEqual([5000]);
    await h.post('/set_configuration.fcgi', { push_server: { push_remote_address: '' } });
    expect(h.timers.pending()).toEqual([]);
  });

  it('polls again at once after a command ran, unless the period is strict (#146)', async () => {
    const command = { verb: 'POST', endpoint: 'load_objects', body: { object: 'users' } };
    for (const [strict, next] of [[false, 0], [true, 5000]] as const) {
      h = await new Harness().boot({ ...TEST_RESOLVED, pushStrictPeriod: strict });
      h.reply = (request) => (request.method === 'GET' ? { body: command } : {});
      await h.post('/set_configuration.fcgi', {
        push_server: { push_remote_address: 'push.test:9000', push_request_period: '5' },
      });
      await h.timers.fireAll();
      await expect.poll(() => h.timers.pending()).toEqual([next]);
    }
  });

  it('runs a command and reports it with the same uuid', async () => {
    await configured({ verb: 'POST', endpoint: 'load_objects', body: { object: 'users' } });
    const { body } = await h.post('/api/push/poll');
    expect(body).toMatchObject({ status: 'executed', commands: 1, reported: true });
    expect(h.sent[1]?.url).toBe('http://push.test:9000/result?deviceId=478435');
    expect(results()).toEqual({ uuid: body.uuid, endpoint: 'load_objects', response: JSON.stringify({ users: [] }) });
  });

  it('reports errors, and refuses paths outside the .fcgi routes', async () => {
    await configured({ endpoint: '../api/identities', verb: 'GET' });
    await h.post('/api/push/poll');
    expect(results().error).toMatch(/Invalid endpoint/);
    h.sent.length = 0;
    h.reply = (request) => (request.method === 'GET' ? { body: { endpoint: 'load_objects', body: {} } } : {});
    await h.post('/api/push/poll');
    expect(results().error).toEqual(expect.any(String));
    expect(results()).not.toHaveProperty('response');
  });

  it('answers a transactions batch item by item', async () => {
    await configured({
      transactions: [
        { transactionid: '1', endpoint: 'message_to_screen', body: { message: 'hi', timeout: 100 } },
        { transactionid: '2', endpoint: 'nope' },
      ],
    });
    await h.post('/api/push/poll');
    expect(results().transactions_results).toEqual([
      { transactionid: 1, success: true, response: '{}' },
      { transactionid: 2, success: false, response: expect.any(String) },
    ]);
  });

  it('survives a reboot command and keeps polling', async () => {
    await configured({ endpoint: 'reboot' });
    const { body } = await h.post('/api/push/poll');
    expect(body.reported).toBe(true);
    await h.timers.fireAll();
    await expect.poll(() => h.timers.pending()).toEqual([5000]);
  });

  it('change_idcloud_code changes the code system_information reports', async () => {
    h = await new Harness().boot();
    const session = await login(h.app);
    await h.app.inject({ method: 'GET', url: `/change_idcloud_code.fcgi?session=${session}` });
    expect((await h.post('/system_information.fcgi')).body.iDCloud_code).toMatch(/^[0-9A-F]{8}$/);
  });
});

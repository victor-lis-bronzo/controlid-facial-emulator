/**
 * Conformance against the official sample servers (https://github.com/controlid/integracao,
 * "Controle de Acesso": *Servidor Online - NodeJS*, *Exemplo API Monitor - NodeJS*,
 * *Exemplo API Modo Push - NodeJS*) (#179).
 *
 * These are contract tests against recording fakes of the sample servers: each fake exposes the
 * routes and answers the samples document (see the README "References"), as a real HTTP server on
 * 127.0.0.1. The emulator talks to them over real HTTP — no injected HTTP clients — so what is
 * asserted is what an integrator server built on those samples receives. The fakes are not the
 * official code: they only follow its documented behaviour.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '../db/connection.js';
import { buildApp } from '../composition/app.js';
import { InMemoryAssetStorage } from '../repositories/asset-storage-memory.js';
import { buildContainer, type Container } from '../composition/container.js';
import {
  InMemoryPhotoStorage,
  ManualSchedule,
  TEST_RESOLVED,
  jpegBytes,
  login,
} from '../routes/test-helpers.js';

interface Received {
  method: string;
  url: string;
  contentType: string;
  body: string;
}

/** A sample server: records every request and answers with `answer`. */
class SampleServer {
  readonly received: Received[] = [];
  private server!: Server;
  port = 0;
  answer: (request: Received) => { status?: number; type?: string; body?: unknown } = () => ({});

  async start(): Promise<this> {
    this.server = createServer((req: IncomingMessage, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const request: Received = {
          method: req.method ?? '',
          url: req.url ?? '',
          contentType: String(req.headers['content-type'] ?? ''),
          body: Buffer.concat(chunks).toString('utf8'),
        };
        this.received.push(request);
        for (const waiter of [...this.waiters]) {
          waiter();
        }
        const { status = 200, type = 'application/json', body } = this.answer(request);
        res.statusCode = status;
        if (body === undefined) {
          res.end();
          return;
        }
        res.setHeader('content-type', type);
        res.end(Buffer.isBuffer(body) ? body : typeof body === 'string' ? body : JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  paths(): string[] {
    return this.received.map((r) => r.url.split('?')[0] ?? '');
  }

  private readonly waiters = new Set<() => void>();

  /** Resolves once a received request matches (immediately if one already did). */
  waitFor(predicate: (request: Received) => boolean, timeoutMs = 5000): Promise<Received> {
    return new Promise<Received>((resolve, reject) => {
      const check = (): boolean => {
        const found = this.received.find(predicate);
        if (found === undefined) {
          return false;
        }
        this.waiters.delete(check);
        clearTimeout(timer);
        resolve(found);
        return true;
      };
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error('Timed out waiting for the sample server to receive the request.'));
      }, timeoutMs);
      if (!check()) {
        this.waiters.add(check);
      }
    });
  }
}

let app: FastifyInstance;
let container: Container;
let session: string;
const servers: SampleServer[] = [];
const timers = new ManualSchedule();
const heartbeatTimers = new ManualSchedule();

async function post(url: string, payload: unknown = {}): Promise<{ status: number; body: any }> {
  const res = await app.inject({ method: 'POST', url: `${url}?session=${session}`, payload: payload as object });
  return { status: res.statusCode, body: res.body === '' ? null : res.json() };
}

async function secBoxOpen(): Promise<boolean> {
  const { body } = await post('/doors_state.fcgi');
  return (body.sec_boxes as { id: number; open: boolean }[]).find((box) => box.id === 65793)?.open ?? false;
}

async function sample(): Promise<SampleServer> {
  const s = await new SampleServer().start();
  servers.push(s);
  return s;
}

beforeEach(async () => {
  const db = createDb({ mode: 'ephemeral' });
  container = buildContainer(db, TEST_RESOLVED, {
    photoStorage: new InMemoryPhotoStorage(),
    assetStorage: new InMemoryAssetStorage(),
    hardwareSchedule: timers.schedule,
    heartbeatSchedule: heartbeatTimers.schedule,
    pushSleep: async () => {},
  });
  app = await buildApp(container, TEST_RESOLVED, { env: {} });
  session = await login(app);
});

afterEach(async () => {
  container.hardware.dispose();
  await app.close();
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

describe('Exemplo API Monitor - NodeJS', () => {
  const configure = async (s: SampleServer): Promise<void> => {
    const res = await post('/set_configuration.fcgi', {
      monitor: { request_timeout: '5000', hostname: '127.0.0.1', port: String(s.port), path: 'api/notifications' },
    });
    expect(res.status).toBe(200);
  };

  it('receives dao and secbox at /api/notifications/<endpoint> as JSON', async () => {
    const s = await sample();
    await configure(s);

    await post('/create_objects.fcgi', { object: 'cards', values: [{ value: '1', user_id: '1' }] });
    await post('/execute_actions.fcgi', { actions: [{ action: 'sec_box', parameters: 'id=65793, reason=1' }] });
    await container.notifier.flush();

    const paths = s.paths();
    expect(paths).toContain('/api/notifications/dao');
    expect(paths).toContain('/api/notifications/secbox');
    for (const r of s.received) {
      expect(r.method).toBe('POST');
      expect(r.contentType).toContain('application/json');
      expect(() => JSON.parse(r.body)).not.toThrow();
    }
    const dao = JSON.parse(s.received.find((r) => r.url.endsWith('/dao'))?.body ?? '{}');
    expect(dao).toMatchObject({
      object_changes: [{ object: 'cards', type: 'inserted', values: { value: '1', user_id: '1' } }],
      device_id: 478435,
    });
    const secbox = JSON.parse(s.received.find((r) => r.url.endsWith('/secbox'))?.body ?? '{}');
    expect(secbox).toMatchObject({ secbox: { id: 65793, open: true }, event: { type: 1, name: 'OPEN' } });
  });

  it('sends the device_is_alive heartbeat the sample answers', async () => {
    const s = await sample();
    await configure(s);
    // Re-arm explicitly: once it resolves the timer is armed, no polling needed.
    await container.heartbeat.reconfigure();
    expect(heartbeatTimers.pending().length).toBeGreaterThan(0);
    await heartbeatTimers.fireAll();
    // The heartbeat is sent asynchronously: wait for it to reach the sample server.
    await s.waitFor((r) => r.url.endsWith('/api/notifications/device_is_alive'));
    expect(s.paths()).toContain('/api/notifications/device_is_alive');
    const alive = JSON.parse(s.received.find((r) => r.url.endsWith('/device_is_alive'))?.body ?? '{}');
    expect(alive).toEqual({ access_logs: expect.any(Number), device_id: 478435, time: expect.any(Number) });
  });
});

describe('Servidor Online - NodeJS', () => {
  const goOnline = async (s: SampleServer, local: 0 | 1): Promise<void> => {
    // The SecBox row makes doors_state report the iDFace relay.
    await post('/create_objects.fcgi', {
      object: 'sec_boxs',
      values: [{ id: 65793, name: 'SecBox', enabled: 1, relay_timeout: 3000 }],
    });
    const created = await post('/create_objects.fcgi', {
      object: 'devices',
      values: [{ name: 'sample', ip: `http://127.0.0.1:${String(s.port)}/api`, public_key: '' }],
    });
    const res = await post('/set_configuration.fcgi', {
      general: { online: '1', local_identification: String(local) },
      online_client: { server_id: String(created.body.ids[0]) },
    });
    expect(res.status).toBe(200);
  };

  it('Pro mode: new_user_identified is a urlencoded form and the access_answer opens the door', async () => {
    const s = await sample();
    s.answer = () => ({
      body: {
        result: {
          event: 7,
          user_name: 'John Doe',
          user_id: 1000,
          user_image: false,
          portal_id: 1,
          actions: [{ action: 'sec_box', parameters: 'id=65793, reason=1' }],
          message: 'Online access',
        },
      },
    });
    await goOnline(s, 1);
    const user = await post('/create_objects.fcgi', { object: 'users', values: [{ name: 'John', registration: '1' }] });
    const res = await app.inject({
      method: 'POST',
      url: '/api/online/identify',
      payload: { type: 'user', user_id: user.body.ids[0] },
    });
    expect(res.statusCode).toBe(200);
    const request = s.received.find((r) => r.url.startsWith('/api/new_user_identified.fcgi'));
    expect(request?.contentType).toBe('application/x-www-form-urlencoded');
    const form = Object.fromEntries(new URLSearchParams(request?.body));
    expect(form).toMatchObject({ device_id: '478435', identifier_id: '2003398144' });
    expect(Object.keys(form)).toEqual(expect.arrayContaining(['event', 'user_id', 'time', 'uuid', 'portal_id']));
    expect(await secBoxOpen()).toBe(true);
  });

  it('Enterprise mode: a face is sent as new_face_template and a not-identified answer opens nothing', async () => {
    const s = await sample();
    s.answer = () => ({
      body: { result: { event: 3, user_name: '', user_id: 0, user_image: false, portal_id: 0, actions: [], message: 'NOTIDENT' } },
    });
    await goOnline(s, 0);
    const user = await post('/create_objects.fcgi', { object: 'users', values: [{ name: 'Ana', registration: '2' }] });
    await container.userAdmin.setPhoto(user.body.ids[0], jpegBytes(), 'image/jpeg');
    await app.inject({
      method: 'POST',
      url: '/api/online/identify',
      payload: { type: 'face', user_id: user.body.ids[0] },
    });
    const request = s.received.find((r) => r.url.startsWith('/api/new_face_template.fcgi'));
    expect(request).toBeDefined();
    const form = Object.fromEntries(new URLSearchParams(request?.body));
    expect(typeof form.template).toBe('string'); // V7: a single `template` field
    expect(await secBoxOpen()).toBe(false);
  });

  it('fetches the photo from GET /user_get_image.fcgi when the answer says user_image', async () => {
    const s = await sample();
    s.answer = (r) =>
      r.url.startsWith('/api/user_get_image.fcgi') ?
        { type: 'application/octet-stream', body: jpegBytes() }
      : { body: { result: { event: 7, user_id: 5, user_image: true, portal_id: 1, actions: [] } } };
    await goOnline(s, 0);
    await app.inject({ method: 'POST', url: '/api/online/identify', payload: { type: 'card', card_value: 5 } });
    expect(s.received.some((r) => r.method === 'GET' && r.url.startsWith('/api/user_get_image.fcgi?user_id=5'))).toBe(true);
  });

  it('sends an enrolled face template to /api/face_template_create.fcgi (a route the sample ignores)', async () => {
    const s = await sample();
    await goOnline(s, 1);
    await container.online.faceTemplateCreated(1, 'dGVtcGxhdGU=');
    const request = s.received.find((r) => r.url.startsWith('/api/face_template_create.fcgi'));
    expect(request?.method).toBe('POST');
    expect(request?.contentType).toContain('application/json');
    expect(JSON.parse(request?.body ?? '{}')).toEqual({
      user_id: '1',
      registration: '',
      device_id: '478435',
      face_template: 'dGVtcGxhdGU=',
    });
  });
});

describe('Exemplo API Modo Push - NodeJS', () => {
  const pointAt = async (s: SampleServer): Promise<void> => {
    const res = await post('/set_configuration.fcgi', {
      push_server: {
        push_remote_address: `127.0.0.1:${String(s.port)}`,
        push_request_timeout: '2000',
        push_request_period: '60',
      },
    });
    expect(res.status).toBe(200);
  };

  it('GET /push, runs the command, POST /result with the same uuid', async () => {
    const s = await sample();
    let given = false;
    s.answer = (r) => {
      if (r.url.startsWith('/push') && !given) {
        given = true;
        return {
          body: { verb: 'POST', endpoint: 'set_configuration', body: { general: { language: 'en_US' } }, contentType: 'application/json' },
        };
      }
      return {};
    };
    await pointAt(s);
    const outcome = await container.pushClient.poll();
    expect(outcome.status).toBe('executed');

    const push = s.received.find((r) => r.url.startsWith('/push'));
    const result = s.received.find((r) => r.url.startsWith('/result'));
    expect(push?.method).toBe('GET');
    expect(push?.url).toMatch(/^\/push\?deviceId=478435&uuid=[0-9a-f-]{36}$/);
    expect(result?.method).toBe('POST');
    expect(new URL(`http://x${result?.url ?? ''}`).searchParams.get('deviceId')).toBe('478435');
    const body = JSON.parse(result?.body ?? '{}');
    expect(body.uuid).toBe(new URL(`http://x${push?.url ?? ''}`).searchParams.get('uuid'));
    expect(body.endpoint).toBe('set_configuration');
    expect(
      (await post('/get_configuration.fcgi', { general: ['language'] })).body.general.language,
    ).toBe('en_US');
  });

  it('runs a batch of transactions and reports one transactions_results entry each', async () => {
    const s = await sample();
    let given = false;
    s.answer = (r) => {
      if (r.url.startsWith('/push') && !given) {
        given = true;
        return {
          body: {
            transactions: [
              { transactionid: '1', verb: 'POST', endpoint: 'set_configuration', body: { general: { language: 'pt_BR' } }, contentType: 'application/json' },
              { transactionid: '2', verb: 'POST', endpoint: 'message_to_screen', body: { message: 'hello world!', timeout: 5000 }, contentType: 'application/json' },
            ],
          },
        };
      }
      return {};
    };
    await pointAt(s);
    await container.pushClient.poll();
    const result = s.received.find((r) => r.url.startsWith('/result'));
    const body = JSON.parse(result?.body ?? '{}');
    expect(body.transactions_results).toHaveLength(2);
    expect(body.transactions_results.map((t: { transactionid: number; success: boolean }) => [t.transactionid, t.success])).toEqual([
      [1, true],
      [2, true],
    ]);
  });
});

/**
 * KNOWN_FCGI_ROUTES must list every registered `.fcgi` route, so a wrong method answers 405
 * (Req 1.6) instead of falling through to the 404 handler.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { KNOWN_FCGI_ROUTES, registeredRoutes } from '../../composition/app.js';
import { buildTestApp, type TestApp } from '../test-helpers.js';

let t: TestApp;
beforeAll(async () => {
  t = await buildTestApp({});
});
afterAll(async () => {
  await t.close();
});

const isDeviceRoute = (url: string): boolean => url.endsWith('.fcgi') || url === '/reboot';

describe('KNOWN_FCGI_ROUTES', () => {
  it('lists every registered .fcgi route', () => {
    const registered = new Set(registeredRoutes(t.app).map((r) => r.url).filter(isDeviceRoute));
    const known = new Set(Object.keys(KNOWN_FCGI_ROUTES));
    expect([...registered].filter((url) => !known.has(url)).sort()).toEqual([]);
    expect([...known].filter((url) => !registered.has(url)).sort()).toEqual([]);
  });

  it('registers each allowed method and answers 405 (with Allow) for the others', async () => {
    const methods = registeredRoutes(t.app);
    for (const [path, allowed] of Object.entries(KNOWN_FCGI_ROUTES)) {
      for (const method of allowed) {
        expect(methods.some((r) => r.url === path && r.method === method), `${method} ${path}`).toBe(true);
      }
      for (const method of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'] as const) {
        if ((allowed as readonly string[]).includes(method)) {
          continue;
        }
        const res = await t.app.inject({ method, url: path });
        expect(res.statusCode, `${method} ${path}`).toBe(405);
        expect(res.headers.allow).toBe(allowed.join(', '));
      }
    }
  });
});

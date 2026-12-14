import { vi } from 'vitest';

export interface Reply {
  status: number;
  body: unknown;
}

/** A non-200 answer for {@link mockDevice}. */
export const reply = (status: number, body: unknown = {}): Reply => ({ status, body });

const isReply = (value: unknown): value is Reply =>
  typeof value === 'object' && value !== null && 'status' in value && 'body' in value;

/** `system_information.fcgi` of an iDFace / iDFace Max on the given firmware. */
export function systemInfo(
  options: { max?: boolean; version?: string; faces?: number; network?: Record<string, unknown> } = {},
) {
  const max = options.max ?? true;
  return {
    version: options.version ?? (max ? '7.14.0' : '6.24.0'),
    serial: '0X010000478435',
    device_id: '478435',
    device_name: 'iDFace',
    device_two_names: max ? 'iDFace Max' : 'iDFace',
    online: false,
    biometrics: { max_num_records: options.faces ?? (max ? 10000 : 3000), max_possible_num_records: 100000 },
    network: {
      ip: '192.168.0.129',
      netmask: '255.255.255.0',
      gateway: '192.168.0.1',
      web_server_port: 80,
      primary_dns: '8.8.8.8',
      secondary_dns: '8.8.4.4',
      device_hostname: 'controlid',
      dhcp_enabled: false,
      ten_mbps: false,
      ssl_enabled: false,
      ...options.network,
    },
  };
}

/**
 * Mocks `fetch`: the answer is the entry whose key is contained in the URL (the longest key
 * wins). Unknown URLs answer `200 {}`. Values may be a body, a {@link reply} or a function.
 */
export function mockDevice(routes: Record<string, unknown | ((url: string, init?: RequestInit) => unknown)>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const key = Object.keys(routes)
      .filter((path) => url.includes(path))
      .sort((a, b) => b.length - a.length)[0];
    let answer: unknown = key === undefined ? {} : routes[key];
    if (typeof answer === 'function') answer = (answer as (u: string, i?: RequestInit) => unknown)(url, init);
    const { status, body } = isReply(answer) ? answer : { status: 200, body: answer };
    return {
      ok: status < 400,
      status,
      text: async () => JSON.stringify(body),
      blob: async () => new Blob(['x']),
    } as Response;
  });
}

type Spy = ReturnType<typeof mockDevice>;

/** The calls made to URLs containing `path`. */
export function callsTo(spy: Spy, path: string) {
  return spy.mock.calls.filter(([url]) => String(url).includes(path));
}

/** The JSON body of the first call to `path`. */
export function sentTo(spy: Spy, path: string): unknown {
  const call = callsTo(spy, path)[0];
  return call ? JSON.parse(String(call[1]?.body)) : undefined;
}

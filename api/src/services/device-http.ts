/**
 * The HTTP client of the requests the device makes to a server and whose answer
 * it reads: online-mode events and Push polling. (Monitor notifications ignore
 * the answer and go through {@link PushEngine}.)
 */
import { request } from 'undici';

export interface DeviceHttpRequest {
  method: 'GET' | 'POST';
  contentType?: string;
  body?: string;
  timeoutMs: number;
}

export interface DeviceHttpResponse {
  statusCode: number;
  body: Buffer;
}

/** Injectable; rejects when the server is unreachable or too slow. */
export type DeviceHttpFn = (url: string, init: DeviceHttpRequest) => Promise<DeviceHttpResponse>;

/** An answer larger than this is treated as a failed request. */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export const defaultDeviceHttp: DeviceHttpFn = async (url, init) => {
  const response = await request(url, {
    method: init.method,
    headers: init.contentType === undefined ? {} : { 'content-type': init.contentType },
    body: init.body,
    signal: globalThis.AbortSignal.timeout(Math.max(init.timeoutMs, 1)),
  });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    const bytes = chunk as Buffer;
    size += bytes.length;
    if (size > MAX_RESPONSE_BYTES) {
      response.body.destroy();
      throw new Error('Response too large.');
    }
    chunks.push(bytes);
  }
  return { statusCode: response.statusCode, body: Buffer.concat(chunks) };
};

/** `address` as configured (with or without scheme) joined to `path`. */
export function serverUrl(address: string, path: string): string {
  const trimmed = address.trim();
  const base = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

/** The body parsed as a JSON object, or `null` when it is not one. */
export function jsonObject(body: Buffer): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ?
        (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

import { describe, it, expect } from 'vitest';
import { ExtrasService, MAX_CHUNK_BYTES, PENDING_UPLOAD_TTL_MS } from './extras-service.js';

function make(clock: { now: number }, pendingTtlMs?: number): ExtrasService {
  return new ExtrasService({
    config: { get: async () => ({}) },
    notifier: { sipCall: () => undefined },
    deviceModel: 'idface-max',
    firmwareLine: 'V7',
    sipEnabled: () => true,
    now: () => clock.now,
    pendingTtlMs,
  });
}

const chunk = (n: number): Buffer => Buffer.alloc(n, 1);

describe('ExtrasService chunked uploads', () => {
  it('rejects a total larger than ceil(maxBytes / MAX_CHUNK_BYTES)', () => {
    const svc = make({ now: 0 });
    // 5 MB audio limit -> 3 chunks at most.
    expect(() => svc.setSipAudio({ current: '1', total: '4' }, chunk(1))).toThrow(/total/);
    expect(() => svc.setSipAudio({ current: '1', total: '3' }, chunk(1))).not.toThrow();
  });

  it('aborts and forgets the upload once the accumulated bytes exceed the limit', () => {
    const svc = make({ now: 0 });
    svc.setSipAudio({ current: '1', total: '3' }, chunk(MAX_CHUNK_BYTES));
    svc.setSipAudio({ current: '2', total: '3' }, chunk(MAX_CHUNK_BYTES));
    expect(() => svc.setSipAudio({ current: '3', total: '3' }, chunk(MAX_CHUNK_BYTES))).toThrow(/smaller than 5 MB/);
    expect(svc.hasSipAudio()).toEqual({ file_exists: false });
    // The aborted upload is gone: a lone last chunk does not complete anything.
    expect(() => svc.setSipAudio({ current: '3', total: '3' }, chunk(1))).not.toThrow();
    expect(svc.hasSipAudio()).toEqual({ file_exists: false });
  });

  it('keeps a slow upload alive while chunks keep coming', () => {
    const clock = { now: 0 };
    const svc = make(clock, 1000);
    svc.setSipAudio({ current: '1', total: '3' }, chunk(2));
    clock.now = 900;
    svc.setSipAudio({ current: '2', total: '3' }, chunk(2));
    clock.now = 1800;
    svc.setSipAudio({ current: '3', total: '3' }, chunk(2));
    expect(svc.getSipAudio().length).toBe(6);
  });

  it('expires a stale pending upload, so late chunks cannot complete it', () => {
    const clock = { now: 0 };
    const svc = make(clock, 1000);
    svc.setSipAudio({ current: '1', total: '2' }, chunk(3));
    clock.now = 1000;
    // The first chunk is gone: chunk 2 alone starts a new (incomplete) upload.
    svc.setSipAudio({ current: '2', total: '2' }, chunk(3));
    expect(svc.hasSipAudio()).toEqual({ file_exists: false });
  });

  it('expires stale uploads of other slots too, with the default timeout', () => {
    const clock = { now: 0 };
    const svc = make(clock);
    svc.setSipAudio({ current: '1', total: '2' }, chunk(3));
    clock.now = PENDING_UPLOAD_TTL_MS;
    svc.setAccessAudio({ event: 'authorized', current: '1', total: '1' }, chunk(1)); // purges the stale slot
    svc.setSipAudio({ current: '2', total: '2' }, chunk(3));
    expect(svc.hasSipAudio()).toEqual({ file_exists: false });
  });
});

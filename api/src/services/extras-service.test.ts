import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssetStorage, type AssetStorage } from '../repositories/asset-storage.js';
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

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')]);
const WAV = Buffer.from('RIFF....WAVE');

describe('ExtrasService persistence', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'extras-persist-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function boot(storage: AssetStorage = createAssetStorage(dir), line: 'V6' | 'V7' = 'V7'): ExtrasService {
    return new ExtrasService({
      config: { get: async () => ({}) },
      notifier: { sipCall: () => undefined },
      deviceModel: 'idface-max',
      firmwareLine: line,
      sipEnabled: () => true,
      storage,
    });
  }

  async function files(folder: string): Promise<string[]> {
    try {
      return await readdir(join(dir, 'assets', folder));
    } catch {
      return [];
    }
  }

  it('returns every file after a restart (a new service on the same directory)', async () => {
    const first = boot();
    first.setKioskIcon('logo.png', PNG_BYTES);
    first.setStreamingLogo(PNG_BYTES);
    first.setPhoneIcon(PNG_BYTES);
    first.setSipAudio({ current: '1', total: '1' }, WAV);
    first.setAccessAudio({ event: 'authorized', current: '1', total: '2' }, Buffer.from('ab'));
    first.setAccessAudio({ event: 'authorized', current: '2', total: '2' }, Buffer.from('cd'));
    first.sendVideo({ current: '1', total: '1' }, Buffer.from('mp4'));

    const second = boot();
    expect(second.getKioskIcon('logo.png')).toEqual({ bytes: PNG_BYTES, mime: 'image/png' });
    expect(second.kioskIconList().icons).toEqual([{ filename: 'logo.png' }]);
    expect(second.getStreamingLogo()).toEqual(PNG_BYTES);
    expect(second.getPhoneIcon()).toEqual(PNG_BYTES);
    expect(second.getSipAudio()).toEqual(WAV);
    expect(second.getAccessAudio('authorized')).toEqual(Buffer.from('abcd'));
    expect(second.hasAccessAudio()).toEqual({
      not_identified: false,
      authorized: true,
      not_authorized: false,
      use_mask: false,
    });
    expect(await files('custom-video')).toEqual(['video.mp4']);
  });

  it('removes the file from disk when an icon, logo, phone icon or video is deleted', async () => {
    const svc = boot();
    svc.setKioskIcon('a.png', PNG_BYTES);
    svc.setStreamingLogo(PNG_BYTES);
    svc.setPhoneIcon(PNG_BYTES);
    svc.sendVideo({ current: '1', total: '1' }, Buffer.from('mp4'));
    svc.setSipAudio({ current: '1', total: '1' }, WAV);
    expect(await files('kiosk-icons')).toEqual(['a.png']);
    svc.deleteKioskIcon('a.png');
    svc.removeStreamingLogo();
    svc.removePhoneIcon();
    svc.removeCustomVideo();
    for (const folder of ['kiosk-icons', 'streaming-logo', 'phone-icon', 'custom-video']) {
      expect(await files(folder)).toEqual([]);
    }
    const again = boot();
    expect(again.kioskIconList().icons).toEqual([]);
    expect(() => again.getStreamingLogo()).toThrow(/No custom streaming logo/);
    expect(again.getSipAudio()).toEqual(WAV);
  });

  it('a factory reset forgets the files in memory and on disk', async () => {
    const svc = boot();
    svc.setKioskIcon('a.png', PNG_BYTES);
    svc.setStreamingLogo(PNG_BYTES);
    svc.setAccessAudio({ event: 'use_mask', current: '1', total: '1' }, WAV);
    svc.reset();
    expect(svc.kioskIconList().icons).toEqual([]);
    expect(() => svc.getStreamingLogo()).toThrow();
    expect(svc.hasAccessAudio().use_mask).toBe(false);
    expect(await readdir(dir)).toEqual([]);
    expect(boot().kioskIconList().icons).toEqual([]);
  });

  it('half-finished chunked uploads stay in memory and are dropped by a reboot or a restart', async () => {
    const svc = boot();
    svc.sendVideo({ current: '1', total: '2' }, Buffer.from('aa'));
    expect(await files('custom-video')).toEqual([]);
    svc.onReboot();
    svc.sendVideo({ current: '2', total: '2' }, Buffer.from('bb')); // the first chunk is gone
    expect(await files('custom-video')).toEqual([]);
    svc.sendVideo({ current: '1', total: '2' }, Buffer.from('aa'));
    expect(await files('custom-video')).toEqual([]);
    expect(boot().hasSipAudio()).toEqual({ file_exists: false });
  });

  it('still allows 4 kiosk icons, also across a restart', () => {
    const svc = boot();
    for (const name of ['a.png', 'b.png', 'c.png', 'd.png']) {
      svc.setKioskIcon(name, PNG_BYTES);
    }
    const again = boot();
    expect(again.kioskIconList()).toMatchObject({ max_files: 4 });
    expect(again.kioskIconList().icons).toHaveLength(4);
    expect(() => again.setKioskIcon('e.png', PNG_BYTES)).toThrow(/limit of 4/);
    again.setKioskIcon('a.png', PNG_BYTES); // replacing is still fine
    expect(again.kioskIconList().icons).toHaveLength(4);
  });

  it('keeps rejecting names that could leave the folder, writing nothing', async () => {
    const svc = boot();
    for (const name of ['../evil.png', '..\\evil.png', 'a/b.png', '/etc/x.png', 'C:\\x.png']) {
      expect(() => svc.setKioskIcon(name, PNG_BYTES)).toThrow(/filename/);
      expect(() => svc.getKioskIcon(name)).toThrow(/filename/);
      expect(() => svc.deleteKioskIcon(name)).toThrow(/filename/);
    }
    expect(await readdir(dir)).toEqual([]);
  });

  it('ephemeral mode: a fresh storage on the same directory starts empty', () => {
    boot().setStreamingLogo(PNG_BYTES);
    const restarted = boot(createAssetStorage(dir, { fresh: true }));
    expect(() => restarted.getStreamingLogo()).toThrow(/No custom streaming logo/);
  });

  it('keeps the V6 video restriction and the limits unchanged', () => {
    const v6 = boot(createAssetStorage(dir), 'V6');
    expect(() => v6.sendVideo({ current: '1', total: '1' }, Buffer.from('x'))).toThrow(/V6/);
    expect(() => boot().setKioskIcon('big.png', Buffer.concat([PNG_BYTES, Buffer.alloc(1024 * 1024)]))).toThrow(
      /at most 1 MB/,
    );
  });
});

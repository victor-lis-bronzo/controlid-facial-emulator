/**
 * Unit tests for {@link DiskAssetStorage} and {@link InMemoryAssetStorage}: save, list, delete,
 * reload from a second instance on the same directory, clear, atomic write and name validation.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readdir, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DiskAssetStorage,
  InvalidAssetNameError,
  createAssetStorage,
  type AssetStorage,
} from './asset-storage.js';
import { InMemoryAssetStorage } from './asset-storage-memory.js';

let rootDir: string;

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'asset-storage-test-'));
});

afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true });
});

const bytes = (...values: number[]): Buffer => Buffer.from(values);

function behaves(name: string, make: () => AssetStorage): void {
  describe(name, () => {
    it('saves, lists, overwrites and deletes', () => {
      const storage = make();
      expect(storage.list('kiosk-icons')).toEqual([]);
      storage.save('kiosk-icons', 'b.png', bytes(2));
      storage.save('kiosk-icons', 'a.png', bytes(1));
      expect(storage.list('kiosk-icons')).toEqual([
        { name: 'a.png', bytes: bytes(1) },
        { name: 'b.png', bytes: bytes(2) },
      ]);
      storage.save('kiosk-icons', 'a.png', bytes(9, 9));
      expect(storage.list('kiosk-icons')[0]?.bytes).toEqual(bytes(9, 9));
      storage.delete('kiosk-icons', 'a.png');
      storage.delete('kiosk-icons', 'a.png'); // idempotent
      expect(storage.list('kiosk-icons').map((f) => f.name)).toEqual(['b.png']);
    });

    it('keeps folders apart and clears everything', () => {
      const storage = make();
      storage.save('streaming-logo', 'logo.png', bytes(1));
      storage.save('sip-audio', 'message.wav', bytes(2));
      expect(storage.list('streaming-logo')).toHaveLength(1);
      storage.clear();
      expect(storage.list('streaming-logo')).toEqual([]);
      expect(storage.list('sip-audio')).toEqual([]);
    });

    it.each(['../evil.png', '..', '.', 'a/b.png', 'a\\b.png', '', 'a\0b', 'x.tmp', 'C:evil'])(
      'rejects the file name %j',
      (name) => {
        const storage = make();
        expect(() => storage.save('kiosk-icons', name, bytes(1))).toThrow(InvalidAssetNameError);
        expect(() => storage.delete('kiosk-icons', name)).toThrow(InvalidAssetNameError);
      },
    );

    it('rejects an unknown folder', () => {
      const storage = make();
      expect(() => storage.save('../photos' as never, 'a.png', bytes(1))).toThrow(InvalidAssetNameError);
      expect(() => storage.list('..' as never)).toThrow(InvalidAssetNameError);
    });
  });
}

behaves('DiskAssetStorage', () => new DiskAssetStorage(rootDir));
behaves('InMemoryAssetStorage', () => new InMemoryAssetStorage());

describe('DiskAssetStorage on disk', () => {
  it('writes under <root>/assets/<folder>/<name> and reloads from a new instance', async () => {
    new DiskAssetStorage(rootDir).save('custom-video', 'video.mp4', bytes(1, 2, 3));
    expect(await readdir(join(rootDir, 'assets', 'custom-video'))).toEqual(['video.mp4']);
    expect(new DiskAssetStorage(rootDir).list('custom-video')).toEqual([
      { name: 'video.mp4', bytes: bytes(1, 2, 3) },
    ]);
  });

  it('leaves no temporary file behind and ignores leftovers when listing', async () => {
    const storage = new DiskAssetStorage(rootDir);
    storage.save('phone-icon', 'icon.png', bytes(1));
    expect(await readdir(join(rootDir, 'assets', 'phone-icon'))).toEqual(['icon.png']);
    await writeFile(join(rootDir, 'assets', 'phone-icon', 'icon.png.123.tmp'), 'half');
    await mkdir(join(rootDir, 'assets', 'phone-icon', 'subdir'));
    expect(storage.list('phone-icon').map((f) => f.name)).toEqual(['icon.png']);
  });

  it('deleting removes the file and clear removes the assets folder only', async () => {
    const storage = new DiskAssetStorage(rootDir);
    await mkdir(join(rootDir, 'photos'));
    storage.save('access-audio', 'authorized.wav', bytes(1));
    storage.delete('access-audio', 'authorized.wav');
    expect(await readdir(join(rootDir, 'assets', 'access-audio'))).toEqual([]);
    storage.save('access-audio', 'authorized.wav', bytes(1));
    storage.clear();
    expect(existsSync(join(rootDir, 'assets'))).toBe(false);
    expect(existsSync(join(rootDir, 'photos'))).toBe(true);
  });

  it('createAssetStorage({ fresh }) discards what a previous run left', () => {
    createAssetStorage(rootDir).save('streaming-logo', 'logo.png', bytes(1));
    expect(createAssetStorage(rootDir).list('streaming-logo')).toHaveLength(1);
    expect(createAssetStorage(rootDir, { fresh: true }).list('streaming-logo')).toEqual([]);
  });
});

/**
 * AssetStorage — the component that owns the on-disk layout of the device extras files: kiosk
 * icons, streaming logo, custom video, spoken access messages, SIP audio and the SIP phone icon.
 *
 * Same idea as {@link PhotoStorage}: a thin filesystem layer, created once and injected through
 * the container. The calls are synchronous so the extras service keeps its synchronous API (the
 * files are small, at most 20 MB, and the emulator serves one client at a time).
 *
 * Layout: `<rootDir>/assets/<folder>/<name>`, one folder per feature (see {@link AssetFolder}).
 * The folders are created on the first write. A write goes to a temporary `*.tmp` file that is
 * renamed over the target, so a crash never leaves a half-written file under its real name.
 * Folders are a closed set and names are validated, so no caller input can leave the folder.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** One folder per feature. */
export const ASSET_FOLDERS = [
  'kiosk-icons',
  'streaming-logo',
  'custom-video',
  'access-audio',
  'sip-audio',
  'phone-icon',
] as const;
export type AssetFolder = (typeof ASSET_FOLDERS)[number];

/** Letters, digits, `.`, `_` and `-` only: no separator, no drive, no NUL. */
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;
const TMP_SUFFIX = '.tmp';

export class InvalidAssetNameError extends Error {
  constructor(what: string, value: string) {
    super(`Invalid asset ${what}: ${JSON.stringify(value)}.`);
    this.name = 'InvalidAssetNameError';
  }
}

/** Throws unless `folder` is a known folder and `name` a plain, safe file name. */
export function assertSafeAsset(folder: string, name: string): void {
  if (!(ASSET_FOLDERS as readonly string[]).includes(folder)) {
    throw new InvalidAssetNameError('folder', folder);
  }
  if (!SAFE_NAME.test(name) || name === '.' || name === '..' || name.endsWith(TMP_SUFFIX)) {
    throw new InvalidAssetNameError('name', name);
  }
}

/** Storage boundary of the device extras files. */
export interface AssetStorage {
  /** Persist bytes under `folder/name`, replacing any previous file. */
  save(folder: AssetFolder, name: string, bytes: Buffer): void;
  /** Every stored file of a folder (empty when the folder does not exist). */
  list(folder: AssetFolder): { name: string; bytes: Buffer }[];
  /** Delete one file if present (idempotent). */
  delete(folder: AssetFolder, name: string): void;
  /** Delete every stored file (factory reset). */
  clear(): void;
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
}

/** Disk-backed {@link AssetStorage} under `<rootDir>/assets/`. */
export class DiskAssetStorage implements AssetStorage {
  private readonly assetsDir: string;

  constructor(rootDir: string) {
    this.assetsDir = join(rootDir, 'assets');
  }

  save(folder: AssetFolder, name: string, bytes: Buffer): void {
    assertSafeAsset(folder, name);
    const dir = join(this.assetsDir, folder);
    mkdirSync(dir, { recursive: true });
    const target = join(dir, name);
    const temp = `${target}.${String(process.pid)}${TMP_SUFFIX}`;
    try {
      writeFileSync(temp, bytes);
      renameSync(temp, target);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }

  list(folder: AssetFolder): { name: string; bytes: Buffer }[] {
    assertSafeAsset(folder, 'x');
    const dir = join(this.assetsDir, folder);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        return [];
      }
      throw error;
    }
    const files: { name: string; bytes: Buffer }[] = [];
    for (const name of names.sort()) {
      if (!SAFE_NAME.test(name) || name.endsWith(TMP_SUFFIX)) {
        continue; // leftovers of an interrupted write or foreign files
      }
      try {
        files.push({ name, bytes: readFileSync(join(dir, name)) });
      } catch (error) {
        if (errorCode(error) !== 'ENOENT' && errorCode(error) !== 'EISDIR') {
          throw error;
        }
      }
    }
    return files;
  }

  delete(folder: AssetFolder, name: string): void {
    assertSafeAsset(folder, name);
    try {
      unlinkSync(join(this.assetsDir, folder, name));
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        throw error;
      }
    }
  }

  clear(): void {
    rmSync(this.assetsDir, { recursive: true, force: true });
  }
}

/**
 * Factory for the default disk-backed {@link AssetStorage}.
 *
 * @param rootDir The data directory root under which `assets/` is created.
 * @param options.fresh Start from an empty `assets/` (ephemeral mode: nothing survives a restart,
 *   even when the temporary directory is shared between runs).
 */
export function createAssetStorage(rootDir: string, options: { fresh?: boolean } = {}): AssetStorage {
  const storage = new DiskAssetStorage(rootDir);
  if (options.fresh === true) {
    storage.clear();
  }
  return storage;
}

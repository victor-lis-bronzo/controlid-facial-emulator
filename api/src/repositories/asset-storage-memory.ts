/**
 * InMemoryAssetStorage — a non-disk {@link AssetStorage} for tests and the container test seam.
 * Same semantics (and the same name validation) as {@link DiskAssetStorage}.
 */
import { assertSafeAsset, type AssetFolder, type AssetStorage } from './asset-storage.js';

export class InMemoryAssetStorage implements AssetStorage {
  private readonly folders = new Map<AssetFolder, Map<string, Buffer>>();

  save(folder: AssetFolder, name: string, bytes: Buffer): void {
    assertSafeAsset(folder, name);
    const files = this.folders.get(folder) ?? new Map<string, Buffer>();
    files.set(name, Buffer.from(bytes));
    this.folders.set(folder, files);
  }

  list(folder: AssetFolder): { name: string; bytes: Buffer }[] {
    assertSafeAsset(folder, 'x');
    return [...(this.folders.get(folder) ?? [])]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, bytes]) => ({ name, bytes: Buffer.from(bytes) }));
  }

  delete(folder: AssetFolder, name: string): void {
    assertSafeAsset(folder, name);
    this.folders.get(folder)?.delete(name);
  }

  clear(): void {
    this.folders.clear();
  }
}

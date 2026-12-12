/**
 * DeviceStateRepository — tiny key/value persistence for device-level state
 * that is not a configuration module (changed web credentials, system-time
 * offset, NTP servers, OEM code, recovery/master passwords). Lives in the same
 * database as everything else, so it follows the selected state mode.
 */
import { eq, inArray, notInArray } from 'drizzle-orm';
import type { DrizzleDb } from '../db/connection.js';
import { deviceState } from '../db/schema.js';

export class DeviceStateRepository {
  constructor(private readonly db: DrizzleDb) {}

  get(key: string): string | undefined {
    return this.db.select().from(deviceState).where(eq(deviceState.key, key)).all()[0]?.value;
  }

  set(key: string, value: string): void {
    this.db
      .insert(deviceState)
      .values({ key, value })
      .onConflictDoUpdate({ target: deviceState.key, set: { value } })
      .run();
  }

  delete(key: string): void {
    this.db.delete(deviceState).where(eq(deviceState.key, key)).run();
  }

  /** Delete every key except the ones listed in `keep`. */
  clearExcept(keep: readonly string[] = []): void {
    if (keep.length === 0) {
      this.db.delete(deviceState).run();
    } else {
      this.db.delete(deviceState).where(notInArray(deviceState.key, [...keep])).run();
    }
  }

  /** Delete exactly the listed keys. */
  deleteMany(keys: readonly string[]): void {
    if (keys.length > 0) {
      this.db.delete(deviceState).where(inArray(deviceState.key, [...keys])).run();
    }
  }
}

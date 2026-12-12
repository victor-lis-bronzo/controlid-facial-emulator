/**
 * AuditService — the device audit log behind `export_audit_logs.fcgi`.
 *
 * Records timestamped entries in the documented categories and keeps only the
 * most recent {@link MAX_AUDIT_ROWS} (the device rotates at 25000).
 */
import { desc, inArray, lt } from 'drizzle-orm';
import type { DrizzleDb } from '../db/connection.js';
import { auditLogs } from '../db/schema.js';

export const AUDIT_CATEGORIES = [
  'config',
  'api',
  'usb',
  'network',
  'time',
  'online',
  'menu',
  'boot',
  'push',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/** Maximum rows kept (with rotation), per the docs. */
export const MAX_AUDIT_ROWS = 25000;

export interface AuditEntry {
  id: number;
  time: number;
  category: AuditCategory;
  message: string;
}

export class AuditService {
  private listener?: (entry: { category: AuditCategory; message: string }) => void;

  constructor(
    private readonly db: DrizzleDb,
    private readonly now: () => number = Date.now,
  ) {}

  /** Observe every entry as it is recorded (the Monitor reports `usb` ones). */
  onRecord(listener: (entry: { category: AuditCategory; message: string }) => void): void {
    this.listener = listener;
  }

  record(category: AuditCategory, message: string): void {
    const row = this.db
      .insert(auditLogs)
      .values({ time: this.now(), category, message })
      .returning({ id: auditLogs.id })
      .get();
    // Rotate cheaply: only check once per 1000 inserts.
    if (row.id % 1000 === 0) {
      this.db.delete(auditLogs).where(lt(auditLogs.id, row.id - MAX_AUDIT_ROWS + 1)).run();
    }
    try {
      this.listener?.({ category, message });
    } catch {
      /* an observer must never break auditing */
    }
  }

  /** The most recent entries of the given categories, oldest first. */
  list(categories: readonly AuditCategory[], limit = MAX_AUDIT_ROWS): AuditEntry[] {
    if (categories.length === 0) {
      return [];
    }
    const rows = this.db
      .select()
      .from(auditLogs)
      .where(inArray(auditLogs.category, [...categories]))
      .orderBy(desc(auditLogs.id))
      .limit(limit)
      .all();
    return rows.sort((a, b) => a.id - b.id).map((r) => ({ ...r, category: r.category as AuditCategory }));
  }

  clear(): void {
    this.db.delete(auditLogs).run();
  }
}


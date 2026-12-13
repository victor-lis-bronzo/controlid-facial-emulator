/**
 * FaceTemplateRepository — the mocked face templates stored on the device, one
 * per user. Only templates of users that still exist count (a user deleted
 * through `destroy_objects` leaves an orphan row that is ignored).
 */
import { eq, inArray, sql } from 'drizzle-orm';
import type { DrizzleDb } from '../db/connection.js';
import { faceTemplates } from '../db/schema.js';

export interface StoredFaceTemplate {
  userId: number;
  template: Buffer;
}

const LIVE = sql`${faceTemplates.userId} IN (SELECT id FROM users)`;

export class FaceTemplateRepository {
  constructor(private readonly db: DrizzleDb) {}

  upsert(userId: number, template: Buffer): void {
    const value = template.toString('base64');
    this.db
      .insert(faceTemplates)
      .values({ userId, template: value })
      .onConflictDoUpdate({ target: faceTemplates.userId, set: { template: value } })
      .run();
  }

  get(userId: number): Buffer | null {
    const row = this.db.select().from(faceTemplates).where(eq(faceTemplates.userId, userId)).get();
    return row === undefined ? null : Buffer.from(row.template, 'base64');
  }

  /** Every stored template of an existing user. */
  all(): StoredFaceTemplate[] {
    return this.db
      .select()
      .from(faceTemplates)
      .where(LIVE)
      .all()
      .map((row) => ({ userId: row.userId, template: Buffer.from(row.template, 'base64') }));
  }

  /** Number of distinct users that have a template (counted by the database, nothing is loaded). */
  countDistinct(): number {
    const row = this.db
      .select({ count: sql<number>`COUNT(*)` })
      .from(faceTemplates)
      .where(LIVE)
      .get();
    return Number(row?.count ?? 0);
  }

  delete(userIds: number[]): void {
    if (userIds.length > 0) {
      this.db.delete(faceTemplates).where(inArray(faceTemplates.userId, userIds)).run();
    }
  }

  deleteAll(): void {
    this.db.delete(faceTemplates).run();
  }
}

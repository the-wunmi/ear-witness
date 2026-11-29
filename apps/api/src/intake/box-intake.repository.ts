import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { nowIso } from '../common/time';
import { DATABASE, type DatabaseHandle } from '../db/database';
import { type BoxIntakeRow, boxIntake } from '../db/schema';

type Status = BoxIntakeRow['status'];

/** The record of files seen in the Box inbox, one row per file version. */
@Injectable()
export class BoxIntakeRepository {
  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  private get db() {
    return this.database.db;
  }

  seen(fileId: string, versionId: string): boolean {
    return (
      this.db
        .select({ id: boxIntake.id })
        .from(boxIntake)
        .where(and(eq(boxIntake.fileId, fileId), eq(boxIntake.versionId, versionId)))
        .get() !== undefined
    );
  }

  /** Records a file version; returns its row id, or null when it was already recorded. */
  claim(e: {
    fileId: string;
    versionId: string;
    name: string;
    sizeBytes: number | null;
    status: Status;
    reason?: string | null;
  }): number | null {
    const now = nowIso();
    const row = this.db
      .insert(boxIntake)
      .values({
        fileId: e.fileId,
        versionId: e.versionId,
        name: e.name.slice(0, 500),
        sizeBytes: e.sizeBytes,
        status: e.status,
        reason: e.reason ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: boxIntake.id })
      .get();
    return row?.id ?? null;
  }

  update(
    id: number,
    patch: Partial<Pick<BoxIntakeRow, 'status' | 'reason' | 'caseId' | 'reportedAt'>>,
  ): void {
    this.db
      .update(boxIntake)
      .set({ ...patch, updatedAt: nowIso() })
      .where(eq(boxIntake.id, id))
      .run();
  }

  /** Forgets a row so the file is tried again on the next scan. */
  forget(id: number): void {
    this.db.delete(boxIntake).where(eq(boxIntake.id, id)).run();
  }

  /**
   * Marks the case's row as reported and returns it, or null when the case did not come from
   * Box or was already reported. Marking first means a verdict is posted at most once.
   */
  takeUnreported(caseId: string): BoxIntakeRow | null {
    return this.db.transaction((tx) => {
      const row = tx
        .select()
        .from(boxIntake)
        .where(and(eq(boxIntake.caseId, caseId), isNull(boxIntake.reportedAt)))
        .get();
      if (!row) return null;
      const now = nowIso();
      tx.update(boxIntake)
        .set({ reportedAt: now, updatedAt: now })
        .where(eq(boxIntake.id, row.id))
        .run();
      return row;
    });
  }

  all(): BoxIntakeRow[] {
    return this.db.select().from(boxIntake).all();
  }
}

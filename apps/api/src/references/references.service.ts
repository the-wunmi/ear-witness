import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { RefSourceSummary, ReferencesResponse } from '@ear-witness/contracts';
import { asc, eq, sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { errorMessage } from '../common/errors';
import { nowIso } from '../common/time';
import { SpriteTasksService } from '../core/sprite-tasks.service';
import { DATABASE, type DatabaseHandle } from '../db/database';
import { referenceSources } from '../db/schema';
import { GridRefsService } from '../engine/gridrefs.service';
import { JobsService } from '../jobs/jobs.service';

const FIRST_SYNC_DELAY_MS = 60_000;
/**
 * The schedule is kept in wall-clock time and checked on a short tick: a paused Sprite does not
 * advance Node's timers, so a long timeout would drift by however long the Sprite slept.
 */
const SCHEDULE_TICK_MS = 30_000;

/**
 * The reference station: mirrors `gridrefs list` into the database and keeps the archives
 * fresh by enqueueing a durable `refs.sync` job on a schedule.
 */
@Injectable()
export class ReferencesService
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ReferencesService.name);
  private timer: NodeJS.Timeout | null = null;
  private nextSyncAtMs: number | null = null;
  /** Boot-time read of the archive; readers wait for it so a just-woken Sprite never looks empty. */
  private initialRead: Promise<void> = Promise.resolve();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    private readonly gridrefs: GridRefsService,
    private readonly jobs: JobsService,
    private readonly sprite: SpriteTasksService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('refs.sync', { run: (_payload, ctx) => this.sync(ctx.signal) });
  }

  onApplicationBootstrap(): void {
    // A sync cut short by a restart leaves "syncing" behind; the requeued job sets it again.
    this.database.db
      .update(referenceSources)
      .set({
        status: sql`case when ${referenceSources.days} > 0 then 'ok' else 'never' end`,
        updatedAt: nowIso(),
      })
      .where(eq(referenceSources.status, 'syncing'))
      .run();
    this.initialRead = this.refresh().catch((err: unknown) =>
      this.logger.warn(`Could not read reference archive: ${errorMessage(err)}`),
    );
    if (this.config.refSyncIntervalMin > 0) this.startSchedule();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async ready(): Promise<void> {
    await this.initialRead;
  }

  response(): ReferencesResponse {
    const rows = this.database.db
      .select()
      .from(referenceSources)
      .orderBy(asc(referenceSources.source))
      .all();
    return {
      sources: rows.map((r) => ({
        source: r.source,
        area: r.area,
        title: r.title,
        nominalHz: r.nominalHz === 60 ? 60 : 50,
        days: r.days,
        coverageStartUtc: r.coverageStart,
        coverageEndUtc: r.coverageEnd,
        bytes: r.bytes,
        lastSyncAt: r.lastSyncAt,
        status: r.status,
        lastError: r.lastError,
      })),
      nextSyncAt: this.nextSyncAtMs === null ? null : new Date(this.nextSyncAtMs).toISOString(),
    };
  }

  /** Enqueues a sync unless one is already queued or running. */
  requestSync(): boolean {
    if (this.jobs.hasActive('refs.sync')) return false;
    this.jobs.enqueue('refs.sync', {}, { maxAttempts: 2 });
    return true;
  }

  sourcesWithData(): number {
    return this.response().sources.filter((s) => s.days > 0).length;
  }

  async refresh(): Promise<void> {
    const list = await this.gridrefs.list();
    for (const s of list.sources) this.upsertSummary(s, {});
  }

  /** First sync shortly after boot unless the last one is recent, then every interval. */
  private startSchedule(): void {
    const intervalMs = this.config.refSyncIntervalMin * 60_000;
    const [row] = this.database.db
      .select({ last: sql<string | null>`max(${referenceSources.lastSyncAt})` })
      .from(referenceSources)
      .all();
    const lastMs = row?.last ? Date.parse(row.last) : Number.NaN;
    const earliest = Date.now() + FIRST_SYNC_DELAY_MS;
    this.nextSyncAtMs = Number.isFinite(lastMs)
      ? Math.max(lastMs + intervalMs, earliest)
      : earliest;
    this.timer = setInterval(() => {
      if (this.nextSyncAtMs === null || Date.now() < this.nextSyncAtMs) return;
      this.requestSync();
      this.nextSyncAtMs = Date.now() + intervalMs;
    }, SCHEDULE_TICK_MS);
    this.timer.unref();
  }

  private async sync(signal: AbortSignal): Promise<void> {
    const release = await this.sprite.hold('refsync');
    const sources = this.config.refSyncSources;
    for (const source of sources) {
      this.database.db
        .update(referenceSources)
        .set({ status: 'syncing', updatedAt: nowIso() })
        .where(eq(referenceSources.source, source))
        .run();
    }
    try {
      const result = await this.gridrefs.sync(sources, signal);
      const now = nowIso();
      for (const r of result.results) {
        const error =
          r.errors.length > 0
            ? r.errors.map((e) => (e.date ? `${e.date}: ${e.message}` : e.message)).join('; ')
            : null;
        this.upsertSummary(r.summary, {
          lastSyncAt: now,
          status: error && r.daysWritten === 0 && r.summary.days === 0 ? 'error' : 'ok',
          lastError: error?.slice(0, 1000) ?? null,
        });
      }
      this.logger.log(
        `Reference sync: ${result.results.map((r) => `${r.source} +${r.daysWritten}d`).join(', ') || 'no sources'}`,
      );
      await this.refresh();
    } catch (err) {
      const message = errorMessage(err);
      for (const source of sources) {
        this.database.db
          .update(referenceSources)
          .set({ status: 'error', lastError: message.slice(0, 1000), updatedAt: nowIso() })
          .where(eq(referenceSources.source, source))
          .run();
      }
      throw err;
    } finally {
      await release();
    }
  }

  private upsertSummary(
    s: RefSourceSummary,
    sync: { lastSyncAt?: string; status?: 'ok' | 'error'; lastError?: string | null },
  ): void {
    const now = nowIso();
    const values = {
      area: s.area,
      title: s.title,
      nominalHz: s.nominalHz,
      days: s.days,
      coverageStart: s.coverageStartUtc,
      coverageEnd: s.coverageEndUtc,
      bytes: s.bytes,
      updatedAt: now,
      ...(sync.lastSyncAt ? { lastSyncAt: sync.lastSyncAt } : {}),
      ...(sync.status ? { status: sync.status } : {}),
      ...(sync.lastError !== undefined ? { lastError: sync.lastError } : {}),
    };
    this.database.db
      .insert(referenceSources)
      .values({ source: s.source, status: s.days > 0 ? 'ok' : 'never', ...values })
      .onConflictDoUpdate({ target: referenceSources.source, set: values })
      .run();
  }
}

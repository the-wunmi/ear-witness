import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, asc, eq, inArray, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DATABASE, type DatabaseHandle } from '../db/database';
import { jobs, type JobRow } from '../db/schema';
import { errorMessage } from '../common/errors';
import { newJobId } from '../common/ids';
import { isoIn, nowIso } from '../common/time';

export type JobType = JobRow['type'];

export interface JobContext {
  attempt: number;
  maxAttempts: number;
  /** Aborted when the job loses its lease (e.g. the case was deleted) or the app shuts down. */
  signal: AbortSignal;
}

export interface JobHandler {
  run(payload: unknown, ctx: JobContext): Promise<void>;
  /** Called once when the job fails for the last time. */
  onGiveUp?(payload: unknown, error: string): Promise<void>;
}

const IDLE_POLL_MS = 2000;
const BACKOFF_BASE_MS = 5000;
const SHUTDOWN_GRACE_MS = 10_000;

/** Durable SQLite job queue with leases, heartbeats, retries and bounded concurrency. */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(JobsService.name);
  private readonly handlers = new Map<JobType, JobHandler>();
  private readonly running = new Map<
    string,
    { promise: Promise<void>; abort: AbortController; type: JobType; payload: unknown }
  >();
  private stopped = true;
  private pollTimer: NodeJS.Timeout | null = null;
  private pumping = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(DATABASE) private readonly database: DatabaseHandle,
  ) {}

  register(type: JobType, handler: JobHandler): void {
    this.handlers.set(type, handler);
  }

  enqueue(type: JobType, payload: unknown, opts: { maxAttempts?: number } = {}): string {
    const now = nowIso();
    const id = newJobId();
    this.database.db
      .insert(jobs)
      .values({
        id,
        type,
        payloadJson: JSON.stringify(payload),
        status: 'queued',
        attempts: 0,
        maxAttempts: opts.maxAttempts ?? 3,
        runAfter: now,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    this.kick();
    return id;
  }

  /** True if a job of this type is queued or running. */
  hasActive(type: JobType): boolean {
    const row = this.database.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.type, type), inArray(jobs.status, ['queued', 'running'])))
      .limit(1)
      .get();
    return row !== undefined;
  }

  /** Aborts this process's running jobs of a type whose payload matches; returns how many. */
  cancelRunning(type: JobType, match: (payload: unknown) => boolean): number {
    let n = 0;
    for (const job of this.running.values()) {
      if (job.type === type && match(job.payload)) {
        job.abort.abort();
        n++;
      }
    }
    return n;
  }

  counts(): { queued: number; running: number } {
    const rows = this.database.db
      .select({ status: jobs.status, n: sql<number>`count(*)` })
      .from(jobs)
      .where(inArray(jobs.status, ['queued', 'running']))
      .groupBy(jobs.status)
      .all();
    return {
      queued: rows.find((r) => r.status === 'queued')?.n ?? 0,
      running: rows.find((r) => r.status === 'running')?.n ?? 0,
    };
  }

  onApplicationBootstrap(): void {
    this.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stop();
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.recoverOrphans();
    this.pollTimer = setInterval(() => this.kick(), IDLE_POLL_MS);
    this.pollTimer.unref();
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    const pending = [...this.running.values()];
    const grace = new Promise((r) => setTimeout(r, SHUTDOWN_GRACE_MS).unref());
    await Promise.race([Promise.allSettled(pending.map((p) => p.promise)), grace]);
    for (const p of pending) p.abort.abort();
  }

  /** Resolves when no job is queued or running; used by tests and graceful flows. */
  async drain(timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const c = this.counts();
      if (c.queued === 0 && c.running === 0 && this.running.size === 0) return;
      this.kick();
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Job queue did not drain in time');
  }

  /**
   * Single node: at boot no job can really be running, so leases left by a crashed or killed
   * process are released immediately instead of waiting for them to expire.
   */
  private recoverOrphans(): void {
    const res = this.database.db
      .update(jobs)
      .set({ status: 'queued', leaseUntil: null, runAfter: nowIso(), updatedAt: nowIso() })
      .where(eq(jobs.status, 'running'))
      .run();
    if (res.changes > 0) this.logger.log(`Resumed ${res.changes} interrupted job(s)`);
  }

  private kick(): void {
    if (this.stopped || this.pumping) return;
    this.pumping = true;
    try {
      while (this.running.size < this.config.workerConcurrency) {
        const job = this.claim();
        if (!job) break;
        const abort = new AbortController();
        let payload: unknown;
        try {
          payload = JSON.parse(job.payloadJson);
        } catch {
          this.logger.error(`Job ${job.id} has an unreadable payload; marking it failed`);
          this.finish(job.id, 'failed', 'Unreadable payload');
          continue;
        }
        const promise = this.execute(job, payload, abort).finally(() => {
          this.running.delete(job.id);
          this.kick();
        });
        this.running.set(job.id, { promise, abort, type: job.type, payload });
      }
    } catch (err) {
      this.logger.error(`Job claim failed: ${errorMessage(err)}`);
    } finally {
      this.pumping = false;
    }
  }

  private claim(): JobRow | undefined {
    const now = nowIso();
    const db = this.database.db;
    // A lease can lapse while its job is still executing here (e.g. a long blocked event loop);
    // such a job must not be started a second time alongside itself.
    const mine = [...this.running.keys()];
    return db.transaction((tx) => {
      const next = tx
        .select({ id: jobs.id })
        .from(jobs)
        .where(
          and(
            or(
              and(eq(jobs.status, 'queued'), lte(jobs.runAfter, now)),
              and(eq(jobs.status, 'running'), lt(jobs.leaseUntil, now)),
            ),
            mine.length > 0 ? notInArray(jobs.id, mine) : undefined,
          ),
        )
        .orderBy(asc(jobs.createdAt))
        .limit(1)
        .get();
      if (!next) return undefined;
      return tx
        .update(jobs)
        .set({
          status: 'running',
          leaseUntil: isoIn(this.config.jobLeaseMs),
          heartbeatAt: now,
          attempts: sql`${jobs.attempts} + 1`,
          updatedAt: now,
        })
        .where(eq(jobs.id, next.id))
        .returning()
        .get();
    });
  }

  private async execute(job: JobRow, payload: unknown, abort: AbortController): Promise<void> {
    const handler = this.handlers.get(job.type);
    const heartbeat = setInterval(
      () => {
        if (!this.renewLease(job.id)) abort.abort();
      },
      Math.max(1000, Math.floor(this.config.jobLeaseMs / 3)),
    );
    heartbeat.unref();
    try {
      if (!handler) throw new Error(`No handler registered for job type ${job.type}`);
      if (job.attempts > job.maxAttempts) throw new Error('Retry limit exceeded');
      await handler.run(payload, {
        attempt: job.attempts,
        maxAttempts: job.maxAttempts,
        signal: abort.signal,
      });
      this.finish(job.id, 'succeeded', null);
    } catch (err) {
      const message = errorMessage(err);
      if (this.stopped && abort.signal.aborted) return;
      if (job.attempts < job.maxAttempts && !abort.signal.aborted) {
        const delay = BACKOFF_BASE_MS * 2 ** (job.attempts - 1);
        this.logger.warn(
          `Job ${job.id} (${job.type}) attempt ${job.attempts} failed, retrying in ${delay} ms: ${message}`,
        );
        this.database.db
          .update(jobs)
          .set({
            status: 'queued',
            runAfter: isoIn(delay),
            leaseUntil: null,
            lastError: message,
            updatedAt: nowIso(),
          })
          .where(eq(jobs.id, job.id))
          .run();
      } else {
        this.logger.error(`Job ${job.id} (${job.type}) failed permanently: ${message}`);
        this.finish(job.id, 'failed', message);
        await handler
          ?.onGiveUp?.(payload, message)
          .catch((e: unknown) =>
            this.logger.error(`onGiveUp for ${job.id} failed: ${errorMessage(e)}`),
          );
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  private renewLease(id: string): boolean {
    const res = this.database.db
      .update(jobs)
      .set({ leaseUntil: isoIn(this.config.jobLeaseMs), heartbeatAt: nowIso() })
      .where(and(eq(jobs.id, id), eq(jobs.status, 'running')))
      .run();
    return res.changes > 0;
  }

  private finish(id: string, status: 'succeeded' | 'failed', error: string | null): void {
    this.database.db
      .update(jobs)
      .set({ status, leaseUntil: null, lastError: error, updatedAt: nowIso() })
      .where(eq(jobs.id, id))
      .run();
  }
}

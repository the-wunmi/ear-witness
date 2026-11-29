import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, runMigrations, type DatabaseHandle } from '../src/db/database';
import { jobs } from '../src/db/schema';
import { JobsService } from '../src/jobs/jobs.service';
import { testConfig } from './helpers';

const services: JobsService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.stop()));
});

function setup(overrides: Record<string, string> = {}) {
  const config = testConfig({ WORKER_CONCURRENCY: '2', ...overrides });
  const db: DatabaseHandle = openDatabase(':memory:');
  runMigrations(db);
  const svc = new JobsService(config, db);
  services.push(svc);
  return { svc, db };
}

const row = (db: DatabaseHandle, id: string) =>
  db.db.select().from(jobs).where(eq(jobs.id, id)).get()!;

describe('JobsService', () => {
  it('runs queued jobs and marks them succeeded', async () => {
    const { svc, db } = setup();
    const seen: unknown[] = [];
    svc.register('case.process', { run: async (p) => void seen.push(p) });
    const id = svc.enqueue('case.process', { slug: 'a' });
    svc.start();
    await svc.drain(5000);
    expect(seen).toEqual([{ slug: 'a' }]);
    expect(row(db, id)).toMatchObject({ status: 'succeeded', attempts: 1, leaseUntil: null });
  });

  it('respects the concurrency bound', async () => {
    const { svc } = setup({ WORKER_CONCURRENCY: '2' });
    let active = 0;
    let peak = 0;
    svc.register('case.process', {
      run: async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 30));
        active--;
      },
    });
    for (let i = 0; i < 6; i++) svc.enqueue('case.process', { slug: String(i) });
    svc.start();
    await svc.drain(5000);
    expect(peak).toBe(2);
  });

  it('requeues failures with backoff, then gives up after max attempts', async () => {
    const { svc, db } = setup();
    let gaveUp: string | null = null;
    svc.register('case.process', {
      run: async () => {
        throw new Error('boom');
      },
      onGiveUp: async (_p, err) => {
        gaveUp = err;
      },
    });
    const id = svc.enqueue('case.process', { slug: 'x' }, { maxAttempts: 2 });
    svc.start();
    await new Promise((r) => setTimeout(r, 200));
    const afterFirst = row(db, id);
    expect(afterFirst).toMatchObject({ status: 'queued', attempts: 1, lastError: 'boom' });
    expect(Date.parse(afterFirst.runAfter)).toBeGreaterThan(Date.now());

    db.db
      .update(jobs)
      .set({ runAfter: new Date(0).toISOString() })
      .where(eq(jobs.id, id))
      .run();
    await svc.drain(5000);
    expect(row(db, id)).toMatchObject({ status: 'failed', attempts: 2 });
    expect(gaveUp).toBe('boom');
  });

  it('resumes jobs left running by a crashed process', async () => {
    const { svc, db } = setup();
    const id = svc.enqueue('case.process', { slug: 'r' });
    db.db
      .update(jobs)
      .set({
        status: 'running',
        attempts: 1,
        leaseUntil: new Date(Date.now() + 3600_000).toISOString(),
      })
      .where(eq(jobs.id, id))
      .run();
    const seen: number[] = [];
    svc.register('case.process', { run: async (_p, ctx) => void seen.push(ctx.attempt) });
    svc.start();
    await svc.drain(5000);
    expect(seen).toEqual([2]);
    expect(row(db, id).status).toBe('succeeded');
  });

  it('does not start a second copy of a job whose lease lapsed while it still runs here', async () => {
    const { svc, db } = setup({ JOB_LEASE_SEC: '3' });
    let starts = 0;
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    svc.register('case.process', {
      run: async () => {
        starts++;
        await gate;
      },
    });
    const id = svc.enqueue('case.process', { slug: 'l' });
    svc.start();
    await new Promise((r) => setTimeout(r, 50));
    db.db
      .update(jobs)
      .set({ leaseUntil: new Date(0).toISOString() })
      .where(eq(jobs.id, id))
      .run();
    svc.enqueue('case.process', { slug: 'other' });
    await new Promise((r) => setTimeout(r, 100));
    finish();
    await svc.drain(5000);
    expect(starts).toBe(2);
    expect(row(db, id)).toMatchObject({ status: 'succeeded', attempts: 1 });
  });

  it('cancels a running job by payload and aborts its signal', async () => {
    const { svc, db } = setup();
    let aborted = false;
    svc.register('case.process', {
      run: (_p, ctx) =>
        new Promise<void>((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('aborted'));
          });
        }),
    });
    const id = svc.enqueue('case.process', { slug: 'c' });
    svc.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(svc.cancelRunning('case.process', (p) => (p as { slug: string }).slug === 'x')).toBe(0);
    expect(svc.cancelRunning('case.process', (p) => (p as { slug: string }).slug === 'c')).toBe(1);
    await svc.drain(5000);
    expect(aborted).toBe(true);
    expect(row(db, id).status).toBe('failed');
  });

  it('fails a job whose payload cannot be read instead of looping on it', async () => {
    const { svc, db } = setup();
    svc.register('case.process', { run: async () => {} });
    const id = svc.enqueue('case.process', {});
    db.db.update(jobs).set({ payloadJson: '{not json' }).where(eq(jobs.id, id)).run();
    svc.start();
    await svc.drain(5000);
    expect(row(db, id)).toMatchObject({ status: 'failed', lastError: 'Unreadable payload' });
  });

  it('reports queue counts and active jobs by type', () => {
    const { svc } = setup();
    svc.enqueue('refs.sync', {});
    expect(svc.counts()).toEqual({ queued: 1, running: 0 });
    expect(svc.hasActive('refs.sync')).toBe(true);
    expect(svc.hasActive('case.process')).toBe(false);
  });
});

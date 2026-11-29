import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, runMigrations } from '../src/db/database';
import { referenceSources } from '../src/db/schema';
import type { GridRefsService } from '../src/engine/gridrefs.service';
import type { JobsService } from '../src/jobs/jobs.service';
import type { SpriteTasksService } from '../src/core/sprite-tasks.service';
import { ReferencesService } from '../src/references/references.service';
import { testConfig } from './helpers';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-11-01T12:00:00Z');

function setup(lastSyncAt: string | null) {
  const db = openDatabase(':memory:');
  runMigrations(db);
  if (lastSyncAt) {
    db.db
      .insert(referenceSources)
      .values({
        source: 'gb_neso',
        area: 'GB',
        title: 'GB',
        nominalHz: 50,
        days: 1,
        status: 'ok',
        lastSyncAt,
        updatedAt: lastSyncAt,
      })
      .run();
  }
  const enqueue = vi.fn();
  const jobs = { hasActive: () => false, enqueue } as unknown as JobsService;
  const gridrefs = { list: async () => ({ sources: [] }) } as unknown as GridRefsService;
  const svc = new ReferencesService(
    testConfig({ REF_SYNC_INTERVAL_MIN: '360' }),
    db,
    gridrefs,
    jobs,
    {} as SpriteTasksService,
  );
  return { svc, enqueue };
}

describe('reference sync schedule', () => {
  afterEach(() => vi.useRealTimers());

  it('first sync shortly after boot when the station has never synced', () => {
    vi.useFakeTimers({ now: T0 });
    const { svc, enqueue } = setup(null);
    svc.onApplicationBootstrap();
    expect(svc.response().nextSyncAt).toBe(new Date(T0 + 60_000).toISOString());
    vi.advanceTimersByTime(90_000);
    expect(enqueue).toHaveBeenCalledTimes(1);
    svc.onApplicationShutdown();
  });

  it('keeps wall-clock time across a pause, so a Sprite that slept past the interval syncs on wake', () => {
    vi.useFakeTimers({ now: T0 });
    const { svc, enqueue } = setup(new Date(T0 - HOUR).toISOString());
    svc.onApplicationBootstrap();
    expect(svc.response().nextSyncAt).toBe(new Date(T0 + 5 * HOUR).toISOString());
    vi.advanceTimersByTime(60_000);
    expect(enqueue).not.toHaveBeenCalled();

    // Paused for two days: the wall clock moves, the process's timers do not.
    vi.setSystemTime(T0 + 48 * HOUR);
    vi.advanceTimersByTime(30_000);
    expect(enqueue).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(enqueue).toHaveBeenCalledTimes(1);
    svc.onApplicationShutdown();
  });
});

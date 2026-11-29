import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseRange } from '../src/cases/cases.controller';
import { evictExcerpts, Semaphore, snapExcerpt } from '../src/cases/cases.service';

describe('snapExcerpt', () => {
  it('widens to whole seconds', () => {
    expect(snapExcerpt(4.3, 7.2, 100)).toEqual({ from: 4, to: 8 });
  });
  it('stays inside the recording and within 30 s', () => {
    expect(snapExcerpt(95.5, 100, 98.7)).toEqual({ from: 95, to: 98 });
    expect(snapExcerpt(29.5, 59.5, 100)).toEqual({ from: 29, to: 59 });
  });
  it('maps many near-identical requests to one key', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const s = snapExcerpt(10 + i / 1000, 20 + i / 1000, 100);
      keys.add(`${s.from}-${s.to}`);
    }
    expect(keys.size).toBeLessThanOrEqual(2);
  });
});

describe('evictExcerpts', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('removes least recently used files until under the cap, keeping the new one', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ew-excerpts-'));
    const names = ['0-10.wav', '10-20.wav', '20-30.wav', '30-40.wav'];
    for (const [i, n] of names.entries()) {
      const f = path.join(dir, n);
      await writeFile(f, Buffer.alloc(100));
      const t = new Date(1_700_000_000_000 + i * 1000);
      await utimes(f, t, t);
    }
    // The oldest file is the one just written, as if its clock were behind: it must survive.
    await evictExcerpts(dir, 250, path.join(dir, '0-10.wav'));
    expect((await readdir(dir)).sort()).toEqual(['0-10.wav', '30-40.wav']);
  });
});

describe('Semaphore', () => {
  it('runs at most the limit and refuses beyond the queue', async () => {
    const s = new Semaphore(1, 1);
    const r1 = await s.acquire();
    const second = s.acquire();
    await expect(s.acquire()).rejects.toMatchObject({ statusCode: 503 });
    r1();
    const r2 = await second;
    r2();
    r2();
    const r3 = await s.acquire();
    r3();
  });
});

describe('parseRange', () => {
  it('reads the three single-range forms', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=0-5000', 1000)).toEqual({ start: 0, end: 999 });
  });
  it('serves whole on absent or unsupported headers, refuses unsatisfiable ones', () => {
    expect(parseRange(undefined, 1000)).toBeNull();
    expect(parseRange('bytes=0-1,5-9', 1000)).toBeNull();
    expect(parseRange('bytes=1000-', 1000)).toBe('invalid');
    expect(parseRange('bytes=50-10', 1000)).toBe('invalid');
    expect(parseRange('bytes=-0', 1000)).toBe('invalid');
  });
});

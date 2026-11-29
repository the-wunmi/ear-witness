import type { AnalyzeResult } from '@ear-witness/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CasesRepository, RelationInput } from '../src/cases/cases.repository';
import { PineconeService } from '../src/connectors/pinecone.service';
import type { CaseRow } from '../src/db/schema';
import { GatewayClient } from '../src/gateway/gateway.client';
import {
  candidatesFrom,
  HUM,
  humSeries,
  isShared,
  queryWindows,
  storedWindows,
  strength,
  type HumHit,
} from '../src/relate/hum-vectors';
import { RelateService } from '../src/relate/relate.service';
import { analysisFixture } from './fixtures';
import { testConfig } from './helpers';
import { fakePinecone, traceFromGrid } from './pinecone-fake';

afterEach(() => vi.unstubAllGlobals());

const H13_20 = 13 * 3600 + 20 * 60;

/** A station's cases in memory: what RelateService reads and writes through the repository. */
function station() {
  const analyses = new Map<string, AnalyzeResult>();
  const relations = new Map<string, RelationInput[]>();
  const repo = {
    find: (slug: string) => (analyses.has(slug) ? ({ id: slug } as CaseRow) : undefined),
    findAnalysis: (slug: string) => analyses.get(slug) ?? null,
    saveRelations: (slug: string, list: RelationInput[]) => relations.set(slug, list),
  } as unknown as CasesRepository;
  return { analyses, relations, repo };
}

function service(env: Record<string, string>, repo: CasesRepository) {
  const cfg = testConfig({ PINECONE_ENABLED: 'true', ...env });
  const pinecone = new PineconeService(cfg, new GatewayClient(cfg));
  pinecone.pollMs = 0;
  return { relate: new RelateService(repo, pinecone), pinecone };
}

const DIRECT = { GATEWAY_MODE: 'direct', PINECONE_TOKEN: 'pc-key' };
const SPRITE = { GATEWAY_MODE: 'sprite', PINECONE_CONNECTION_ID: 'pc_conn' };

/** Runs each case through the relate step in order, as the pipeline would. */
async function runAll(
  relate: RelateService,
  st: ReturnType<typeof station>,
  cases: Array<[string, AnalyzeResult]>,
) {
  const outcomes = [];
  for (const [slug, a] of cases) {
    st.analyses.set(slug, a);
    outcomes.push(await relate.run({ id: slug } as CaseRow, a));
  }
  return outcomes;
}

describe('hum windows', () => {
  it('stores unit-length 120-value windows every 3 s and queries a spread of them', () => {
    const s = humSeries(traceFromGrid([{ startSec: H13_20, durationSec: 600 }]))!;
    const stored = storedWindows(s);
    expect(stored.length).toBeGreaterThan(100);
    for (const w of stored) {
      expect(w.values).toHaveLength(HUM.windowSec);
      expect(Math.hypot(...w.values)).toBeCloseTo(1, 4);
      expect(w.values.reduce((a, b) => a + b, 0)).toBeCloseTo(0, 4);
    }
    expect(stored.every((w) => (w.startSec - s.t0) % HUM.storeHopSec === 0)).toBe(true);
    const q = queryWindows(s);
    expect(q.length).toBeGreaterThan(5);
    expect(q.length).toBeLessThanOrEqual(HUM.maxQueries);
    for (let i = 1; i < q.length; i++)
      expect(q[i]!.startSec - q[i - 1]!.startSec).toBeGreaterThanOrEqual(HUM.querySpacingSec);
  });

  it('skips windows across a suspected splice, mostly unreliable windows and steady hum', () => {
    const spliced = humSeries(
      traceFromGrid([
        { startSec: H13_20, durationSec: 420 },
        { startSec: H13_20 + 540, durationSec: 300 },
      ]),
    )!;
    const across = storedWindows(spliced).filter(
      (w) => w.startSec < 420 && w.startSec + HUM.windowSec - 1 > 420,
    );
    expect(across).toEqual([]);

    const base = traceFromGrid([{ startSec: H13_20, durationSec: 600 }]);
    const holes = {
      ...base,
      enf: { ...base.enf, freqHz: base.enf.freqHz.map((f, i) => (i % 5 === 0 ? null : f)) },
    };
    expect(storedWindows(humSeries(holes)!)).toEqual([]);

    const steady = {
      ...base,
      enf: { ...base.enf, freqHz: base.enf.freqHz.map((_, i) => 50 + 0.0005 * Math.sin(i)) },
    };
    expect(storedWindows(humSeries(steady)!)).toEqual([]);
    expect(humSeries(analysisFixture({ enf: { ...base.enf, detected: false } }))).toBeNull();
  });
});

describe('offset agreement', () => {
  const hit = (query: number, offsetSec: number, score = 0.9, caseSlug = 'A'): HumHit => ({
    query,
    caseSlug,
    offsetSec,
    score,
  });

  it('keeps an earlier case only when several query windows agree on its offset', () => {
    expect(candidatesFrom([hit(0, 190), hit(1, 191), hit(2, 189), hit(3, 900)])).toEqual([
      { caseSlug: 'A', offsetSec: 190, agree: 3 },
    ]);
    expect(candidatesFrom([hit(0, 190), hit(1, 260), hit(2, 1200)])).toEqual([]);
    expect(candidatesFrom([hit(0, 190), hit(0, 191), hit(0, 192)])).toEqual([]);
    expect(candidatesFrom([hit(0, 190, 0.65), hit(1, 190, 0.69)])).toEqual([]);
  });

  it('separates two offsets in one earlier case (a re-cut) and orders cases deterministically', () => {
    const c = candidatesFrom([
      hit(0, 120, 0.9, 'B'),
      hit(1, 121, 0.9, 'B'),
      hit(4, 240, 0.9, 'B'),
      hit(5, 241, 0.9, 'B'),
      hit(6, 239, 0.9, 'B'),
      hit(2, 30, 0.9, 'A'),
      hit(3, 30, 0.9, 'A'),
    ]);
    expect(c).toEqual([
      { caseSlug: 'A', offsetSec: 30, agree: 2 },
      { caseSlug: 'B', offsetSec: 240, agree: 3 },
      { caseSlug: 'B', offsetSec: 120.5, agree: 2 },
    ]);
  });
});

describe('reporting thresholds', () => {
  const s = (sec: number, similarity: number) => ({
    offsetSec: 0,
    startSec: 0,
    endSec: sec,
    similarity,
    windows: 1,
  });

  it('asks a shorter shared stretch for a closer match', () => {
    expect(strength(s(240, 0.85))).toBeCloseTo(2.51, 2);
    expect(isShared(s(180, 0.93))).toBe(true);
    expect(isShared(s(180, 0.9))).toBe(false);
    expect(isShared(s(240, 0.85))).toBe(false);
    expect(isShared(s(390, 0.835))).toBe(true);
    expect(isShared(s(170, 0.99))).toBe(false);
    expect(isShared(s(3600, 0.79))).toBe(false);
  });
});

describe('relate step on the real GB grid day', () => {
  it('finds an overlapping second recording of the same moment, with its offset', async () => {
    const st = station();
    fakePinecone();
    const { relate } = service(DIRECT, st.repo);
    const [first, second] = await runAll(relate, st, [
      ['caseA', traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 1 })],
      [
        'caseB',
        traceFromGrid([{ startSec: H13_20 + 190, durationSec: 420 }], { seed: 2, sigmaHz: 0.005 }),
      ],
    ]);
    expect(first!.status).toBe('succeeded');
    expect(st.relations.get('caseA')).toEqual([]);
    expect(second!.detail).toMatch(/1 earlier case shares hum with this one/);
    const [r, ...rest] = st.relations.get('caseB')!;
    expect(rest).toEqual([]);
    expect(r!.slug).toBe('caseA');
    expect(Math.abs(r!.offsetSec - 190)).toBeLessThanOrEqual(1);
    expect(r!.similarity).toBeGreaterThan(0.9);
    expect(r!.windows).toBeGreaterThanOrEqual(5);
    expect(r!.endSec - r!.startSec).toBeGreaterThanOrEqual(300);
  });

  it('places each piece of a re-cut recording in the continuous one', async () => {
    const st = station();
    fakePinecone();
    const { relate } = service(DIRECT, st.repo);
    await runAll(relate, st, [
      [
        'continuous',
        traceFromGrid([{ startSec: H13_20 - 120, durationSec: 1080 }], { seed: 5, sigmaHz: 0.004 }),
      ],
      [
        'recut',
        traceFromGrid(
          [
            { startSec: H13_20, durationSec: 420 },
            { startSec: H13_20 + 540, durationSec: 300 },
          ],
          { seed: 6 },
        ),
      ],
    ]);
    const found = st.relations.get('recut')!;
    expect(found.map((r) => r.slug)).toEqual(['continuous', 'continuous']);
    expect(found.map((r) => Math.round(r.offsetSec))).toEqual([120, 240]);
    expect(found[0]!.endSec).toBeLessThanOrEqual(420);
    expect(found[1]!.startSec).toBeGreaterThanOrEqual(420);
  });

  it('reports nothing between different sections of the day', async () => {
    const st = station();
    fakePinecone();
    const { relate } = service(DIRECT, st.repo);
    const starts = [2, 5, 9, 12, 15, 18, 21].map((h) => h * 3600 + 600);
    await runAll(
      relate,
      st,
      starts.map((s, i) => [
        `case${i}`,
        traceFromGrid([{ startSec: s, durationSec: 900 }], { seed: 10 + i }),
      ]),
    );
    await runAll(relate, st, [
      ['probe', traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 3 })],
    ]);
    for (const [slug, list] of st.relations) expect([slug, list]).toEqual([slug, []]);
  });

  it('never relates a 60 Hz recording to a 50 Hz one, even with the same wiggle', async () => {
    const st = station();
    const pc = fakePinecone();
    const { relate } = service(DIRECT, st.repo);
    await runAll(relate, st, [
      ['grid50', traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 1 })],
      [
        'grid60',
        traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 2, nominalHz: 60 }),
      ],
    ]);
    expect(st.relations.get('grid60')).toEqual([]);
    const queries = pc.calls.filter((c) => c.path.endsWith('/query'));
    expect(
      queries.filter(
        (c) => (c.body as { filter: { gridHz: { $eq: number } } }).filter.gridHz.$eq === 60,
      ).length,
    ).toBeGreaterThan(0);
  });

  it('never relates a case to itself when it is run again', async () => {
    const st = station();
    const pc = fakePinecone();
    const { relate } = service(DIRECT, st.repo);
    const a = traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 1 });
    await runAll(relate, st, [['again', a]]);
    expect(pc.vectors.get('ear-witness-hum')!.size).toBeGreaterThan(100);
    await runAll(relate, st, [['again', a]]);
    expect(st.relations.get('again')).toEqual([]);
    const last = pc.calls.filter((c) => c.path.endsWith('/query')).at(-1)!;
    expect(last.body).toMatchObject({ filter: { caseSlug: { $ne: 'again' } } });
  });
});

describe('Pinecone through the gateway', () => {
  it('creates the index once when missing, waits for it, then upserts and queries by index path', async () => {
    const st = station();
    const pc = fakePinecone();
    const { relate } = service(SPRITE, st.repo);
    await runAll(relate, st, [
      ['caseA', traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 1 })],
      ['caseB', traceFromGrid([{ startSec: H13_20 + 190, durationSec: 420 }], { seed: 2 })],
    ]);
    const creates = pc.calls.filter((c) => c.method === 'POST' && c.path === '/indexes');
    expect(creates).toHaveLength(1);
    expect(creates[0]!.url).toBe('https://api.sprites.dev/v1/gateway/pinecone/pc_conn/indexes');
    expect(creates[0]!.body).toEqual({
      name: 'ear-witness-hum',
      dimension: 120,
      metric: 'cosine',
      spec: { serverless: { cloud: 'aws', region: 'us-east-1' } },
      deletion_protection: 'disabled',
      tags: { app: 'ear-witness' },
    });
    expect(pc.calls.filter((c) => c.method === 'GET').length).toBe(2);

    const upserts = pc.calls.filter((c) => c.path.endsWith('/vectors/upsert'));
    expect(upserts[0]!.url).toBe(
      'https://api.sprites.dev/v1/gateway/pinecone/pc_conn/indexes/ear-witness-hum/vectors/upsert',
    );
    const v = (upserts[0]!.body as { vectors: Array<Record<string, unknown>> }).vectors[0]!;
    expect(Object.keys(v).sort()).toEqual(['id', 'metadata', 'values']);
    expect(v.id).toMatch(/^caseA:\d+$/);
    expect(v.values).toHaveLength(120);
    expect(v.metadata).toEqual({
      caseSlug: 'caseA',
      startSec: expect.any(Number),
      gridHz: 50,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect((upserts[0]!.body as { vectors: unknown[] }).vectors.length).toBeLessThanOrEqual(200);

    const q = pc.calls.find((c) => c.path.endsWith('/query'))!;
    expect(q.url).toBe(
      'https://api.sprites.dev/v1/gateway/pinecone/pc_conn/indexes/ear-witness-hum/query',
    );
    expect(q.body).toEqual({
      vector: expect.any(Array),
      topK: 100,
      filter: { gridHz: { $eq: 50 }, caseSlug: { $ne: 'caseA' } },
      includeMetadata: true,
      includeValues: false,
    });
    for (const c of pc.calls) {
      expect(Object.keys(c.headers).map((h) => h.toLowerCase())).not.toContain('authorization');
      expect(Object.keys(c.headers).map((h) => h.toLowerCase())).not.toContain('api-key');
    }
    expect(st.relations.get('caseB')!.map((r) => r.slug)).toEqual(['caseA']);
  });

  it('direct mode: Api-Key header and the index host for vector requests', async () => {
    const st = station();
    const pc = fakePinecone({ indexes: [{ name: 'ear-witness-hum' }] });
    const { relate } = service(DIRECT, st.repo);
    await runAll(relate, st, [
      ['caseA', traceFromGrid([{ startSec: H13_20, durationSec: 600 }], { seed: 1 })],
    ]);
    expect(pc.calls.filter((c) => c.method === 'POST' && c.path === '/indexes')).toEqual([]);
    expect(pc.calls[0]!.url).toBe('https://api.pinecone.io/indexes');
    const upsert = pc.calls.find((c) => c.path === '/vectors/upsert')!;
    expect(upsert.url).toBe('https://ear-witness-hum-abc.svc.pinecone.io/vectors/upsert');
    expect(upsert.headers).toMatchObject({
      'Api-Key': 'pc-key',
      'X-Pinecone-API-Version': '2025-04',
    });
  });

  it('refuses an existing index of the wrong shape instead of touching it', async () => {
    const st = station();
    const pc = fakePinecone({ indexes: [{ name: 'ear-witness-hum', dimension: 1536 }] });
    const { relate } = service(DIRECT, st.repo);
    const a = traceFromGrid([{ startSec: H13_20, durationSec: 600 }]);
    st.analyses.set('caseA', a);
    await expect(relate.run({ id: 'caseA' } as CaseRow, a)).rejects.toMatchObject({
      code: 'pinecone_index_mismatch',
    });
    expect(pc.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('skips with a plain reason when off, without hum, or when too short', async () => {
    const st = station();
    const pc = fakePinecone();
    const off = service({ ...DIRECT, PINECONE_ENABLED: 'false' }, st.repo).relate;
    const a = traceFromGrid([{ startSec: H13_20, durationSec: 600 }]);
    expect(await off.run({ id: 'x' } as CaseRow, a)).toEqual({
      status: 'skipped',
      detail: 'Not compared with earlier recordings: the Pinecone connector is off',
    });
    const noToken = service({ GATEWAY_MODE: 'direct' }, st.repo).relate;
    expect((await noToken.run({ id: 'x' } as CaseRow, a)).status).toBe('skipped');
    const on = service(DIRECT, st.repo).relate;
    const noHum = analysisFixture({ enf: { ...a.enf, detected: false } });
    expect((await on.run({ id: 'x' } as CaseRow, noHum)).detail).toBe(
      'Not compared with earlier recordings: no hum trace to compare',
    );
    const short = traceFromGrid([{ startSec: H13_20, durationSec: 150 }]);
    expect((await on.run({ id: 'x' } as CaseRow, short)).detail).toBe(
      'Not compared with earlier recordings: under 3 minutes of hum',
    );
    expect(pc.calls).toEqual([]);
  });
});

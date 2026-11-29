import path from 'node:path';
import type { AnalyzeResult } from '@ear-witness/contracts';
import { vi } from 'vitest';
import { REPO_ROOT } from '../src/config/config';
import { analysisFixture } from './fixtures';
import { readRefDay } from './helpers';

interface FakeIndex {
  name: string;
  dimension: number;
  metric: string;
  host: string;
  /** List calls left before the index reports ready. */
  readyAfter: number;
}

interface Stored {
  values: number[];
  metadata: Record<string, string | number>;
}

export interface PineconeCall {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

/**
 * An in-memory Pinecone behind either the Sprites gateway or the direct API, installed as the
 * global fetch. Queries are exact cosine top-k with $eq / $ne metadata filters.
 */
export function fakePinecone(
  opts: {
    indexes?: Array<Partial<FakeIndex> & { name: string }>;
    /** Return a Response to override the fake for a request (e.g. to fail it). */
    override?: (call: PineconeCall) => Response | null;
  } = {},
) {
  const indexes = new Map<string, FakeIndex>();
  for (const i of opts.indexes ?? [])
    indexes.set(i.name, {
      dimension: 120,
      metric: 'cosine',
      host: `${i.name}-abc.svc.pinecone.io`,
      readyAfter: 0,
      ...i,
    });
  const vectors = new Map<string, Map<string, Stored>>();
  const calls: PineconeCall[] = [];

  const byHost = (host: string) => [...indexes.values()].find((i) => i.host === host);
  const describe = (i: FakeIndex) => ({
    name: i.name,
    dimension: i.dimension,
    metric: i.metric,
    host: i.host,
    status: { ready: i.readyAfter <= 0, state: i.readyAfter <= 0 ? 'Ready' : 'Initializing' },
  });

  const handler = async (input: string | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    let p = url.pathname;
    const gw = p.match(/^\/v1\/gateway\/pinecone\/[^/]+(\/.*)$/);
    if (gw) p = gw[1]!;
    const call: PineconeCall = {
      method: init.method ?? 'GET',
      url: url.toString(),
      path: p,
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const over = opts.override?.(call);
    if (over) return over;

    if (p === '/indexes' && call.method === 'GET') {
      for (const i of indexes.values()) i.readyAfter--;
      return Response.json({ indexes: [...indexes.values()].map(describe) });
    }
    if (p === '/indexes' && call.method === 'POST') {
      const b = call.body as { name: string; dimension: number; metric: string };
      if (indexes.has(b.name)) return new Response('exists', { status: 409 });
      const i: FakeIndex = {
        name: b.name,
        dimension: b.dimension,
        metric: b.metric,
        host: `${b.name}-abc.svc.pinecone.io`,
        readyAfter: 1,
      };
      indexes.set(b.name, i);
      return Response.json(describe(i), { status: 201 });
    }
    const named = p.match(/^\/indexes\/([^/]+)(\/vectors\/upsert|\/query)$/);
    const index = named ? indexes.get(decodeURIComponent(named[1]!)) : byHost(url.host);
    const op = named ? named[2] : p;
    if (!index) return new Response('no such index', { status: 404 });
    const store = vectors.get(index.name) ?? new Map<string, Stored>();
    vectors.set(index.name, store);
    if (op === '/vectors/upsert') {
      const b = call.body as { vectors: Array<{ id: string } & Stored> };
      for (const v of b.vectors) store.set(v.id, { values: v.values, metadata: v.metadata });
      return Response.json({ upsertedCount: b.vectors.length });
    }
    if (op === '/query') {
      const b = call.body as {
        vector: number[];
        topK: number;
        filter: Record<string, { $eq?: unknown; $ne?: unknown }>;
      };
      const pass = (m: Stored['metadata']) =>
        Object.entries(b.filter ?? {}).every(
          ([k, f]) =>
            (f.$eq === undefined || m[k] === f.$eq) && (f.$ne === undefined || m[k] !== f.$ne),
        );
      const norm = (v: number[]) => Math.sqrt(v.reduce((a, x) => a + x * x, 0));
      const qn = norm(b.vector);
      const matches = [...store]
        .filter(([, s]) => pass(s.metadata))
        .map(([id, s]) => ({
          id,
          score: s.values.reduce((a, x, k) => a + x * b.vector[k]!, 0) / (norm(s.values) * qn),
          metadata: s.metadata,
        }))
        .sort((x, y) => y.score - x.score)
        .slice(0, b.topK);
      return Response.json({ matches, namespace: '' });
    }
    return new Response('not found', { status: 404 });
  };

  vi.stubGlobal('fetch', vi.fn(handler));
  return { indexes, vectors, calls };
}

const REF_DAY = path.join(
  REPO_ROOT,
  'packages',
  'grid-refs',
  'fixtures',
  'sample',
  'gb_neso',
  '2026',
  '2026-10-15.f32',
);
let refCache: Float32Array | null = null;

/** The committed real GB grid day, one value per second from 00:00:00 UTC. */
export function gbDay(): Float32Array {
  refCache ??= readRefDay(REF_DAY);
  return refCache;
}

function gaussian(seed: number): () => number {
  let s = seed >>> 0;
  const u = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s + 1) / 2 ** 32;
  };
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}

/**
 * An analysis whose hum trace follows the GB day over the given pieces (reference second,
 * length), as the engine would report it: one reading per second from t = 4 s, with reading
 * noise of sigmaHz that, like the engine's 8 s frames, is correlated over about 8 s.
 */
export function traceFromGrid(
  pieces: Array<{ startSec: number; durationSec: number }>,
  o: { sigmaHz?: number; seed?: number; nominalHz?: 50 | 60 } = {},
): AnalyzeResult {
  const ref = gbDay();
  const sigma = o.sigmaHz ?? 0.003;
  const rand = gaussian(o.seed ?? 1);
  const total = pieces.reduce((n, p) => n + p.durationSec, 0);
  const at = (t: number): number => {
    let acc = 0;
    for (const p of pieces) {
      if (t < acc + p.durationSec) {
        const x = p.startSec + (t - acc) - 0.5;
        const k = Math.floor(x);
        return ref[k]! + (ref[k + 1]! - ref[k]!) * (x - k);
      }
      acc += p.durationSec;
    }
    return ref[pieces[pieces.length - 1]!.startSec + pieces[pieces.length - 1]!.durationSec]!;
  };
  const n = Math.floor(total) - 7;
  const white = Array.from({ length: n + 8 }, rand);
  const smooth = Array.from(
    { length: n },
    (_, i) => white.slice(i, i + 8).reduce((a, b) => a + b) / Math.sqrt(8),
  );
  const timesSec = Array.from({ length: n }, (_, i) => 4 + i);
  const shift = (o.nominalHz ?? 50) - 50;
  const freqHz = timesSec.map((t, i) => at(t) + shift + sigma * smooth[i]!);
  const base = analysisFixture();
  let acc = 0;
  const cuts = pieces.slice(0, -1).map((p) => (acc += p.durationSec));
  return {
    ...base,
    input: { ...base.input, durationSec: total, samples: total * 1000 },
    grid: { ...base.grid, nominalHz: o.nominalHz ?? 50 },
    enf: {
      ...base.enf,
      nominalHz: o.nominalHz ?? 50,
      timesSec,
      freqHz,
      snrDb: timesSec.map(() => 20),
    },
    quality: { ...base.quality, durationSec: total, frameErrorHz: sigma },
    edits: {
      status: cuts.length ? 'suspected_edits' : 'no_edits_found',
      discontinuities: cuts.map((timeSec) => ({
        timeSec,
        kind: 'phase_jump' as const,
        magnitudeHz: null,
        phaseJumpRad: 2,
        gapSec: null,
        zScore: 9,
        confidence: 0.95,
      })),
      segments: [],
    },
  };
}

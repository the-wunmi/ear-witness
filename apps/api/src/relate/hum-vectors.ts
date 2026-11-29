import type { AnalyzeResult } from '@ear-witness/contracts';

/**
 * "Heard before?": the hum curve of a recording, cut into two-minute windows, is the vector.
 * Pinecone finds earlier windows shaped like this recording's; the station then lines up the two
 * hum traces at the suggested offset and measures the shared stretch itself.
 *
 * Values chosen on real-engine traces of audio synthesised from the committed GB grid day
 * (SPEC.md section 11, "Heard before"): 60 s windows were not distinctive enough, and a shared
 * stretch is reported only when its strength clears a bar no unrelated stretch reached there.
 */
export const HUM = {
  /** Seconds per window, and the vector dimension (one value per second). */
  windowSec: 120,
  /** Stored windows start every this many seconds, so a query is never more than 1.5 s off. */
  storeHopSec: 3,
  /** Query windows start at least this far apart, at most maxQueries of them, spread evenly. */
  querySpacingSec: 30,
  maxQueries: 24,
  topK: 100,
  /** A Pinecone match counts as a hit at or above this cosine. */
  hitMin: 0.7,
  /** Hits of one earlier case agree when their offsets lie within this many seconds. */
  offsetTolSec: 3,
  /** Query windows that must agree on one offset before the station checks the pair itself. */
  minAgree: 2,
  maxCandidatesPerCase: 3,
  /** A window is used only if more than this fraction of its readings is reliable. */
  maxUnreliable: 0.1,
  /** A window must wander by at least this many times the reading error to say anything. */
  wiggleFactor: 1.5,
  defaultFrameErrorHz: 0.003,
  /** Verification: smooth over this many seconds and remove the moving mean over this many. */
  smoothSec: 9,
  highpassSec: 61,
  /** Verification: a window agrees at or above this correlation; windows start every 30 s. */
  verifyWindowMin: 0.7,
  verifySpacingSec: 30,
  /**
   * The shared stretch is reported only when at least this long, this similar, and this strong:
   * strength = atanh(similarity) * sqrt(minutes), so a shorter stretch needs a closer match.
   */
  minSharedSec: 180,
  minSimilarity: 0.8,
  minStrength: 2.75,
} as const;

/** A hum trace on a one-second grid; unreliable seconds are interpolated and flagged. */
export interface HumSeries {
  /** Recording time (s) of values[0]. */
  t0: number;
  values: Float64Array;
  valid: Uint8Array;
  /** Suspected splices (s); windows straddling one are not used. */
  cuts: number[];
  frameErrorHz: number;
}

export interface HumWindow {
  /** Recording time (s) where the window starts. */
  startSec: number;
  /** Unit-length vector of the window's mean-removed hum. */
  values: number[];
}

/** The pieces of an analysis this check needs; null when there is no usable trace. */
export function humSeries(a: AnalyzeResult): HumSeries | null {
  const { timesSec, freqHz } = a.enf;
  if (!a.enf.detected || timesSec.length < 2) return null;
  const t0 = timesSec[0]!;
  const n = Math.floor(timesSec[timesSec.length - 1]! - t0 + 1e-9) + 1;
  const raw = new Float64Array(n).fill(Number.NaN);
  const half = a.enf.hopSec / 2 + 1e-9;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i;
    while (j + 1 < timesSec.length && Math.abs(timesSec[j + 1]! - t) <= Math.abs(timesSec[j]! - t))
      j++;
    const f = freqHz[j];
    if (Math.abs(timesSec[j]! - t) <= half && f !== null && f !== undefined) raw[i] = f;
  }
  const valid = new Uint8Array(n);
  let known = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(raw[i])) continue;
    valid[i] = 1;
    known++;
  }
  if (known < 2) return null;
  return {
    t0,
    values: fillGaps(raw, valid),
    valid,
    cuts: a.edits.discontinuities.map((d) => d.timeSec),
    frameErrorHz: a.quality.frameErrorHz ?? HUM.defaultFrameErrorHz,
  };
}

function fillGaps(raw: Float64Array, valid: Uint8Array): Float64Array {
  const out = Float64Array.from(raw);
  let prev = -1;
  for (let i = 0; i <= out.length; i++) {
    if (i < out.length && !valid[i]) continue;
    for (let k = prev + 1; k < i; k++) {
      out[k] =
        prev < 0
          ? raw[i]!
          : i >= out.length
            ? raw[prev]!
            : raw[prev]! + ((raw[i]! - raw[prev]!) * (k - prev)) / (i - prev);
    }
    prev = i;
  }
  return out;
}

function usable(s: HumSeries, i: number, len: number): boolean {
  if (i < 0 || i + len > s.values.length) return false;
  let bad = 0;
  for (let k = i; k < i + len; k++) bad += 1 - s.valid[k]!;
  if (bad / len > HUM.maxUnreliable) return false;
  const from = s.t0 + i;
  return !s.cuts.some((c) => c > from && c < from + len - 1);
}

/** The window starting at index i as a unit vector, or null when it says too little. */
export function windowAt(s: HumSeries, i: number): number[] | null {
  const len = HUM.windowSec;
  if (!usable(s, i, len)) return null;
  let mean = 0;
  for (let k = i; k < i + len; k++) mean += s.values[k]!;
  mean /= len;
  let ss = 0;
  for (let k = i; k < i + len; k++) ss += (s.values[k]! - mean) ** 2;
  if (Math.sqrt(ss / len) < HUM.wiggleFactor * s.frameErrorHz) return null;
  const norm = Math.sqrt(ss);
  const out = new Array<number>(len);
  for (let k = 0; k < len; k++) out[k] = Math.round(((s.values[i + k]! - mean) / norm) * 1e6) / 1e6;
  return out;
}

/** Every usable window, one every storeHopSec, for the index. */
export function storedWindows(s: HumSeries): HumWindow[] {
  const out: HumWindow[] = [];
  for (let i = 0; i + HUM.windowSec <= s.values.length; i += HUM.storeHopSec) {
    const v = windowAt(s, i);
    if (v) out.push({ startSec: s.t0 + i, values: v });
  }
  return out;
}

/** Usable windows at least querySpacingSec apart, thinned evenly to maxQueries. */
export function queryWindows(s: HumSeries): HumWindow[] {
  const all: HumWindow[] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (let i = 0; i + HUM.windowSec <= s.values.length; i++) {
    if (s.t0 + i - last < HUM.querySpacingSec) continue;
    const v = windowAt(s, i);
    if (v) {
      all.push({ startSec: s.t0 + i, values: v });
      last = s.t0 + i;
    }
  }
  if (all.length <= HUM.maxQueries) return all;
  const picked = new Set<number>();
  for (let k = 0; k < HUM.maxQueries; k++)
    picked.add(Math.round((k * (all.length - 1)) / (HUM.maxQueries - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => all[i]!);
}

export interface HumHit {
  /** Index of the query window that found it. */
  query: number;
  caseSlug: string;
  /** Offset implied by the hit: other recording time minus this recording time. */
  offsetSec: number;
  score: number;
}

export interface HumCandidate {
  caseSlug: string;
  offsetSec: number;
  /** Query windows whose hits agree on this offset. */
  agree: number;
}

/** Groups hits by earlier case and offset; keeps offsets that several query windows agree on. */
export function candidatesFrom(hits: HumHit[]): HumCandidate[] {
  const byCase = new Map<string, HumHit[]>();
  for (const h of hits) {
    if (h.score < HUM.hitMin) continue;
    const list = byCase.get(h.caseSlug) ?? [];
    list.push(h);
    byCase.set(h.caseSlug, list);
  }
  const out: HumCandidate[] = [];
  for (const [caseSlug, list] of [...byCase].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const groups = list.map((h) => {
      const best = new Map<number, HumHit>();
      for (const o of list) {
        if (Math.abs(o.offsetSec - h.offsetSec) > HUM.offsetTolSec) continue;
        const cur = best.get(o.query);
        if (!cur || o.score > cur.score) best.set(o.query, o);
      }
      return { agree: best.size, offsetSec: median([...best.values()].map((x) => x.offsetSec)) };
    });
    groups.sort((a, b) => b.agree - a.agree || a.offsetSec - b.offsetSec);
    const kept: HumCandidate[] = [];
    for (const g of groups) {
      if (g.agree < HUM.minAgree || kept.length >= HUM.maxCandidatesPerCase) break;
      if (kept.some((k) => Math.abs(k.offsetSec - g.offsetSec) <= 2 * HUM.offsetTolSec)) continue;
      kept.push({ caseSlug, offsetSec: g.offsetSec, agree: g.agree });
    }
    out.push(...kept);
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Hann-smoothed, then minus a moving mean: the second-to-minute wiggle both phones share. */
export function bandPass(values: Float64Array): Float64Array {
  const smoothed = convolveEdge(values, hann(HUM.smoothSec));
  const box = new Float64Array(HUM.highpassSec).fill(1 / HUM.highpassSec);
  const slow = convolveEdge(smoothed, box);
  return smoothed.map((v, i) => v - slow[i]!);
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = Math.sin((Math.PI * (i + 1)) / (n + 1)) ** 2;
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((v) => v / sum);
}

function convolveEdge(x: Float64Array, k: Float64Array): Float64Array {
  const half = k.length >> 1;
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let acc = 0;
    for (let j = 0; j < k.length; j++) {
      const idx = Math.min(x.length - 1, Math.max(0, i + j - half));
      acc += k[j]! * x[idx]!;
    }
    out[i] = acc;
  }
  return out;
}

function correlation(
  a: Float64Array,
  ai: number,
  b: Float64Array,
  bi: number,
  len: number,
  mask?: (k: number) => boolean,
): number | null {
  let n = 0;
  let ma = 0;
  let mb = 0;
  for (let k = 0; k < len; k++) {
    if (mask && !mask(k)) continue;
    ma += a[ai + k]!;
    mb += b[bi + k]!;
    n++;
  }
  if (n < 2) return null;
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let k = 0; k < len; k++) {
    if (mask && !mask(k)) continue;
    const x = a[ai + k]! - ma;
    const y = b[bi + k]! - mb;
    sab += x * y;
    saa += x * x;
    sbb += y * y;
  }
  return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
}

export interface SharedStretch {
  offsetSec: number;
  /** In this recording, seconds from its start. */
  startSec: number;
  endSec: number;
  similarity: number;
  windows: number;
}

/** Fisher-transformed similarity scaled by the square root of the stretch's length in minutes. */
export function strength(s: SharedStretch): number {
  const r = Math.min(Math.max(s.similarity, -0.999999), 0.999999);
  return Math.atanh(r) * Math.sqrt((s.endSec - s.startSec) / 60);
}

/** True when the stretch is long, similar and strong enough to report. */
export function isShared(s: SharedStretch): boolean {
  return (
    s.endSec - s.startSec >= HUM.minSharedSec &&
    s.similarity >= HUM.minSimilarity &&
    strength(s) >= HUM.minStrength
  );
}

/**
 * Lines the two traces up near offsetSec (within offsetTolSec), finds the longest run of agreeing
 * two-minute windows, and measures the correlation over that run. Returns the best stretch found,
 * reportable or not, or null when the recordings do not overlap.
 */
export function verifyOffset(
  self: HumSeries,
  other: HumSeries,
  offsetSec: number,
  bands?: { self: Float64Array; other: Float64Array },
): SharedStretch | null {
  const bs = bands?.self ?? bandPass(self.values);
  const bo = bands?.other ?? bandPass(other.values);
  const W = HUM.windowSec;
  let best: SharedStretch | null = null;
  const rank = (s: SharedStretch) => [isShared(s) ? 1 : 0, (s.endSec - s.startSec) * s.similarity];
  for (let d = -HUM.offsetTolSec; d <= HUM.offsetTolSec; d++) {
    const off = Math.round(offsetSec) + d;
    const shift = Math.round(self.t0 + off - other.t0);
    const runs: number[][] = [];
    let run: number[] = [];
    for (let i = 0; i + W <= bs.length; i += HUM.verifySpacingSec) {
      if (!usable(self, i, W) || !usable(other, i + shift, W)) continue;
      const r = correlation(bs, i, bo, i + shift, W);
      if (r !== null && r >= HUM.verifyWindowMin) run.push(i);
      else if (run.length) {
        runs.push(run);
        run = [];
      }
    }
    if (run.length) runs.push(run);
    for (const r of runs) {
      const i0 = r[0]!;
      const len = r[r.length - 1]! + W - i0;
      const sim = correlation(
        bs,
        i0,
        bo,
        i0 + shift,
        len,
        (k) => self.valid[i0 + k] === 1 && other.valid[i0 + shift + k] === 1,
      );
      if (sim === null) continue;
      const cand: SharedStretch = {
        offsetSec: off,
        startSec: self.t0 + i0,
        endSec: self.t0 + i0 + len,
        similarity: Math.round(sim * 1000) / 1000,
        windows: r.length,
      };
      if (!best) best = cand;
      else {
        const [a1, a2] = rank(cand);
        const [b1, b2] = rank(best);
        if (a1! > b1! || (a1 === b1 && a2! > b2!)) best = cand;
      }
    }
  }
  return best;
}

/** Keeps the strongest stretches, dropping repeats of one offset or of one part of this recording. */
export function distinctStretches(list: SharedStretch[]): SharedStretch[] {
  const sorted = [...list].sort(
    (a, b) => (b.endSec - b.startSec) * b.similarity - (a.endSec - a.startSec) * a.similarity,
  );
  const kept: SharedStretch[] = [];
  for (const s of sorted) {
    const clash = kept.some((k) => {
      if (Math.abs(k.offsetSec - s.offsetSec) <= 10) return true;
      const overlap = Math.min(k.endSec, s.endSec) - Math.max(k.startSec, s.startSec);
      return overlap > 0.5 * Math.min(k.endSec - k.startSec, s.endSec - s.startSec);
    });
    if (!clash) kept.push(s);
  }
  return kept.sort((a, b) => a.startSec - b.startSec);
}

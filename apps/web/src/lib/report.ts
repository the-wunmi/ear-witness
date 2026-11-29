import {
  type AnalyzeResult,
  briefOf,
  type CaseDetail,
  checkClaim,
  claimEntered,
  type ClaimPart,
  clipAlignSec,
  type MatchCandidate,
  type SearchedReference,
  segmentAlignSec,
  utcAtOffset,
} from '@ear-witness/contracts';
import { fmtDate, fmtUtc, plural } from './format';
import { type Measure, thresholdsOf, timeMeasure } from './strength';

/** A stretch of the recording placed on a grid record. */
export interface Placement {
  cand: MatchCandidate;
  /** Recording time (s) the stretch starts and ends at. */
  startSec: number;
  endSec: number;
  /** UTC of startSec under this placement. */
  startUtc: string;
  measure: Measure;
}

export interface Piece extends Placement {
  index: number;
  /** Seconds between this piece's place and continuous playback from the previous piece. */
  shiftSec: number | null;
}

/** Where one matched piece meets the next, judged against continuous playback. */
export interface Joint {
  /** Recording time (s) of the join. */
  atSec: number;
  /** 1-based piece numbers either side. */
  from: number;
  to: number;
  shiftSec: number;
  /**
   * missing: the later piece lands later on the grid record. repeated: it lands earlier, on grid
   * time an earlier piece already covers. reordered: earlier, on grid time no piece covers.
   */
  kind: 'continuous' | 'missing' | 'repeated' | 'reordered';
}

export interface Timing {
  /** UTC of the recording's first instant. */
  recordingStartUtc: string;
  first: Placement;
  /** Matched pieces between cuts; empty when the whole recording was placed in one go. */
  pieces: Piece[];
  joints: Joint[];
  /** Total of all gaps where material is missing; null when no join was measured. */
  missingSec: number | null;
  missingJoints: number;
  /** Total length by which pieces jump back on the grid record. */
  backSec: number;
  repeatedJoints: number;
  reorderedJoints: number;
  /** The piece that cleared its bar by the least; a gap rests on the weaker of its two pieces. */
  weakest: Placement | null;
  resolutionSec: number;
}

/** Joins between consecutive matched pieces; a join under one second is continuous. */
export function jointsOf(pieces: Piece[]): Joint[] {
  const span = (p: Piece) => {
    const start = Date.parse(p.startUtc);
    return [start, start + (p.endSec - p.startSec) * 1000] as const;
  };
  return pieces.slice(1).flatMap((p, i) => {
    if (p.shiftSec === null) return [];
    const [s0, s1] = span(p);
    const overlaps = pieces.slice(0, i + 1).some((q) => {
      const [q0, q1] = span(q);
      return s0 < q1 - 1000 && q0 < s1 - 1000;
    });
    const kind: Joint['kind'] =
      Math.abs(p.shiftSec) < 1
        ? 'continuous'
        : p.shiftSec > 0
          ? 'missing'
          : overlaps
            ? 'repeated'
            : 'reordered';
    return [{ atSec: p.startSec, from: i + 1, to: i + 2, shiftSec: p.shiftSec, kind }];
  });
}

export function resolutionSec(a: AnalyzeResult): number {
  return a.match.searched[0]?.periodSec ?? 1;
}

export function wholePlacement(a: AnalyzeResult): Placement | null {
  const cand = a.match.candidates[0];
  if (!cand) return null;
  return {
    cand,
    startSec: 0,
    endSec: a.input.durationSec,
    startUtc: utcAtOffset(cand.startUtc, clipAlignSec(a), 0),
    measure: timeMeasure(cand, thresholdsOf(a)),
  };
}

export function matchedPieces(a: AnalyzeResult): Piece[] {
  const t = thresholdsOf(a);
  return a.match.segments.flatMap((g, i) =>
    g.status === 'matched' && g.candidate
      ? [
          {
            index: i,
            cand: g.candidate,
            startSec: g.startSec,
            endSec: g.endSec,
            startUtc: utcAtOffset(g.candidate.startUtc, segmentAlignSec(a, g), g.startSec),
            measure: timeMeasure(g.candidate, t),
            shiftSec: g.shiftSec,
          },
        ]
      : [],
  );
}

/**
 * When the recording sits on the grid record. A spliced recording is timed piece by piece,
 * because one alignment across a cut is not valid; otherwise the whole-recording match is used.
 */
export function timingOf(a: AnalyzeResult): Timing | null {
  const pieces = matchedPieces(a);
  const res = resolutionSec(a);
  const first = pieces[0];
  if (first) {
    const joints = jointsOf(pieces);
    const missing = joints.filter((j) => j.kind === 'missing');
    const back = joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered');
    return {
      recordingStartUtc: new Date(Date.parse(first.startUtc) - first.startSec * 1000).toISOString(),
      first,
      pieces,
      joints,
      missingSec: joints.length ? missing.reduce((n, j) => n + Math.round(j.shiftSec), 0) : null,
      missingJoints: missing.length,
      backSec: back.reduce((n, j) => n - j.shiftSec, 0),
      repeatedJoints: joints.filter((j) => j.kind === 'repeated').length,
      reorderedJoints: joints.filter((j) => j.kind === 'reordered').length,
      weakest: joints.length
        ? pieces.reduce((w, p) => (p.measure.ratio < w.measure.ratio ? p : w))
        : null,
      resolutionSec: res,
    };
  }
  const whole = wholePlacement(a);
  if (a.match.status !== 'matched' || !whole) return null;
  return {
    recordingStartUtc: whole.startUtc,
    first: whole,
    pieces: [],
    joints: [],
    missingSec: null,
    missingJoints: 0,
    backSec: 0,
    repeatedJoints: 0,
    reorderedJoints: 0,
    weakest: null,
    resolutionSec: res,
  };
}

/** "15 Oct 2026" or "1 Oct 2026 to 15 Oct 2026": the days of record searched. */
export function searchedSpan(s: SearchedReference): string {
  const day = (ms: number) => fmtDate(`${new Date(ms).toISOString().slice(0, 10)}T00:00:00Z`);
  const from = day(Date.parse(s.startUtc));
  const to = day(Date.parse(s.endUtc) - 1);
  return from === to ? from : `${from} to ${to}`;
}

function daysIn(s: SearchedReference): number {
  return Math.max(1, Math.round((Date.parse(s.endUtc) - Date.parse(s.startUtc)) / 86_400_000));
}

/** After a date: "the only day searched", "among 92 days searched" or the claimed window. */
export function searchedBrief(d: CaseDetail, a: AnalyzeResult): string {
  const s = a.match.searched;
  if (d.claim?.time) return 'inside the claimed window, the only time searched';
  if (s.length === 1 && daysIn(s[0]!) === 1) return 'the only day searched';
  return `among ${plural(
    s.reduce((n, x) => n + daysIn(x), 0),
    'day',
  )} searched`;
}

/**
 * Which records and days were searched, and why only those: the claimed window, or every day of
 * record Ear Witness held when the case ran. It may hold more now; the caller says so.
 */
export function searchedFull(d: CaseDetail, a: AnalyzeResult): string | null {
  const s = a.match.searched;
  if (!s.length) return null;
  const what = s.map((x) => `${searchedSpan(x)} of the ${x.area} record`).join(' and ');
  if (d.claim?.time) return `Only the claimed window was searched: ${what}.`;
  const days = s.reduce((n, x) => n + daysIn(x), 0);
  return `When this case ran (${fmtUtc(d.createdAt)}), Ear Witness held only ${what}, so only ${days === 1 ? 'that day was' : 'those days were'} searched.`;
}

export function offsetsTried(a: AnalyzeResult): number {
  return a.match.searched.reduce((n, s) => n + s.offsets, 0);
}

export function traced(a: AnalyzeResult | null | undefined): a is AnalyzeResult {
  return !!a && a.enf.detected;
}

/** Steps after analysis have run, so the findings below are final. */
export function stepDone(d: CaseDetail, step: CaseDetail['steps'][number]['step']): boolean {
  const s = d.steps.find((x) => x.step === step);
  return !!s && (s.status === 'succeeded' || s.status === 'skipped' || s.status === 'failed');
}

/** The runner-up start time more than five minutes away, for the gap in z. */
export function runnerUp(a: AnalyzeResult): MatchCandidate | null {
  return a.match.candidates[1] ?? null;
}

/**
 * Totals over the joins of a piece-by-piece timing, from the per-join shifts alone. Each shift is
 * rounded to the second before summing, so a total always equals the sum of the gaps shown.
 */
export function shiftTotals(shiftsSec: number[]): {
  missingSec: number;
  missingJoints: number;
  backSec: number;
  backJoints: number;
} {
  const whole = shiftsSec.map((s) => Math.round(s));
  const missing = whole.filter((s) => s >= 1);
  const back = whole.filter((s) => s <= -1);
  return {
    missingSec: missing.reduce((n, s) => n + s, 0),
    missingJoints: missing.length,
    backSec: back.reduce((n, s) => n - s, 0),
    backJoints: back.length,
  };
}

/**
 * The claim parts that can already be judged, and those still waiting on a later step. The place
 * and the cut are final once the hum is traced; the time only once matching has run.
 */
export function claimsSoFar(d: CaseDetail): {
  parts: ClaimPart[];
  pending: Array<ClaimPart['part']>;
} {
  const c = d.claim;
  if (!claimEntered(c)) return { parts: [], pending: [] };
  const entered: Array<ClaimPart['part']> = [
    ...(c.place ? (['place'] as const) : []),
    ...(c.unedited ? (['unedited'] as const) : []),
    ...(c.time ? (['time'] as const) : []),
  ];
  if (d.status === 'completed')
    return {
      parts: checkClaim(c, d.gridHz, d.enfDetected, d.brief, d.gridRequested !== 'auto'),
      pending: [],
    };
  const a = d.analysis;
  if (!a || !stepDone(d, 'analyze')) return { parts: [], pending: entered };
  const matched = stepDone(d, 'match');
  const parts = checkClaim(
    c,
    a.grid.nominalHz,
    a.enf.detected,
    briefOf(a),
    a.grid.requested !== 'auto',
  ).filter((p) => matched || p.part !== 'time');
  return { parts, pending: entered.filter((p) => !parts.some((q) => q.part === p)) };
}

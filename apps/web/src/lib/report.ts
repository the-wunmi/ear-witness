import {
  type AnalyzeResult,
  type CaseDetail,
  clipAlignSec,
  type MatchCandidate,
  type SearchedReference,
  segmentAlignSec,
  utcAtOffset,
} from '@ear-witness/contracts';
import { fmtDate } from './format';
import { type Graded, gradeTime, type Strength, STRENGTH_ORDER, thresholdsOf } from './strength';

/** A stretch of the recording placed on a grid record. */
export interface Placement {
  cand: MatchCandidate;
  /** Recording time (s) the stretch starts and ends at. */
  startSec: number;
  endSec: number;
  /** UTC of startSec under this placement. */
  startUtc: string;
  graded: Graded;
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
  missingStrength: Strength | null;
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
    graded: gradeTime(cand, thresholdsOf(a)),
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
            graded: gradeTime(g.candidate, t),
            shiftSec: g.shiftSec,
          },
        ]
      : [],
  );
}

export function weaker(a: Strength, b: Strength): Strength {
  return STRENGTH_ORDER[Math.min(STRENGTH_ORDER.indexOf(a), STRENGTH_ORDER.indexOf(b))]!;
}

export function stronger(a: Strength, b: Strength): Strength {
  return STRENGTH_ORDER[Math.max(STRENGTH_ORDER.indexOf(a), STRENGTH_ORDER.indexOf(b))]!;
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
      missingSec: joints.length ? missing.reduce((n, j) => n + j.shiftSec, 0) : null,
      missingJoints: missing.length,
      backSec: back.reduce((n, j) => n - j.shiftSec, 0),
      repeatedJoints: joints.filter((j) => j.kind === 'repeated').length,
      reorderedJoints: joints.filter((j) => j.kind === 'reordered').length,
      missingStrength: joints.length ? pieces.map((p) => p.graded.strength).reduce(weaker) : null,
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
    missingStrength: null,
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

/** The runner-up placement more than five minutes away, for the gap in z. */
export function runnerUp(a: AnalyzeResult): MatchCandidate | null {
  return a.match.candidates[1] ?? null;
}

/** Totals over the joins of a piece-by-piece timing, from the per-join shifts alone. */
export function shiftTotals(shiftsSec: number[]): {
  missingSec: number;
  missingJoints: number;
  backSec: number;
  backJoints: number;
} {
  const missing = shiftsSec.filter((s) => s >= 1);
  const back = shiftsSec.filter((s) => s <= -1);
  return {
    missingSec: missing.reduce((n, s) => n + s, 0),
    missingJoints: missing.length,
    backSec: back.reduce((n, s) => n - s, 0),
    backJoints: back.length,
  };
}

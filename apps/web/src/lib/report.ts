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
import { type Graded, gradeTime, type Strength, thresholdsOf } from './strength';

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

export interface Timing {
  /** UTC of the recording's first instant. */
  recordingStartUtc: string;
  first: Placement;
  /** Matched pieces between cuts; empty when the whole recording was placed in one go. */
  pieces: Piece[];
  missingSec: number | null;
  missingStrength: Strength | null;
  resolutionSec: number;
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

const ORDER: Strength[] = ['not established', 'moderate', 'strong', 'decisive'];

export function weaker(a: Strength, b: Strength): Strength {
  return ORDER[Math.min(ORDER.indexOf(a), ORDER.indexOf(b))]!;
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
    const shifts = pieces.slice(1).filter((p) => p.shiftSec !== null);
    const missing = shifts.reduce((n, p) => n + Math.max(0, p.shiftSec ?? 0), 0);
    return {
      recordingStartUtc: new Date(Date.parse(first.startUtc) - first.startSec * 1000).toISOString(),
      first,
      pieces,
      missingSec: shifts.length ? missing : null,
      missingStrength: shifts.length ? pieces.map((p) => p.graded.strength).reduce(weaker) : null,
      resolutionSec: res,
    };
  }
  const whole = wholePlacement(a);
  if (a.match.status !== 'matched' || !whole) return null;
  return {
    recordingStartUtc: whole.startUtc,
    first: whole,
    pieces: [],
    missingSec: null,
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

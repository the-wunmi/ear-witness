import type { AnalyzeResult, SegmentMatch } from './engine.js';

/*
 * The engine aligns each match candidate's startUtc with an ENF frame centre, not with the start
 * of the recording or piece. These helpers convert candidates to wall-clock times of recording
 * offsets for display.
 */

/** Recording time (s) that a whole-clip candidate's startUtc is aligned with. */
export function clipAlignSec(a: AnalyzeResult): number {
  return a.match.candidates[0]?.alignSec ?? a.enf.timesSec[0] ?? 0;
}

/** Recording time (s) a piece's candidate is aligned with: its first frame wholly inside the piece. */
export function segmentAlignSec(a: AnalyzeResult, g: SegmentMatch): number {
  if (g.candidate?.alignSec !== undefined) return g.candidate.alignSec;
  const half = a.enf.frameSec / 2;
  const eps = 1e-9;
  return (
    a.enf.timesSec.find((t) => t - half >= g.startSec - eps && t + half <= g.endSec + eps) ??
    g.startSec + half
  );
}

/** UTC instant of recording offset offsetSec, for a startUtc aligned with recording time alignSec. */
export function utcAtOffset(startUtc: string, alignSec: number, offsetSec: number): string {
  return new Date(Date.parse(startUtc) + Math.round((offsetSec - alignSec) * 1000)).toISOString();
}

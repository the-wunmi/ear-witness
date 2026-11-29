import type {
  AnalyzeResult,
  Discontinuity,
  EngineThresholds,
  GridResult,
  MatchCandidate,
} from '@ear-witness/contracts';
import { fmtDb, fmtDegrees, fmtHz, fmtNum, fmtR } from './format';

/**
 * One scale for every finding, named for what it measures: how far the value clears the
 * threshold at which the engine reports the finding at all. The thresholds are the engine's own
 * and have not been validated against casework, so the words claim no error rate.
 */
export type Strength =
  'well above threshold' | 'above threshold' | 'at threshold' | 'below threshold';

export const STRENGTH_STEPS: ReadonlyArray<{ word: Strength; atLeast: number }> = [
  { word: 'well above threshold', atLeast: 4 },
  { word: 'above threshold', atLeast: 2 },
  { word: 'at threshold', atLeast: 1 },
];

export const STRENGTH_ORDER: Strength[] = [
  'below threshold',
  'at threshold',
  'above threshold',
  'well above threshold',
];

/** Used only for analyses written before the engine published its constants. */
export const ENGINE_DEFAULTS: EngineThresholds = {
  gridMinCombinedSnrDb: 10,
  gridMinMarginDb: 3,
  frameSnrDb: 11,
  phaseZ: 10,
  phaseMinRad: 0.5,
  freqZ: 6,
  freqMinStepHz: 0.008,
  editMinConfidence: 0.5,
  matchZ: 5,
  matchCorrelation: 0.8,
  matchMinOverlapSec: 120,
  segmentMinSec: 120,
};

export function thresholdsOf(a: AnalyzeResult | null | undefined): EngineThresholds {
  return a?.thresholds ?? ENGINE_DEFAULTS;
}

export function strengthOf(ratio: number): Strength {
  return STRENGTH_STEPS.find((s) => ratio >= s.atLeast)?.word ?? 'below threshold';
}

export interface Graded {
  strength: Strength;
  ratio: number;
}

export function gridMargin(g: GridResult): { winner: number; loser: number; margin: number } {
  const [a, b] = g.candidates;
  const win = g.nominalHz === 60 ? b : a;
  const lose = g.nominalHz === 60 ? a : b;
  return {
    winner: win.combinedSnrDb,
    loser: lose.combinedSnrDb,
    margin: win.combinedSnrDb - lose.combinedSnrDb,
  };
}

export function gradeGrid(g: GridResult, t: EngineThresholds): Graded {
  if (g.nominalHz === null) return { strength: 'below threshold', ratio: 0 };
  const { winner, margin } = gridMargin(g);
  if (winner < t.gridMinCombinedSnrDb) return { strength: 'below threshold', ratio: 0 };
  const ratio = margin / t.gridMinMarginDb;
  return { strength: strengthOf(ratio), ratio };
}

/** A cut is graded on whichever of its measurements clears its own threshold by the most. */
export function gradeCut(d: Discontinuity, t: EngineThresholds): Graded {
  const ratios: number[] = [];
  if (d.phaseJumpRad !== null && d.zScore !== null)
    ratios.push(Math.min(d.zScore / t.phaseZ, d.phaseJumpRad / t.phaseMinRad));
  if (d.magnitudeHz !== null && d.zScore !== null)
    ratios.push(Math.min(d.zScore / t.freqZ, Math.abs(d.magnitudeHz) / t.freqMinStepHz));
  if (d.kind === 'gap') ratios.push(d.confidence / t.editMinConfidence);
  const ratio = ratios.length ? Math.max(...ratios) : 0;
  return { strength: strengthOf(ratio), ratio };
}

export function gradeTime(c: MatchCandidate, t: EngineThresholds): Graded {
  const ratio = Math.min(c.zScore / t.matchZ, c.correlation / t.matchCorrelation);
  return { strength: strengthOf(ratio), ratio };
}

/** Rows of the published table in Method, built from the same constants used above. */
export function methodRows(t: EngineThresholds): Array<{ finding: string; rule: string }> {
  return [
    {
      finding: 'Which grid?',
      rule: `The winning harmonic family must reach ${fmtDb(t.gridMinCombinedSnrDb)} above the noise and beat the other family by ${fmtDb(t.gridMinMarginDb)}. Strength is the margin divided by ${fmtDb(t.gridMinMarginDb)}.`,
    },
    {
      finding: 'Was it cut?',
      rule: `A phase step is reported above z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)} (${fmtNum(t.phaseMinRad, 1)} rad); a frequency step above z ${fmtNum(t.freqZ, 0)} and ${fmtHz(t.freqMinStepHz)}. Either must also reach a combined confidence of ${fmtNum(t.editMinConfidence, 1)}. Strength is the smaller ratio of size and z to their thresholds.`,
    },
    {
      finding: 'When? and What is missing?',
      rule: `A placement counts as a match at z ${fmtNum(t.matchZ, 0)} and r ${fmtR(t.matchCorrelation, 2)} over at least ${fmtNum(t.matchMinOverlapSec / 60, 0)} minutes. Strength is the smaller ratio. Only the days Ear Witness holds are searched, so a time is always a candidate, whatever its strength. A gap between pieces takes the weaker piece's strength.`,
    },
    {
      finding: 'Scale',
      rule: `The measured value divided by its threshold: well above threshold at ${STRENGTH_STEPS[0]!.atLeast}× or more, above threshold from ${STRENGTH_STEPS[1]!.atLeast}×, at threshold from ${STRENGTH_STEPS[2]!.atLeast}×, below threshold under that. A finding of absence, such as no cut, gets no strength word. The thresholds are the engine's own and have not been validated against casework; no error rate is claimed.`,
    },
  ];
}

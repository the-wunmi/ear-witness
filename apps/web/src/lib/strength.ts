import type {
  AnalyzeResult,
  Discontinuity,
  EngineThresholds,
  GridResult,
  MatchCandidate,
} from '@ear-witness/contracts';
import { fmtDb, fmtDegrees, fmtHz, fmtMilliHz, fmtNum, fmtR, fmtZ } from './format';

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

/** One measured quantity beside the value the engine requires before it reports the finding. */
export interface Reading {
  /** What was measured, in words: "Stands out (z)". */
  label: string;
  value: string;
  needs: string;
  /** Measured over required. */
  ratio: number;
}

/**
 * What a finding rests on, in its own units. Each kind of finding has its own bar, so the
 * readings are shown as measured and never folded into one shared scale. `ratio` is the smallest
 * measured-to-required ratio, which sets the finding's strength.
 */
export interface Measure {
  readings: Reading[];
  ratio: number;
}

/** How far a reading clears its bar, in the words the report and Method use. */
export type Standing = 'well above its bar' | 'above its bar' | 'at its bar' | 'below its bar';

export const STANDINGS: ReadonlyArray<{ word: Standing; from: number; text: string }> = [
  { word: 'well above its bar', from: 4, text: '4 times the bar or more' },
  { word: 'above its bar', from: 2, text: '2 to 4 times the bar' },
  { word: 'at its bar', from: 1, text: '1 to 2 times the bar' },
  { word: 'below its bar', from: 0, text: 'under the bar: not reported as a finding' },
];

export function standing(ratio: number): Standing {
  return (STANDINGS.find((s) => ratio >= s.from) ?? STANDINGS[STANDINGS.length - 1]!).word;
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

export function gridMeasure(g: GridResult, t: EngineThresholds): Measure | null {
  if (g.nominalHz === null) return null;
  const { winner, margin } = gridMargin(g);
  const other = g.nominalHz === 60 ? 50 : 60;
  return {
    readings: [
      {
        label: 'Hum above noise, combined',
        value: fmtDb(winner),
        needs: fmtDb(t.gridMinCombinedSnrDb),
        ratio: winner / t.gridMinCombinedSnrDb,
      },
      {
        label: `Lead over ${other} Hz`,
        value: fmtDb(margin),
        needs: fmtDb(t.gridMinMarginDb),
        ratio: margin / t.gridMinMarginDb,
      },
    ],
    ratio: Math.min(winner / t.gridMinCombinedSnrDb, margin / t.gridMinMarginDb),
  };
}

export function cutMeasure(d: Discontinuity, t: EngineThresholds): Measure {
  const readings: Reading[] = [];
  if (d.zScore !== null) {
    const bar = d.phaseJumpRad !== null ? t.phaseZ : t.freqZ;
    readings.push({
      label: 'Stands out (z)',
      value: fmtZ(d.zScore),
      needs: fmtNum(bar, 0),
      ratio: d.zScore / bar,
    });
  }
  if (d.phaseJumpRad !== null) {
    readings.push({
      label: 'Phase jump',
      value: fmtDegrees(d.phaseJumpRad),
      needs: fmtDegrees(t.phaseMinRad),
      ratio: d.phaseJumpRad / t.phaseMinRad,
    });
  } else if (d.magnitudeHz !== null) {
    readings.push({
      label: 'Frequency step',
      value: fmtMilliHz(Math.abs(d.magnitudeHz), 1),
      needs: fmtMilliHz(t.freqMinStepHz, 0),
      ratio: Math.abs(d.magnitudeHz) / t.freqMinStepHz,
    });
  }
  if (!readings.length) {
    readings.push({
      label: 'Confidence',
      value: fmtNum(d.confidence, 2),
      needs: fmtNum(t.editMinConfidence, 1),
      ratio: d.confidence / t.editMinConfidence,
    });
  }
  return { readings, ratio: Math.min(...readings.map((r) => r.ratio)) };
}

/** The weakest cut of several, which sets how close the set of cuts came to its bar. */
export function weakestCut(cuts: Discontinuity[], t: EngineThresholds): Measure | null {
  if (!cuts.length) return null;
  return cuts.map((c) => cutMeasure(c, t)).reduce((a, b) => (b.ratio < a.ratio ? b : a));
}

export function timeMeasure(c: MatchCandidate, t: EngineThresholds): Measure {
  const readings: Reading[] = [
    {
      label: 'Stands out (z)',
      value: fmtZ(c.zScore),
      needs: fmtNum(t.matchZ, 0),
      ratio: c.zScore / t.matchZ,
    },
    {
      label: 'Match (r)',
      value: fmtR(c.correlation),
      needs: fmtR(t.matchCorrelation, 2),
      ratio: c.correlation / t.matchCorrelation,
    },
  ];
  return { readings, ratio: Math.min(...readings.map((r) => r.ratio)) };
}

/** The bars in Method, built from the same constants the report used. */
export function methodRows(
  t: EngineThresholds,
  frameSec?: number,
): Array<{ finding: string; rule: string }> {
  return [
    {
      finding: 'Which grid?',
      rule: `The stronger harmonic family must reach ${fmtDb(t.gridMinCombinedSnrDb)} combined and lead the other family by ${fmtDb(t.gridMinMarginDb)}. Combined is the power mean of a family’s two strongest harmonics, each a peak’s height over the noise beside it, from one spectrum of the whole recording.`,
    },
    {
      finding: 'Does the hum break?',
      rule: `A phase jump is reported at z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)} (${fmtNum(t.phaseMinRad, 1)} rad); a frequency step at z ${fmtNum(t.freqZ, 0)} and ${fmtHz(t.freqMinStepHz)}. Each must also reach a confidence of ${fmtNum(t.editMinConfidence, 1)}, defined above. A smaller step is not reported.`,
    },
    {
      finding: 'What is missing? When was it recorded?',
      rule: `A placement counts as a match at z ${fmtNum(t.matchZ, 0)} and r ${fmtR(t.matchCorrelation, 2)} over at least ${fmtNum(t.matchMinOverlapSec / 60, 0)} minutes. A gap is measured only between two pieces that each match. Only the days Ear Witness holds are searched, so a time is always a candidate.`,
    },
    {
      finding: 'Hum in a frame',
      rule: `A one-second reading counts when the hum peak in its ${frameSec ? `${fmtNum(frameSec, 0)} s ` : ''}frame stands ${fmtDb(t.frameSnrDb)} above the noise beside it. This per-frame test differs from the whole-recording grid test above.`,
    },
  ];
}

/** What the engine’s confidence for a break is, for Method. */
export function confidenceRule(t: EngineThresholds): string {
  return `Confidence is a score from 0 to 1 that the engine gives each candidate break. It is the product of two smooth ramps: one rises as z clears its bar, the other as the size of the jump clears its minimum. Where a phase jump and a frequency step fall at the same moment, their scores combine as 1 − (1 − a)(1 − b). A break is reported only from ${fmtNum(t.editMinConfidence, 1)}, which in practice asks for z a few points over its bar and a jump a little over its minimum.`;
}

export const NO_ERROR_RATE =
  'The bars are the engine’s own and have not been validated against casework. Clearing a bar says the engine would report the finding, not how likely it is to be wrong: no error rate is claimed.';

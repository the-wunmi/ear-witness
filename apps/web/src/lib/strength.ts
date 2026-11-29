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
  /** Measured minus required, in the reading's own unit: "+9.8 dB", "+24.5", "−8°". */
  margin: string;
  /** Measured over required; used only to pick the weakest of several placements or breaks. */
  ratio: number;
}

/**
 * What a finding rests on, in its own units. Each kind of finding has its own bar, so the
 * readings are shown as measured, each with its margin in its own unit, and never folded into
 * one shared scale.
 */
export interface Measure {
  readings: Reading[];
  ratio: number;
}

/** "+9.8 dB", "−8°", "+0.197": a margin with a true sign, in the reading's own unit. */
function over(diff: number, digits: number, unit = ''): string {
  const text = fmtNum(diff, digits);
  const sign = diff > 0 && text !== fmtNum(0, digits) ? '+' : '';
  return `${sign}${text}${unit}`;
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
        margin: over(winner - t.gridMinCombinedSnrDb, 1, '\u00a0dB'),
        ratio: winner / t.gridMinCombinedSnrDb,
      },
      {
        label: `Lead over ${other} Hz`,
        value: fmtDb(margin),
        needs: fmtDb(t.gridMinMarginDb),
        margin: over(margin - t.gridMinMarginDb, 1, '\u00a0dB'),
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
      margin: over(d.zScore - bar, 1),
      ratio: d.zScore / bar,
    });
  }
  if (d.phaseJumpRad !== null) {
    readings.push({
      label: 'Phase jump',
      value: fmtDegrees(d.phaseJumpRad),
      needs: fmtDegrees(t.phaseMinRad),
      margin: degreesOver(d.phaseJumpRad, t.phaseMinRad),
      ratio: d.phaseJumpRad / t.phaseMinRad,
    });
  } else if (d.magnitudeHz !== null) {
    readings.push({
      label: 'Frequency step',
      value: fmtMilliHz(Math.abs(d.magnitudeHz), 1),
      needs: fmtMilliHz(t.freqMinStepHz, 0),
      margin: over((Math.abs(d.magnitudeHz) - t.freqMinStepHz) * 1000, 1, '\u00a0mHz'),
      ratio: Math.abs(d.magnitudeHz) / t.freqMinStepHz,
    });
  }
  if (!readings.length) {
    readings.push({
      label: 'Confidence',
      value: fmtNum(d.confidence, 2),
      needs: fmtNum(t.editMinConfidence, 1),
      margin: over(d.confidence - t.editMinConfidence, 2),
      ratio: d.confidence / t.editMinConfidence,
    });
  }
  return { readings, ratio: Math.min(...readings.map((r) => r.ratio)) };
}

function degreesOver(rad: number, bar: number): string {
  const diff = Math.round((rad * 180) / Math.PI) - Math.round((bar * 180) / Math.PI);
  return `${diff > 0 ? '+' : ''}${fmtNum(diff, 0)}°`;
}

/** The largest phase step when no break was reported, against the bars it fell short of. */
export function stepMeasure(
  step: { phaseJumpRad: number; zScore: number },
  t: EngineThresholds,
): Measure {
  const readings: Reading[] = [
    {
      label: 'Largest phase step, stands out (z)',
      value: fmtZ(step.zScore),
      needs: fmtNum(t.phaseZ, 0),
      margin: over(step.zScore - t.phaseZ, 1),
      ratio: step.zScore / t.phaseZ,
    },
    {
      label: 'Largest phase step, size',
      value: fmtDegrees(step.phaseJumpRad),
      needs: fmtDegrees(t.phaseMinRad),
      margin: degreesOver(step.phaseJumpRad, t.phaseMinRad),
      ratio: step.phaseJumpRad / t.phaseMinRad,
    },
  ];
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
      margin: over(c.zScore - t.matchZ, 1),
      ratio: c.zScore / t.matchZ,
    },
    {
      label: 'Match (r)',
      value: fmtR(c.correlation),
      needs: fmtR(t.matchCorrelation, 2),
      margin: over(c.correlation - t.matchCorrelation, 3),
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
      rule: `A phase jump is reported at z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)} (${fmtNum(t.phaseMinRad, 1)} rad); a frequency step at z ${fmtNum(t.freqZ, 0)} and ${fmtHz(t.freqMinStepHz)}. A smaller step is not reported. ${confidenceRule(t)}`,
    },
    {
      finding: 'What is missing? When was it recorded?',
      rule: `A placement counts as a match at z ${fmtNum(t.matchZ, 0)} and r ${fmtR(t.matchCorrelation, 2)} over at least ${fmtNum(t.matchMinOverlapSec / 60, 0)} minutes. A gap is measured only between two pieces that each match. Only the claimed window, or else every day held when the case runs, is searched, so a time is always a candidate.`,
    },
    {
      finding: 'Hum in a frame',
      rule: `A one-second reading counts when the hum peak in its ${frameSec ? `${fmtNum(frameSec, 0)} s ` : ''}frame stands ${fmtDb(t.frameSnrDb)} above the noise beside it. This per-frame test differs from the whole-recording grid test above.`,
    },
  ];
}

/** What the engine’s confidence for a break is, as part of the break bar. */
function confidenceRule(t: EngineThresholds): string {
  return `Each must also reach a confidence of ${fmtNum(t.editMinConfidence, 1)}: a score from 0 to 1 that rises as z clears its bar and as the size of the jump clears its bar (the product of two smooth ramps; a phase jump and a frequency step at the same moment combine as 1 − (1 − a)(1 − b)). In practice it asks for z a few points over its bar and a jump a little over its bar.`;
}

export const NO_ERROR_RATE =
  'The bars are the engine’s own and have not been validated against casework. Clearing a bar says the engine would report the finding, not how likely it is to be wrong: no error rate is claimed.';

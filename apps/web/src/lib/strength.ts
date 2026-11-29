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
  /** What was measured, in words: "Score (z)". */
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
        label: 'Hum above background noise, with multiples combined',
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
      label: 'Score (z)',
      value: fmtZ(d.zScore),
      needs: fmtNum(bar, 0),
      margin: over(d.zScore - bar, 1),
      ratio: d.zScore / bar,
    });
  }
  if (d.phaseJumpRad !== null) {
    readings.push({
      label: 'Jump out of step',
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

/** The largest jump out of step when no break was reported, against the thresholds it fell short of. */
export function stepMeasure(
  step: { phaseJumpRad: number; zScore: number },
  t: EngineThresholds,
): Measure {
  const readings: Reading[] = [
    {
      label: 'Largest jump, score (z)',
      value: fmtZ(step.zScore),
      needs: fmtNum(t.phaseZ, 0),
      margin: over(step.zScore - t.phaseZ, 1),
      ratio: step.zScore / t.phaseZ,
    },
    {
      label: 'Largest jump out of step',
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
      label: 'Score (z)',
      value: fmtZ(c.zScore),
      needs: fmtNum(t.matchZ, 0),
      margin: over(c.zScore - t.matchZ, 1),
      ratio: c.zScore / t.matchZ,
    },
    {
      label: 'Fit with the grid record (r)',
      value: fmtR(c.correlation),
      needs: fmtR(t.matchCorrelation, 2),
      margin: over(c.correlation - t.matchCorrelation, 3),
      ratio: c.correlation / t.matchCorrelation,
    },
  ];
  return { readings, ratio: Math.min(...readings.map((r) => r.ratio)) };
}

/** The thresholds in Method, built from the same constants the report used. */
export function methodRows(
  t: EngineThresholds,
  frameSec?: number,
): Array<{ finding: string; rule: string }> {
  return [
    {
      finding: 'Which grid?',
      rule: `The hum at one frequency, with its multiples combined, must reach ${fmtDb(t.gridMinCombinedSnrDb)} above background noise and be at least ${fmtDb(t.gridMinMarginDb)} stronger than the hum at the other frequency. Setting the grid by hand skips this test.`,
    },
    {
      finding: 'Does the hum break?',
      rule: `A jump out of step is reported when it scores at least z ${fmtNum(t.phaseZ, 0)} and is at least ${fmtDegrees(t.phaseMinRad)} (360° is one full cycle of the hum). A frequency step needs at least z ${fmtNum(t.freqZ, 0)} and a step of ${fmtHz(t.freqMinStepHz)}, or more when the hum is noisy. Each must also pass a test of both numbers together (see Technical detail), so a break that only just clears both thresholds may still not be reported. A fade-out is reported when the hum stays too faint to read for 8 s or more.`,
    },
    {
      finding: 'Is any time missing? When was it recorded?',
      rule: `A start time counts as a match when it scores at least z ${fmtNum(t.matchZ, 0)} and tracks the grid record at r ${fmtR(t.matchCorrelation, 2)} or more, over at least ${fmtNum(t.matchMinOverlapSec / 60, 0)} minutes of clear hum. A gap is measured only between two parts that each match. Only the claimed window, or else every day of record held when the case runs, is searched, so a time is always the best fit among the days searched, and the true day may not be among them.`,
    },
    {
      finding: 'A one-second reading',
      rule: `A reading counts when the hum peak in its ${frameSec ? `${fmtNum(frameSec, 0)} s ` : ''}window stands at least ${fmtDb(t.frameSnrDb)} above the noise beside it. This is separate from the whole-recording grid test above.`,
    },
  ];
}

/** The technical detail behind the thresholds, for readers who want the formulas. */
export function technicalNotes(t: EngineThresholds): string[] {
  return [
    'Grid: a family’s combined level is the power mean of its two strongest harmonics, each a peak’s height over the noise beside it, from one spectrum of the whole recording.',
    'Breaks: z is counted in robust standard deviations, taken from the median, so one large step does not stretch the scale. The frequency-step size threshold rises with the estimated error of one reading on noisy recordings.',
    `Combined test: a break must score ${fmtNum(t.editMinConfidence, 1)} on a scale of 0 to 1 that rises as z clears its threshold and as the size of the jump clears its threshold. It is the product of two smooth ramps; a jump out of step and a frequency step at the same moment combine as 1 − (1 − a)(1 − b).`,
    'Time: r is the plain correlation of the recording and the grid record. z comes from a second correlation, taken after slow drifts longer than a minute are removed, and counts how many standard deviations that score stands above the mean over every start time tried. The two can rank start times differently.',
  ];
}

export const NO_ERROR_RATE =
  'Ear Witness sets its own thresholds. They have not been tested against real casework, so no error rate is claimed. Clearing a threshold means the finding gets reported. It does not mean the finding is right.';

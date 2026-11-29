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
  value: string;
  needs: string;
}

/**
 * What a finding rests on, in its own units. Each kind of finding has its own bar, so the
 * readings are shown as measured and never folded into one shared scale. `ratio` (the smallest
 * measured-to-required ratio) is used only to pick the weakest of several readings of one kind.
 */
export interface Measure {
  readings: Reading[];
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

export function gridMeasure(g: GridResult, t: EngineThresholds): Measure | null {
  if (g.nominalHz === null) return null;
  const { winner, margin } = gridMargin(g);
  const other = g.nominalHz === 60 ? 50 : 60;
  return {
    readings: [
      { value: `${fmtDb(winner)} combined`, needs: fmtDb(t.gridMinCombinedSnrDb) },
      { value: `${fmtDb(margin)} over ${other} Hz`, needs: fmtDb(t.gridMinMarginDb) },
    ],
    ratio: Math.min(winner / t.gridMinCombinedSnrDb, margin / t.gridMinMarginDb),
  };
}

export function cutMeasure(d: Discontinuity, t: EngineThresholds): Measure {
  const readings: Reading[] = [];
  const ratios: number[] = [];
  if (d.zScore !== null) {
    const bar = d.phaseJumpRad !== null ? t.phaseZ : t.freqZ;
    readings.push({ value: `z ${fmtZ(d.zScore)}`, needs: fmtNum(bar, 0) });
    ratios.push(d.zScore / bar);
  }
  if (d.phaseJumpRad !== null) {
    readings.push({ value: fmtDegrees(d.phaseJumpRad), needs: fmtDegrees(t.phaseMinRad) });
    ratios.push(d.phaseJumpRad / t.phaseMinRad);
  } else if (d.magnitudeHz !== null) {
    readings.push({
      value: fmtMilliHz(Math.abs(d.magnitudeHz), 1),
      needs: fmtMilliHz(t.freqMinStepHz, 0),
    });
    ratios.push(Math.abs(d.magnitudeHz) / t.freqMinStepHz);
  }
  if (!readings.length) {
    readings.push({
      value: `confidence ${fmtNum(d.confidence, 2)}`,
      needs: fmtNum(t.editMinConfidence, 1),
    });
    ratios.push(d.confidence / t.editMinConfidence);
  }
  return { readings, ratio: Math.min(...ratios) };
}

/** The weakest cut of several, which sets how close the set of cuts came to its bar. */
export function weakestCut(cuts: Discontinuity[], t: EngineThresholds): Measure | null {
  if (!cuts.length) return null;
  return cuts.map((c) => cutMeasure(c, t)).reduce((a, b) => (b.ratio < a.ratio ? b : a));
}

export function timeMeasure(c: MatchCandidate, t: EngineThresholds): Measure {
  return {
    readings: [
      { value: `z ${fmtZ(c.zScore)}`, needs: fmtNum(t.matchZ, 0) },
      { value: `r ${fmtR(c.correlation)}`, needs: fmtR(t.matchCorrelation, 2) },
    ],
    ratio: Math.min(c.zScore / t.matchZ, c.correlation / t.matchCorrelation),
  };
}

/** "z 8.9 (needs 5), r 0.997 (needs 0.80)" for text that cannot carry markup. */
export function measureText(m: Measure): string {
  return m.readings.map((r) => `${r.value} (needs ${r.needs})`).join(', ');
}

/** The bars in Method, built from the same constants the report used. */
export function methodRows(
  t: EngineThresholds,
  frameSec?: number,
): Array<{ finding: string; rule: string }> {
  return [
    {
      finding: 'Which grid?',
      rule: `The stronger harmonic family must reach ${fmtDb(t.gridMinCombinedSnrDb)} combined (the power mean of its two strongest harmonics, each a peak's height over the noise beside it, from a spectrum of the whole recording) and beat the other family by ${fmtDb(t.gridMinMarginDb)}.`,
    },
    {
      finding: 'Was it cut?',
      rule: `A phase step is reported at z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)} (${fmtNum(t.phaseMinRad, 1)} rad); a frequency step at z ${fmtNum(t.freqZ, 0)} and ${fmtHz(t.freqMinStepHz)}. Either must also reach a combined confidence of ${fmtNum(t.editMinConfidence, 1)}. A smaller step is not reported.`,
    },
    {
      finding: 'What is missing? When was it recorded?',
      rule: `A placement counts as a match at z ${fmtNum(t.matchZ, 0)} and r ${fmtR(t.matchCorrelation, 2)} over at least ${fmtNum(t.matchMinOverlapSec / 60, 0)} minutes. A gap is measured only between two pieces that each match. Only the days Ear Witness holds are searched, so a time is always a candidate.`,
    },
    {
      finding: 'Hum in a frame',
      rule: `A one-second reading counts when the hum peak in its ${frameSec ? `${fmtNum(frameSec, 0)} s ` : ''}frame stands ${fmtDb(t.frameSnrDb)} above the noise beside it. This is a per-frame test and differs from the whole-recording grid test above.`,
    },
  ];
}

export const NO_ERROR_RATE =
  'These bars are the engine’s own and have not been validated against casework. A reading over its bar says the engine would report it, not how likely it is to be wrong: no error rate is claimed.';

import type { AnalyzeResult } from '@ear-witness/contracts';

const harmonics = (f0: number, snr: number) =>
  [1, 2, 3, 4].map((k) => ({ harmonic: k, freqHz: f0 * k, snrDb: snr - k }));

/** A valid AnalyzeResult for a clean 50 Hz recording with no edits and no match. */
export function analysisFixture(overrides: Partial<AnalyzeResult> = {}): AnalyzeResult {
  const base: AnalyzeResult = {
    schemaVersion: 1,
    kind: 'analyze',
    engineVersion: '1.0.0',
    input: { file: 'audio.wav', sampleRate: 1000, durationSec: 120, samples: 120_000 },
    params: { frameSec: 8, hopSec: 1, gridRequested: 'auto', harmonics: [1, 2, 3, 4] },
    grid: {
      nominalHz: 50,
      requested: 'auto',
      confidence: 0.95,
      candidates: [
        { nominalHz: 50, combinedSnrDb: 22, harmonics: harmonics(50, 22) },
        { nominalHz: 60, combinedSnrDb: 1, harmonics: harmonics(60, 1) },
      ],
      dominantHarmonic: 2,
    },
    enf: {
      detected: true,
      noEnfReason: null,
      nominalHz: 50,
      harmonicsUsed: [1, 2],
      frameSec: 8,
      hopSec: 1,
      timesSec: [4, 5, 6],
      freqHz: [50, 50.01, null],
      snrDb: [20, 21, 3],
      stats: {
        meanHz: 50.005,
        stdHz: 0.005,
        minHz: 50,
        maxHz: 50.01,
        medianSnrDb: 20,
        validFrameRatio: 0.9,
      },
    },
    quality: {
      rating: 'good',
      score: 0.9,
      medianSnrDb: 20,
      validFrameRatio: 0.9,
      durationSec: 120,
      frameErrorHz: 0.002,
      warnings: [],
    },
    edits: {
      status: 'no_edits_found',
      discontinuities: [],
      segments: [{ startSec: 0, endSec: 120, meanHz: 50 }],
    },
    match: {
      status: 'not_applicable',
      reason: 'not_requested',
      nominalHz: 50,
      searched: [],
      candidates: [],
      overlay: null,
      segments: [],
    },
    artifacts: [],
    timingMs: 10,
  };
  return { ...base, ...overrides };
}

export function noEnfFixture(): AnalyzeResult {
  const a = analysisFixture();
  return {
    ...a,
    grid: { ...a.grid, nominalHz: null, confidence: 0, dominantHarmonic: null },
    enf: {
      ...a.enf,
      detected: false,
      noEnfReason: 'no_hum',
      nominalHz: null,
      harmonicsUsed: [],
      timesSec: [],
      freqHz: [],
      snrDb: [],
      stats: null,
    },
    quality: {
      ...a.quality,
      rating: 'none',
      score: 0,
      medianSnrDb: null,
      validFrameRatio: 0,
      frameErrorHz: null,
    },
    edits: { status: 'not_assessed', discontinuities: [], segments: [] },
    match: {
      status: 'not_applicable',
      reason: 'no_enf',
      nominalHz: null,
      searched: [],
      candidates: [],
      overlay: null,
      segments: [],
    },
  };
}

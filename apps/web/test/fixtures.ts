import {
  briefOf,
  CaseDetail,
  type AnalyzeResult,
  type ReferenceSeries,
} from '@ear-witness/contracts';

const N = 120;
const times = Array.from({ length: N }, (_, i) => 4 + i);
const freq = times.map((t, i) =>
  i >= 50 && i < 54 ? null : 50 + 0.01 * Math.sin(t / 15) + (i >= 70 ? 0.02 : 0),
);

const harmonics = (f0: number, snr: number[]) =>
  snr.map((s, i) => ({ harmonic: i + 1, freqHz: f0 * (i + 1), snrDb: s }));

export function analysisFixture(detected = true): AnalyzeResult {
  return {
    schemaVersion: 1,
    kind: 'analyze',
    engineVersion: '0.1.0',
    input: { file: 'audio.wav', sampleRate: 1000, durationSec: 128, samples: 128000 },
    params: { frameSec: 8, hopSec: 1, gridRequested: 'auto', harmonics: [1, 2, 3, 4] },
    grid: detected
      ? {
          nominalHz: 50,
          requested: 'auto',
          confidence: 0.97,
          candidates: [
            { nominalHz: 50, combinedSnrDb: 24.1, harmonics: harmonics(50, [18, 26, 12, 6]) },
            { nominalHz: 60, combinedSnrDb: 1.2, harmonics: harmonics(60, [1, 0.5, 2, 0]) },
          ],
          dominantHarmonic: 2,
        }
      : {
          nominalHz: null,
          requested: 'auto',
          confidence: 0,
          candidates: [
            { nominalHz: 50, combinedSnrDb: 0.4, harmonics: harmonics(50, [0.2, 0.6, 0.1, 0]) },
            { nominalHz: 60, combinedSnrDb: 0.3, harmonics: harmonics(60, [0.1, 0.4, 0.2, 0]) },
          ],
          dominantHarmonic: null,
        },
    enf: detected
      ? {
          detected: true,
          noEnfReason: null,
          nominalHz: 50,
          harmonicsUsed: [1, 2, 3],
          frameSec: 8,
          hopSec: 1,
          timesSec: times,
          freqHz: freq,
          snrDb: times.map(() => 20),
          stats: {
            meanHz: 50.004,
            stdHz: 0.009,
            minHz: 49.99,
            maxHz: 50.03,
            medianSnrDb: 20,
            validFrameRatio: 0.97,
          },
        }
      : {
          detected: false,
          noEnfReason: 'no_hum',
          nominalHz: null,
          harmonicsUsed: [],
          frameSec: 8,
          hopSec: 1,
          timesSec: [],
          freqHz: [],
          snrDb: [],
          stats: null,
        },
    quality: {
      rating: detected ? 'good' : 'none',
      score: detected ? 0.86 : 0,
      medianSnrDb: detected ? 20 : null,
      validFrameRatio: detected ? 0.97 : 0,
      durationSec: 128,
      frameErrorHz: detected ? 0.0012 : null,
      warnings: [],
    },
    edits: detected
      ? {
          status: 'suspected_edits',
          discontinuities: [
            {
              timeSec: 74,
              kind: 'frequency_jump',
              magnitudeHz: 0.02,
              phaseJumpRad: null,
              gapSec: null,
              zScore: 9.4,
              confidence: 0.91,
            },
          ],
          segments: [
            { startSec: 0, endSec: 74, meanHz: 50.001 },
            { startSec: 74, endSec: 128, meanHz: 50.021 },
          ],
        }
      : { status: 'not_assessed', discontinuities: [], segments: [] },
    match: detected
      ? {
          status: 'no_reference',
          reason: 'no_reference_in_range',
          nominalHz: 50,
          searched: [],
          candidates: [],
          overlay: null,
          segments: [],
        }
      : {
          status: 'not_applicable',
          reason: 'no_enf',
          nominalHz: null,
          searched: [],
          candidates: [],
          overlay: null,
          segments: [],
        },
    artifacts: [
      { kind: 'spectrogram', file: 'spectrogram.png', mime: 'image/png', width: 1200, height: 500 },
    ],
    timingMs: 812,
  };
}

const SLUG = 'AbCdEfGhIjKlMnOpQrStUv';
const sha = 'a'.repeat(64);

export function caseFixture(overrides: Partial<CaseDetail> = {}): CaseDetail {
  const base: CaseDetail = {
    slug: SLUG,
    title: 'Claimed: rally in Kyiv',
    sourceType: 'upload',
    sourceUrl: null,
    status: 'completed',
    gridHz: 50,
    enfDetected: true,
    headline: '50 Hz grid; one probable edit at 1:14',
    claim: null,
    brief: null,
    createdAt: '2026-11-28T12:00:00.000Z',
    updatedAt: '2026-11-28T12:01:00.000Z',
    gridRequested: 'auto',
    timeHint: null,
    steps: [
      {
        step: 'fetch',
        status: 'succeeded',
        startedAt: '2026-11-28T12:00:00.000Z',
        finishedAt: '2026-11-28T12:00:01.000Z',
        durationMs: 1000,
        detail: 'Uploaded file',
        error: null,
      },
      {
        step: 'extract',
        status: 'succeeded',
        startedAt: null,
        finishedAt: null,
        durationMs: 420,
        detail: null,
        error: null,
      },
      {
        step: 'analyze',
        status: 'succeeded',
        startedAt: null,
        finishedAt: null,
        durationMs: 812,
        detail: null,
        error: null,
      },
      {
        step: 'match',
        status: 'succeeded',
        startedAt: null,
        finishedAt: null,
        durationMs: 20,
        detail: null,
        error: null,
      },
      {
        step: 'verdict',
        status: 'succeeded',
        startedAt: null,
        finishedAt: null,
        durationMs: 3,
        detail: 'Template',
        error: null,
      },
      {
        step: 'render',
        status: 'succeeded',
        startedAt: null,
        finishedAt: null,
        durationMs: 9,
        detail: null,
        error: null,
      },
      {
        step: 'archive',
        status: 'skipped',
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        detail: 'Box not enabled',
        error: null,
      },
      {
        step: 'notify',
        status: 'skipped',
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        detail: 'Not requested',
        error: null,
      },
    ],
    media: {
      originalFilename: 'clip.mp4',
      format: 'mov,mp4 / aac',
      durationSec: 128,
      originalSampleRate: 48000,
      analysisSampleRate: 1000,
      sizeBytes: 4_200_000,
      sha256: sha,
      fetchedVia: 'upload',
    },
    analysis: analysisFixture(true),
    verdict: {
      headline: '50 Hz grid; one probable edit at 1:14',
      summary: 'The recording carries clear 50 Hz mains hum.',
      findings: [
        { topic: 'grid', statement: 'Recorded on a 50 Hz grid.', confidence: 'high' },
        {
          topic: 'edits',
          statement: 'A frequency jump at 1:14 suggests a splice.',
          confidence: 'high',
        },
      ],
      caveats: ['ENF identifies a grid, not a place within it.'],
      source: 'template',
      model: null,
    },
    artifacts: [
      {
        id: 'art_spec',
        kind: 'spectrogram',
        mime: 'image/png',
        sizeBytes: 1000,
        sha256: sha,
        url: `/api/cases/${SLUG}/artifacts/art_spec`,
      },
    ],
    error: null,
  };
  const merged = { ...base, ...overrides };
  if (!('brief' in overrides) && merged.analysis) merged.brief = briefOf(merged.analysis);
  return CaseDetail.parse(merged);
}

const DAY = '2026-10-15T00:00:00.000Z';
const at = (sec: number) => new Date(Date.parse(DAY) + sec * 1000).toISOString();
const START = 13 * 3600 + 20 * 60;
/** A smooth stand-in for the grid record, in Hz, at second s of the day. */
export const gridAt = (s: number) => 50 + 0.03 * Math.sin(s / 40) + 0.01 * Math.sin(s / 7);

/**
 * A 10-minute recording cut at 5:00: 0:00 to 5:00 follows the record from 13:20:00 and
 * 5:00 to 10:00 follows it from 13:27:00, so 2:00 is missing.
 */
export function splicedAnalysis(): AnalyzeResult {
  const a = analysisFixture(true);
  const times = Array.from({ length: 593 }, (_, i) => 4 + i);
  const freq = times.map((t) =>
    Math.abs(t - 300) < 4 ? null : gridAt(START + t + (t >= 300 ? 120 : 0)),
  );
  const cand = (startSec: number, align: number, rank: number, z: number, r: number) => ({
    rank,
    startUtc: at(startSec + align),
    endUtc: at(startSec + align + 290),
    source: 'gb_neso',
    area: 'Great Britain',
    correlation: r,
    rmseHz: 0.003,
    zScore: z,
    confidence: 0.9,
    alignSec: align,
  });
  return {
    ...a,
    input: { ...a.input, durationSec: 600, samples: 600000 },
    enf: {
      ...a.enf,
      timesSec: times,
      freqHz: freq,
      snrDb: times.map(() => 21),
    },
    quality: { ...a.quality, durationSec: 600, frameErrorHz: 0.0029 },
    edits: {
      status: 'suspected_edits',
      discontinuities: [
        {
          timeSec: 300,
          kind: 'phase_jump',
          magnitudeHz: null,
          phaseJumpRad: 2.32,
          gapSec: null,
          zScore: 34.5,
          confidence: 0.99,
        },
      ],
      segments: [
        { startSec: 0, endSec: 300, meanHz: 50 },
        { startSec: 300, endSec: 600, meanHz: 50.01 },
      ],
      largestPhaseStep: { timeSec: 300, phaseJumpRad: 2.32, zScore: 34.5 },
    },
    match: {
      status: 'matched',
      reason: null,
      nominalHz: 50,
      searched: [
        {
          source: 'gb_neso',
          area: 'Great Britain',
          startUtc: DAY,
          endUtc: '2026-10-16T00:00:00.000Z',
          offsets: 85688,
          periodSec: 1,
        },
      ],
      candidates: [cand(START, 4, 1, 6.1, 0.802), cand(START + 3000, 4, 2, 3.2, 0.71)],
      overlay: {
        candidateRank: 1,
        offsetsSec: times,
        enfHz: freq,
        refHz: times.map((t) => gridAt(START + t)),
      },
      segments: [
        {
          startSec: 0,
          endSec: 300,
          status: 'matched',
          reason: null,
          candidate: cand(START, 4, 1, 8.9, 0.997),
          shiftSec: null,
        },
        {
          startSec: 300,
          endSec: 600,
          status: 'matched',
          reason: null,
          candidate: cand(START + 120, 304, 1, 6.1, 0.988),
          shiftSec: 120,
        },
      ],
    },
    humBand: null,
    thresholds: {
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
    },
  };
}

/**
 * The spliced clip played twice back to back (20 minutes): gaps of 2:00 at 5:00 and 15:00, and
 * at 10:00 the audio jumps back 12:00 to repeat the start.
 */
export function repeatedAnalysis(): AnalyzeResult {
  const a = splicedAnalysis();
  const first = a.match.segments[0]!.candidate!;
  const piece = (startSec: number, base: number, shiftSec: number | null, z: number) => ({
    startSec,
    endSec: startSec + 300,
    status: 'matched' as const,
    reason: null,
    candidate: {
      ...first,
      startUtc: new Date(Date.parse(DAY) + (base + startSec + 4) * 1000).toISOString(),
      alignSec: startSec + 4,
      zScore: z,
    },
    shiftSec,
  });
  return {
    ...a,
    input: { ...a.input, durationSec: 1200, samples: 1200000 },
    edits: {
      ...a.edits,
      discontinuities: [300, 600, 900].map((timeSec) => ({
        ...a.edits.discontinuities[0]!,
        timeSec,
      })),
    },
    match: {
      ...a.match,
      segments: [
        piece(0, START, null, 8.9),
        piece(300, START + 120, 120, 6.1),
        piece(600, START - 600, -720, 9),
        piece(900, START - 480, 120, 6.1),
      ],
    },
  };
}

export function referenceSeries(from: string, to: string): ReferenceSeries {
  const t0 = Math.floor(Date.parse(from) / 1000);
  const n = Math.ceil(Date.parse(to) / 1000) - t0;
  const day = Math.floor(Date.parse(DAY) / 1000);
  return {
    source: 'gb_neso',
    area: 'Great Britain',
    title: 'NESO historic system frequency (GB, 1 s)',
    url: 'https://www.neso.energy/data-portal',
    license: 'NESO Open Data Licence',
    periodSec: 1,
    startUtc: new Date(t0 * 1000).toISOString(),
    values: Array.from({ length: n }, (_, i) => gridAt(t0 - day + i + 0.5)),
    days: [{ date: '2026-10-15', sha256: 'b'.repeat(64) }],
  };
}

export function sixtyHzAnalysis(): AnalyzeResult {
  const a = analysisFixture(true);
  return {
    ...a,
    grid: {
      ...a.grid,
      nominalHz: 60,
      candidates: [
        { ...a.grid.candidates[0], nominalHz: 50, combinedSnrDb: 2.1 },
        { ...a.grid.candidates[1], nominalHz: 60, combinedSnrDb: 21.3 },
      ],
    },
    enf: { ...a.enf, nominalHz: 60, freqHz: a.enf.freqHz.map((f) => (f === null ? null : f + 10)) },
    edits: {
      status: 'no_edits_found',
      discontinuities: [],
      segments: [{ startSec: 0, endSec: 128, meanHz: 60 }],
      largestPhaseStep: { timeSec: 40, phaseJumpRad: 0.37, zScore: 4.3 },
    },
    match: {
      status: 'no_reference',
      reason: 'no_reference_for_grid',
      nominalHz: 60,
      searched: [],
      candidates: [],
      overlay: null,
      segments: [],
    },
  };
}

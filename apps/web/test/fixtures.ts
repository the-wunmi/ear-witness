import { CaseDetail, type AnalyzeResult } from '@ear-witness/contracts';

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
  return CaseDetail.parse({ ...base, ...overrides });
}

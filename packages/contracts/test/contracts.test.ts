import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AnalyzeResult,
  CaseDetail,
  CreateCaseFromUrlRequest,
  CreateCaseUploadFields,
  EngineError,
  PIPELINE_STEPS,
  RefSourceIndex,
  Verdict,
  type AnalyzeResult as AnalyzeResultT,
} from '../src/index.js';
// @ts-expect-error -- plain ESM script without type declarations
import { buildEngineSchema } from '../scripts/gen-engine-schema.mjs';

const grid50 = {
  nominalHz: 50,
  combinedSnrDb: 18.2,
  harmonics: [
    { harmonic: 1, freqHz: 50, snrDb: 12.1 },
    { harmonic: 2, freqHz: 100, snrDb: 17.9 },
  ],
};
const grid60 = {
  nominalHz: 60,
  combinedSnrDb: 0.4,
  harmonics: [
    { harmonic: 1, freqHz: 60, snrDb: 0.2 },
    { harmonic: 2, freqHz: 120, snrDb: 0.6 },
  ],
};

function analyzeResult(): AnalyzeResultT {
  return {
    schemaVersion: 1,
    kind: 'analyze',
    engineVersion: '0.1.0',
    input: { file: 'audio.wav', sampleRate: 1000, durationSec: 3, samples: 3000 },
    params: { frameSec: 8, hopSec: 1, gridRequested: 'auto', harmonics: [1, 2, 3, 4] },
    grid: {
      nominalHz: 50,
      requested: 'auto',
      confidence: 0.97,
      candidates: [grid50, grid60] as AnalyzeResultT['grid']['candidates'],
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
      freqHz: [50.01, null, 49.99],
      snrDb: [14, 2, 15],
      stats: {
        meanHz: 50,
        stdHz: 0.01,
        minHz: 49.99,
        maxHz: 50.01,
        medianSnrDb: 14,
        validFrameRatio: 0.67,
      },
    },
    quality: {
      rating: 'fair',
      score: 0.6,
      medianSnrDb: 14,
      validFrameRatio: 0.67,
      durationSec: 3,
      frameErrorHz: 0.002,
      warnings: [{ code: 'short_clip', message: 'Clip is short.' }],
    },
    edits: {
      status: 'suspected_edits',
      discontinuities: [
        {
          timeSec: 5,
          kind: 'frequency_jump',
          magnitudeHz: 0.02,
          phaseJumpRad: null,
          gapSec: null,
          zScore: 7.5,
          confidence: 0.8,
        },
      ],
      segments: [
        { startSec: 0, endSec: 5, meanHz: 50.01 },
        { startSec: 5, endSec: 10, meanHz: 49.99 },
      ],
    },
    match: {
      status: 'matched',
      reason: null,
      nominalHz: 50,
      searched: [
        {
          source: 'gb_neso',
          area: 'GB',
          startUtc: '2026-11-01T00:00:00Z',
          endUtc: '2026-11-28T00:00:00Z',
          offsets: 2332800,
        },
      ],
      candidates: [
        {
          rank: 1,
          startUtc: '2026-11-20T10:00:04Z',
          endUtc: '2026-11-20T10:00:06Z',
          source: 'gb_neso',
          area: 'GB',
          correlation: 0.93,
          rmseHz: 0.004,
          zScore: 6.1,
          confidence: 0.9,
        },
      ],
      overlay: {
        candidateRank: 1,
        offsetsSec: [4, 5, 6],
        enfHz: [50.01, null, 49.99],
        refHz: [50.012, 50.0, 49.991],
      },
      segments: [],
    },
    artifacts: [
      { kind: 'spectrogram', file: 'spectrogram.png', mime: 'image/png', width: 1600, height: 600 },
    ],
    timingMs: 412,
  };
}

describe('engine contract', () => {
  it('accepts a complete analyze result', () => {
    expect(AnalyzeResult.safeParse(analyzeResult()).success).toBe(true);
  });

  it('rejects out-of-range values', () => {
    const bad = analyzeResult();
    bad.grid.confidence = 1.5;
    expect(AnalyzeResult.safeParse(bad).success).toBe(false);
  });

  it('rejects artifact file names that could escape the output directory', () => {
    const bad = analyzeResult();
    bad.artifacts[0]!.file = '../etc/passwd';
    expect(AnalyzeResult.safeParse(bad).success).toBe(false);
  });

  it('parses an engine error', () => {
    const err = { schemaVersion: 1, kind: 'error', error: { code: 'bad_input', message: 'x' } };
    expect(EngineError.parse(err).error.code).toBe('bad_input');
  });

  it('keeps engine.schema.json in sync with the Zod schemas', () => {
    const committed = JSON.parse(
      readFileSync(new URL('../engine.schema.json', import.meta.url), 'utf8'),
    ) as unknown;
    expect(committed).toEqual(buildEngineSchema());
  });
});

describe('refs contract', () => {
  it('accepts a source index and rejects paths outside the year layout', () => {
    const index = {
      formatVersion: 1,
      source: 'gb_neso',
      area: 'GB',
      nominalHz: 50,
      periodSec: 1,
      dtype: 'float32le',
      title: 'NESO system frequency',
      url: 'https://www.neso.energy/',
      license: 'NESO Open Data Licence',
      updatedUtc: '2026-11-28T01:00:00Z',
      days: [
        {
          date: '2026-11-27',
          file: '2026/2026-11-27.f32',
          samples: 86400,
          validRatio: 0.999,
          sha256: 'a'.repeat(64),
        },
      ],
    };
    expect(RefSourceIndex.safeParse(index).success).toBe(true);
    index.days[0]!.file = '../../x.f32';
    expect(RefSourceIndex.safeParse(index).success).toBe(false);
  });
});

describe('api contract', () => {
  it('defaults grid and notify on URL cases and rejects non-http schemes', () => {
    const parsed = CreateCaseFromUrlRequest.parse({ url: 'https://example.com/v.mp4' });
    expect(parsed.grid).toBe('auto');
    expect(parsed.notify).toBe(false);
    expect(CreateCaseFromUrlRequest.safeParse({ url: 'file:///etc/passwd' }).success).toBe(false);
    expect(CreateCaseFromUrlRequest.safeParse({ url: 'ftp://example.com/a' }).success).toBe(false);
  });

  it('rejects inverted time hints', () => {
    const r = CreateCaseFromUrlRequest.safeParse({
      url: 'https://example.com/v.mp4',
      timeHint: { from: '2026-11-02T00:00:00Z', to: '2026-11-01T00:00:00Z' },
    });
    expect(r.success).toBe(false);
  });

  it('coerces multipart upload fields', () => {
    const f = CreateCaseUploadFields.parse({ notify: 'true', grid: '60' });
    expect(f.notify).toBe(true);
    expect(f.grid).toBe('60');
    expect(CreateCaseUploadFields.safeParse({ timeHintFrom: '2026-11-01T00:00:00Z' }).success).toBe(
      false,
    );
  });

  it('accepts a full case detail', () => {
    const verdict = Verdict.parse({
      headline: 'Recorded on a 50 Hz grid; one probable splice.',
      summary: 'The hum is consistent with a 50 Hz grid.',
      findings: [{ topic: 'grid', statement: '50 Hz hum detected.', confidence: 'high' }],
      caveats: ['ENF cannot identify a location within a grid.'],
      source: 'template',
      model: null,
    });
    const detail = {
      slug: 'abcdefghijklmnopqrstuv',
      title: 'Clip',
      sourceType: 'upload',
      sourceUrl: null,
      status: 'completed',
      gridHz: 50,
      enfDetected: true,
      headline: verdict.headline,
      claim: { place: 'UA', unedited: false, time: null },
      brief: null,
      createdAt: '2026-11-28T10:00:00.000Z',
      updatedAt: '2026-11-28T10:01:00.000Z',
      gridRequested: 'auto',
      timeHint: null,
      steps: [
        {
          step: 'fetch',
          status: 'succeeded',
          startedAt: '2026-11-28T10:00:00.000Z',
          finishedAt: '2026-11-28T10:00:01.000Z',
          durationMs: 1000,
          detail: 'Upload stored',
          error: null,
        },
      ],
      media: {
        originalFilename: 'clip.m4a',
        format: 'mov,mp4 / aac',
        durationSec: 3,
        originalSampleRate: 44100,
        analysisSampleRate: 1000,
        sizeBytes: 1000,
        sha256: 'b'.repeat(64),
        fetchedVia: 'upload',
      },
      analysis: analyzeResult(),
      verdict,
      artifacts: [
        {
          id: 'art_1',
          kind: 'spectrogram',
          mime: 'image/png',
          sizeBytes: 10,
          sha256: 'c'.repeat(64),
          url: '/api/cases/abcdefghijklmnopqrstuv/artifacts/art_1',
        },
      ],
      error: null,
    };
    expect(CaseDetail.safeParse(detail).success).toBe(true);
    const related = {
      slug: 'ZYXWVUTSRQPONMLKJIHGFE',
      title: 'Earlier clip',
      createdAt: '2026-11-27T09:00:00.000Z',
      similarity: 0.93,
      offsetSec: 190,
      startSec: 4,
      endSec: 394,
      windows: 10,
    };
    expect(CaseDetail.safeParse({ ...detail, related: [related] }).success).toBe(true);
    expect(
      CaseDetail.safeParse({ ...detail, related: [{ ...related, similarity: 1.2 }] }).success,
    ).toBe(false);
    expect(
      CaseDetail.safeParse({ ...detail, related: [{ ...related, slug: 'short' }] }).success,
    ).toBe(false);
  });

  it('orders the relate step between match and verdict', () => {
    expect(PIPELINE_STEPS.slice(3, 6)).toEqual(['match', 'relate', 'verdict']);
  });
});

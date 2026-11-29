import { AnalyzeResult, Verdict, type VerdictDraft } from '@ear-witness/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { LlmService } from '../src/connectors/llm.service';
import {
  deriveConfidence,
  FIXED_CAVEATS,
  formatClock,
  reconcileDraft,
  templateVerdict,
} from '../src/verdict/rules';
import { VerdictService } from '../src/verdict/verdict.service';
import { analysisFixture, noEnfFixture } from './fixtures';

const matched = () => {
  const a = analysisFixture();
  return analysisFixture({
    match: {
      status: 'matched',
      reason: null,
      nominalHz: 50,
      searched: [
        {
          source: 'gb_neso',
          area: 'GB',
          startUtc: '2026-10-01T00:00:00Z',
          endUtc: '2026-10-31T23:59:59Z',
          offsets: 1000,
        },
      ],
      candidates: [
        {
          rank: 1,
          startUtc: '2026-10-05T12:00:00Z',
          endUtc: '2026-10-05T12:02:00Z',
          source: 'gb_neso',
          area: 'GB',
          correlation: 0.93,
          rmseHz: 0.003,
          zScore: 8.2,
          confidence: 0.95,
        },
      ],
      overlay: null,
      segments: [],
    },
    edits: { ...a.edits },
  });
};

describe('fixtures', () => {
  it('are valid contract objects', () => {
    expect(AnalyzeResult.safeParse(analysisFixture()).success).toBe(true);
    expect(AnalyzeResult.safeParse(noEnfFixture()).success).toBe(true);
    expect(AnalyzeResult.safeParse(matched()).success).toBe(true);
  });
});

describe('deriveConfidence', () => {
  it('maps grid confidence thresholds', () => {
    const at = (confidence: number) =>
      deriveConfidence(analysisFixture({ grid: { ...analysisFixture().grid, confidence } })).grid;
    expect(at(0.95)).toBe('high');
    expect(at(0.75)).toBe('medium');
    expect(at(0.2)).toBe('low');
    expect(at(0)).toBe('none');
    expect(deriveConfidence(noEnfFixture()).grid).toBe('none');
  });

  it('caps "no edits found" at medium and lowers it for weaker quality', () => {
    expect(deriveConfidence(analysisFixture()).edits).toBe('medium');
    const fair = analysisFixture({ quality: { ...analysisFixture().quality, rating: 'fair' } });
    expect(deriveConfidence(fair).edits).toBe('low');
  });

  it('rates suspected edits by the strongest discontinuity', () => {
    const a = analysisFixture({
      edits: {
        status: 'suspected_edits',
        discontinuities: [
          {
            timeSec: 30,
            kind: 'phase_jump',
            magnitudeHz: null,
            phaseJumpRad: 2,
            gapSec: null,
            zScore: 6,
            confidence: 0.6,
          },
        ],
        segments: [],
      },
    });
    expect(deriveConfidence(a).edits).toBe('medium');
  });

  it('rates time matches', () => {
    expect(deriveConfidence(matched()).time).toBe('high');
    expect(deriveConfidence(analysisFixture()).time).toBe('none');
    expect(deriveConfidence(noEnfFixture())).toEqual({
      grid: 'none',
      edits: 'none',
      time: 'none',
      quality: 'none',
    });
  });
});

describe('templateVerdict', () => {
  it('explains a missing hum as a first-class result', () => {
    const v = templateVerdict({ analysis: noEnfFixture(), analysedPrefixSec: null });
    expect(Verdict.safeParse(v).success).toBe(true);
    expect(v.headline).toMatch(/No measurable power-line hum/);
    expect(v.summary).toMatch(/says nothing about whether the recording is genuine/);
    expect(v.caveats.slice(0, 3)).toEqual([...FIXED_CAVEATS]);
    expect(v.source).toBe('template');
  });

  it('describes a matched recording with all four findings', () => {
    const v = templateVerdict({ analysis: matched(), analysedPrefixSec: 3600 });
    expect(Verdict.safeParse(v).success).toBe(true);
    expect(v.headline).toContain('50 Hz hum. No break found.');
    expect(v.headline).toContain('(31 days searched)');
    expect(v.headline).toContain('Best fit: started about 12:00 UTC on 5 Oct 2026');
    expect(v.headline.length).toBeLessThanOrEqual(160);
    // The candidate is aligned with the first frame centre (4 s in), so the recording starts 4 s earlier.
    expect(v.summary).toContain('2026-10-05 11:59:56 UTC');
    expect(v.findings.map((f) => f.topic)).toEqual(['grid', 'edits', 'time', 'quality']);
    expect(v.caveats.some((c) => c.includes('only the first hour was analysed'))).toBe(true);
  });

  it('reports a cut measured by matching each piece against the reference', () => {
    const base = matched();
    const cand = base.match.candidates[0]!;
    const a = AnalyzeResult.parse({
      ...base,
      edits: {
        status: 'suspected_edits',
        discontinuities: [
          {
            timeSec: 420,
            kind: 'phase_jump',
            magnitudeHz: null,
            phaseJumpRad: 1.5,
            gapSec: null,
            zScore: 5,
            confidence: 0.4,
          },
        ],
        segments: [
          { startSec: 0, endSec: 420, meanHz: 50 },
          { startSec: 420, endSec: 720, meanHz: 50 },
        ],
      },
      match: {
        ...base.match,
        segments: [
          {
            startSec: 0,
            endSec: 420,
            status: 'matched',
            reason: null,
            candidate: cand,
            shiftSec: null,
          },
          {
            startSec: 420,
            endSec: 720,
            status: 'matched',
            reason: null,
            candidate: {
              ...cand,
              startUtc: '2026-10-05T12:09:05Z',
              endUtc: '2026-10-05T12:14:00Z',
            },
            shiftSec: 120.1,
          },
        ],
      },
    });
    expect(deriveConfidence(a).edits).toBe('high');
    const v = templateVerdict({ analysis: a, analysedPrefixSec: null });
    expect(Verdict.safeParse(v).success).toBe(true);
    expect(v.headline).toContain('Break at 7:00; about 2 min missing if the time match holds.');
    expect(v.summary).toContain('so about 2 min is missing, if these matches are right');
    expect(v.findings.find((f) => f.topic === 'edits')!.statement).toContain(
      'jump out of step at 7:00 (86°; stands out at z 5.0, where 10 is needed)',
    );
    expect(v.findings.find((f) => f.topic === 'edits')!.statement).not.toContain('0 to 1');
    expect(v.findings.find((f) => f.topic === 'time')!.statement).toContain(
      '7:00 to 12:00 matches from 2026-10-05 12:09:01 UTC',
    );
    expect(v.findings.find((f) => f.topic === 'time')!.statement).not.toContain('gb_neso');
  });
});

describe('reconcileDraft', () => {
  const draft = (over: Partial<VerdictDraft> = {}): VerdictDraft => ({
    headline: 'Clear 50 Hz hum, no splices found',
    summary: 'The hum is steady.',
    findings: [
      { topic: 'grid', statement: 'Definitely 50 Hz.', confidence: 'high' },
      { topic: 'edits', statement: 'Certainly unedited.', confidence: 'high' },
    ],
    caveats: ['Extra caveat.'],
    ...over,
  });

  it('forces derived confidences and fills missing topics', () => {
    const ctx = { analysis: analysisFixture(), analysedPrefixSec: null };
    const v = reconcileDraft(draft(), ctx, 'm1');
    expect(v).not.toBeNull();
    expect(v!.findings.find((f) => f.topic === 'edits')!.confidence).toBe('medium');
    expect(v!.findings).toHaveLength(4);
    expect(v!.caveats.slice(0, 3)).toEqual([...FIXED_CAVEATS]);
    expect(v!.caveats).toContain('Extra caveat.');
    expect(v).toMatchObject({ source: 'llm', model: 'm1' });
  });

  it('keeps the summary and every finding statement from the fixed rules', () => {
    const ctx = { analysis: analysisFixture(), analysedPrefixSec: null };
    const v = reconcileDraft(draft(), ctx, 'm1')!;
    const fixed = templateVerdict(ctx);
    expect(v.headline).toBe('Clear 50 Hz hum, no splices found');
    expect(v.summary).toBe(fixed.summary);
    expect(v.findings.map((f) => f.statement)).toEqual(fixed.findings.map((f) => f.statement));
    expect(v.findings.map((f) => f.statement)).not.toContain('Certainly unedited.');
  });

  it('rejects drafts that contradict the grid or invent a match', () => {
    const ctx = { analysis: analysisFixture(), analysedPrefixSec: null };
    expect(reconcileDraft(draft({ headline: 'A 60 Hz recording' }), ctx, 'm')).toBeNull();
    expect(reconcileDraft(draft({ headline: 'Recorded on 5 October' }), ctx, 'm')).toBeNull();
    expect(
      reconcileDraft(
        draft({ headline: 'This is a 50 Hz grid' }),
        { analysis: noEnfFixture(), analysedPrefixSec: null },
        'm',
      ),
    ).toBeNull();
  });
});

describe('VerdictService', () => {
  const ctx = { analysis: analysisFixture(), analysedPrefixSec: null };
  const llm = (impl: Partial<LlmService>) =>
    ({ provider: 'ollama', ...impl }) as unknown as LlmService;

  it('uses the template when no model is configured', async () => {
    const svc = new VerdictService({ provider: null } as unknown as LlmService);
    expect((await svc.build(ctx)).verdict.source).toBe('template');
  });

  it('uses validated model wording', async () => {
    const reply = JSON.stringify({
      headline: '50 Hz hum, continuous',
      summary: 'Steady hum throughout.',
      findings: [{ topic: 'grid', statement: 'Mains hum at 50 Hz.', confidence: 'high' }],
      caveats: [],
    });
    const svc = new VerdictService(
      llm({
        completeJson: vi
          .fn()
          .mockResolvedValue({ text: `\`\`\`json\n${reply}\n\`\`\``, model: 'gpt-oss:120b' }),
      }),
    );
    const { verdict } = await svc.build(ctx);
    expect(verdict).toMatchObject({
      source: 'llm',
      model: 'gpt-oss:120b',
      headline: '50 Hz hum, continuous',
    });
    expect(Verdict.safeParse(verdict).success).toBe(true);
  });

  it('falls back on invalid JSON, schema failures and errors', async () => {
    for (const impl of [
      vi.fn().mockResolvedValue({ text: 'not json', model: 'x' }),
      vi.fn().mockResolvedValue({ text: '{"headline": ""}', model: 'x' }),
      vi.fn().mockRejectedValue(new Error('timeout')),
    ]) {
      const svc = new VerdictService(llm({ completeJson: impl }));
      expect((await svc.build(ctx)).verdict.source).toBe('template');
    }
  });
});

describe('formatClock', () => {
  it('formats seconds', () => {
    expect(formatClock(5)).toBe('0:05');
    expect(formatClock(125)).toBe('2:05');
    expect(formatClock(3725)).toBe('1:02:05');
  });
});

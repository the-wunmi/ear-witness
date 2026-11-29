import { Injectable, Logger } from '@nestjs/common';
import {
  clipAlignSec,
  segmentAlignSec,
  type Verdict,
  VerdictDraft,
  utcAtOffset,
} from '@ear-witness/contracts';
import { errorMessage } from '../common/errors';
import { LlmService } from '../connectors/llm.service';
import {
  deriveConfidence,
  FIXED_CAVEATS,
  reconcileDraft,
  templateVerdict,
  type VerdictContext,
} from './rules';

const SYSTEM_PROMPT = `You write the plain-language verdict for an Electrical Network Frequency (ENF) forensics report.
You receive structured measurements. They are authoritative: never invent numbers, times, places or claims.
Rules:
- Never overstate certainty. ENF identifies a power grid, not a location. Absence of hum is not evidence of fakery. Time matches are candidates, not proof.
- Use the confidence level given for each topic and phrase the statement to fit it.
- Plain English for a non-specialist; times as M:SS from the start of the recording; UTC for clock times.
- Reply with JSON only, no markdown, exactly this shape:
{"headline": string (<=160 chars), "summary": string (<=1500 chars, 2-5 sentences), "findings": [{"topic": "grid"|"edits"|"time"|"quality", "statement": string (<=600 chars), "confidence": "high"|"medium"|"low"|"none"}] (one per topic, all four topics), "caveats": [string] (<=5 extra caveats, each <=400 chars)}`;

@Injectable()
export class VerdictService {
  private readonly logger = new Logger(VerdictService.name);

  constructor(private readonly llm: LlmService) {}

  /** LLM wording when configured and consistent; deterministic template otherwise. */
  async build(ctx: VerdictContext): Promise<{ verdict: Verdict; note: string }> {
    const fallback = templateVerdict(ctx);
    if (!this.llm.provider) return { verdict: fallback, note: 'Summary written from fixed rules' };
    try {
      const reply = await this.llm.completeJson(SYSTEM_PROMPT, JSON.stringify(facts(ctx)));
      const draft = VerdictDraft.safeParse(parseJson(reply.text));
      if (!draft.success) {
        return {
          verdict: fallback,
          note: 'Summary written from fixed rules (the language model reply failed its checks)',
        };
      }
      const verdict = reconcileDraft(draft.data, ctx, reply.model);
      if (!verdict) {
        return {
          verdict: fallback,
          note: 'Summary written from fixed rules (the language model reply contradicted the measurements)',
        };
      }
      return {
        verdict,
        note: `Headline worded by ${reply.model}; summary, findings and confidence levels from fixed rules`,
      };
    } catch (err) {
      this.logger.warn(`LLM verdict failed, using template: ${errorMessage(err)}`);
      return {
        verdict: fallback,
        note: 'Summary written from fixed rules (the language model was unavailable)',
      };
    }
  }
}

/** Tolerates code fences or prose around the JSON object; undefined when there is none. */
function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** The only data the model sees: measurements, never the media. */
function facts(ctx: VerdictContext) {
  const a = ctx.analysis;
  return {
    confidenceByTopic: deriveConfidence(a),
    requiredCaveats: FIXED_CAVEATS,
    durationSec: a.quality.durationSec,
    analysedPrefixOnlySec: ctx.analysedPrefixSec,
    grid: {
      nominalHz: a.grid.nominalHz,
      requested: a.grid.requested,
      confidence: a.grid.confidence,
      candidates: a.grid.candidates.map((c) => ({
        nominalHz: c.nominalHz,
        combinedSnrDb: c.combinedSnrDb,
      })),
    },
    enf: { detected: a.enf.detected, noEnfReason: a.enf.noEnfReason, stats: a.enf.stats },
    quality: {
      rating: a.quality.rating,
      medianSnrDb: a.quality.medianSnrDb,
      validFrameRatio: a.quality.validFrameRatio,
      frameErrorHz: a.quality.frameErrorHz,
      warnings: a.quality.warnings.map((w) => w.message),
    },
    edits: {
      status: a.edits.status,
      discontinuities: a.edits.discontinuities.slice(0, 10),
    },
    time: {
      status: a.match.status,
      reason: a.match.reason,
      searched: a.match.searched.map((s) => ({ area: s.area, from: s.startUtc, to: s.endUtc })),
      topCandidates: a.match.candidates.slice(0, 3).map((c) => ({
        ...c,
        recordingStartUtc: utcAtOffset(c.startUtc, clipAlignSec(a), 0),
        recordingEndUtc: utcAtOffset(c.startUtc, clipAlignSec(a), a.input.durationSec),
      })),
      pieceByPiece: a.match.segments.map((g) => ({
        fromSec: g.startSec,
        toSec: g.endSec,
        status: g.status,
        pieceStartUtc:
          g.status === 'matched' && g.candidate
            ? utcAtOffset(g.candidate.startUtc, segmentAlignSec(a, g), g.startSec)
            : null,
        shiftFromContinuousPlaybackSec: g.shiftSec,
      })),
    },
  };
}

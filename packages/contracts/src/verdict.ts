import { z } from 'zod';

export const FindingTopic = z.enum(['grid', 'edits', 'time', 'quality']);
export type FindingTopic = z.infer<typeof FindingTopic>;

/** Qualitative confidence; derived from the engine numbers, never raised by the language model. */
export const ConfidenceLevel = z.enum(['high', 'medium', 'low', 'none']);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevel>;

export const Finding = z.object({
  topic: FindingTopic,
  statement: z.string().min(1).max(600),
  confidence: ConfidenceLevel,
});
export type Finding = z.infer<typeof Finding>;

/**
 * Plain-language verdict. The language model, when configured, only writes the wording;
 * the API checks it against this schema and forces each finding's confidence to the value
 * derived from the analysis. On any failure the deterministic template is used instead.
 */
export const Verdict = z.object({
  headline: z.string().min(1).max(160),
  summary: z.string().min(1).max(1500),
  findings: z.array(Finding).min(1).max(8),
  caveats: z.array(z.string().min(1).max(400)).max(8),
  source: z.enum(['llm', 'template']),
  model: z.string().nullable(),
});
export type Verdict = z.infer<typeof Verdict>;

/** The shape requested from the language model (source/model are filled in by the API). */
export const VerdictDraft = Verdict.omit({ source: true, model: true });
export type VerdictDraft = z.infer<typeof VerdictDraft>;

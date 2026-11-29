import { clipAlignSec, segmentAlignSec, utcAtOffset } from '@ear-witness/contracts';
import type {
  AnalyzeResult,
  ConfidenceLevel,
  Finding,
  FindingTopic,
  QualityRating,
  SegmentMatch,
  Verdict,
  VerdictDraft,
} from '@ear-witness/contracts';

export const FIXED_CAVEATS = [
  'ENF identifies a power grid, not a place within it: every location on the same grid shares one hum.',
  'Missing hum is not evidence of fakery: battery-powered devices, outdoor recording and heavy compression often remove it.',
  'Time matches are candidates ranked by similarity, not proof of when a recording was made.',
] as const;

export interface VerdictContext {
  analysis: AnalyzeResult;
  /** Set when the input was longer than MAX_DURATION_SEC and only a prefix was analysed. */
  analysedPrefixSec: number | null;
}

export type DerivedConfidence = Record<FindingTopic, ConfidenceLevel>;

const QUALITY_LEVEL: Record<QualityRating, ConfidenceLevel> = {
  good: 'high',
  fair: 'medium',
  poor: 'low',
  none: 'none',
};

const LEVEL_ORDER: ConfidenceLevel[] = ['none', 'low', 'medium', 'high'];
const minLevel = (a: ConfidenceLevel, b: ConfidenceLevel): ConfidenceLevel =>
  LEVEL_ORDER.indexOf(a) <= LEVEL_ORDER.indexOf(b) ? a : b;

/** Deterministic confidence per topic; the language model can never raise these. */
export function deriveConfidence(a: AnalyzeResult): DerivedConfidence {
  const grid: ConfidenceLevel =
    a.grid.nominalHz === null
      ? 'none'
      : a.grid.confidence >= 0.9
        ? 'high'
        : a.grid.confidence >= 0.7
          ? 'medium'
          : a.grid.confidence > 0
            ? 'low'
            : 'none';

  let edits: ConfidenceLevel = 'none';
  if (a.edits.status === 'suspected_edits') {
    const max = Math.max(0, ...a.edits.discontinuities.map((d) => d.confidence));
    // Pieces that match the reference at inconsistent times confirm the cut independently.
    edits = max >= 0.8 || measuredJumps(a).length > 0 ? 'high' : max >= 0.5 ? 'medium' : 'low';
  } else if (a.edits.status === 'no_edits_found') {
    edits = minLevel('medium', QUALITY_LEVEL[a.quality.rating] === 'high' ? 'medium' : 'low');
  }

  const m = a.match;
  const best = m.candidates[0];
  const time: ConfidenceLevel =
    m.status === 'matched'
      ? best && best.confidence >= 0.9
        ? 'high'
        : 'medium'
      : m.status === 'inconclusive'
        ? 'low'
        : 'none';

  return { grid, edits, time, quality: QUALITY_LEVEL[a.quality.rating] };
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(r).padStart(2, '0')}`;
}

/** "YYYY-MM-DD HH:MM:SS UTC", rounded to the nearest second. */
const utc = (iso: string) =>
  `${new Date(Math.round(Date.parse(iso) / 1000) * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

const GRID_REGIONS: Record<50 | 60, string> = {
  50: 'Europe, Africa, most of Asia and Australia',
  60: 'the Americas, parts of Japan, Taiwan, Korea, Saudi Arabia and the Philippines',
};

const NO_ENF_PHRASE: Record<string, string> = {
  no_hum: 'there is no measurable mains hum at 50 or 60 Hz or their harmonics',
  low_snr: 'a faint hum is present but too weak to track second by second',
  too_short: 'the recording is too short to analyse',
  not_mains_like: 'the tone present does not behave like mains electricity',
  silent_or_clipped: 'the audio is silent or heavily clipped',
};

const MATCH_REASON_PHRASE: Record<string, string> = {
  not_requested: 'time matching was not requested',
  no_enf: 'there is no usable hum trace to match',
  grid_unknown: 'the grid could not be determined',
  clip_too_short: 'the usable hum trace is too short to match reliably (under a minute)',
  no_reference_for_grid: 'this station holds no public reference data for that grid',
  no_reference_in_range:
    'the stored references do not cover the requested time window, or the window is shorter than the recording',
  weak_peak: 'no window stood out clearly from chance',
};

function gridFinding(a: AnalyzeResult): string {
  const hz = a.grid.nominalHz;
  if (hz === null) {
    return 'No mains hum strong enough to identify a power grid was found at 50 Hz, 60 Hz or their harmonics.';
  }
  const chosen = a.grid.candidates.find((c) => c.nominalHz === hz);
  const other = a.grid.candidates.find((c) => c.nominalHz !== hz);
  const forced = a.grid.requested !== 'auto' ? ' (grid set manually for this case)' : '';
  const snr =
    chosen && other
      ? ` Hum energy at ${hz} Hz and its harmonics is ${chosen.combinedSnrDb.toFixed(1)} dB above the noise floor, against ${other.combinedSnrDb.toFixed(1)} dB at ${other.nominalHz} Hz.`
      : '';
  return `The recording carries a ${hz} Hz mains hum${forced}, the grid frequency used in ${GRID_REGIONS[hz]}.${snr}`;
}

function editsFinding(a: AnalyzeResult): string {
  const e = a.edits;
  if (e.status === 'not_assessed') {
    return 'Edits were not assessed because there is no reliable hum trace to check for breaks.';
  }
  if (e.status === 'no_edits_found') {
    return `The hum trace runs continuously over ${formatClock(a.quality.durationSec)} with no abrupt frequency or phase jumps. That is consistent with an unedited recording but does not prove it.`;
  }
  const items = e.discontinuities.slice(0, 5).map((d) => {
    const kind =
      d.kind === 'frequency_jump'
        ? 'frequency jump'
        : d.kind === 'phase_jump'
          ? 'phase jump'
          : 'gap';
    return `${kind} at ${formatClock(d.timeSec)} (${Math.round(d.confidence * 100)}%)`;
  });
  const more = e.discontinuities.length > 5 ? ` and ${e.discontinuities.length - 5} more` : '';
  const n = e.discontinuities.length;
  return `${n} break${n === 1 ? '' : 's'} in the hum trace may mark splices: ${items.join(', ')}${more}.`;
}

/** Smallest timing jump between separately matched pieces that is clearly not clock drift. */
const MIN_JUMP_SEC = 2;

/** Matched pieces whose reference time jumps against continuous playback. */
export function measuredJumps(a: AnalyzeResult): SegmentMatch[] {
  return a.match.segments.filter(
    (g) => g.status === 'matched' && g.shiftSec !== null && Math.abs(g.shiftSec) >= MIN_JUMP_SEC,
  );
}

function jumpPhrase(shiftSec: number): string {
  const size = formatClock(Math.abs(shiftSec));
  return shiftSec > 0
    ? `${size} later than continuous playback would put it, so about ${size} appears to be missing`
    : `${size} earlier than continuous playback would put it, so about ${size} appears to be repeated or reordered`;
}

function segmentsPhrase(a: AnalyzeResult): string {
  const matched = a.match.segments.filter((g) => g.status === 'matched' && g.candidate);
  if (matched.length === 0) return '';
  const parts = matched.slice(0, 4).map((g) => {
    const align = segmentAlignSec(a, g);
    const from = utcAtOffset(g.candidate!.startUtc, align, g.startSec);
    const at = `${formatClock(g.startSec)}–${formatClock(g.endSec)} matches ${utc(from)}`;
    return g.shiftSec !== null && Math.abs(g.shiftSec) >= MIN_JUMP_SEC
      ? `${at}, ${jumpPhrase(g.shiftSec)}`
      : at;
  });
  return ` Matched piece by piece between the suspected splices: ${parts.join('; ')}.`;
}

function timeFinding(a: AnalyzeResult): string {
  const m = a.match;
  const best = m.candidates[0];
  if (m.status === 'matched' && best) {
    const whole = m.segments.length > 0 ? 'Taken as one piece, the best' : 'Best';
    const align = clipAlignSec(a);
    const from = utcAtOffset(best.startUtc, align, 0);
    const to = utcAtOffset(best.startUtc, align, a.input.durationSec);
    return `${whole} match against the ${best.area} reference (${best.source}): recording from ${utc(from)} to ${utc(to)}, correlation ${best.correlation.toFixed(2)}, ${best.zScore.toFixed(1)} standard deviations above other offsets.${segmentsPhrase(a)}`;
  }
  if (m.status === 'inconclusive') {
    const searched = m.searched.map((s) => s.area).join(', ') || 'stored';
    const peak = best
      ? ` The strongest window reached correlation ${best.correlation.toFixed(2)}.`
      : '';
    return `The ${searched} reference data was searched, but ${MATCH_REASON_PHRASE[m.reason ?? 'weak_peak']}.${peak}${segmentsPhrase(a)}`;
  }
  return `No time match: ${MATCH_REASON_PHRASE[m.reason ?? 'not_requested'] ?? 'matching was not attempted'}.`;
}

function qualityFinding(a: AnalyzeResult): string {
  const q = a.quality;
  if (q.rating === 'none') {
    return `No usable hum signal over ${formatClock(q.durationSec)} of audio.`;
  }
  const snr = q.medianSnrDb !== null ? `median SNR ${q.medianSnrDb.toFixed(1)} dB, ` : '';
  const err =
    q.frameErrorHz !== null ? `, about ±${q.frameErrorHz.toFixed(4)} Hz per second of trace` : '';
  return `Hum signal quality is ${q.rating}: ${snr}${Math.round(q.validFrameRatio * 100)}% of frames usable${err}.`;
}

function headlineFor(a: AnalyzeResult): string {
  if (!a.enf.detected) {
    if (a.grid.nominalHz !== null) {
      return `${a.grid.nominalHz} Hz hum present, but too weak to trace: no ENF evidence for edits or time`;
    }
    return 'No ENF detected: this recording carries no usable mains hum';
  }
  const parts = [`${a.grid.nominalHz} Hz grid hum`];
  const n = a.edits.discontinuities.length;
  if (a.edits.status === 'suspected_edits') {
    const jump = measuredJumps(a)[0];
    parts.push(
      `${n} possible splice${n === 1 ? '' : 's'}` +
        (jump
          ? ` (reference timing jumps ${jump.shiftSec! > 0 ? '+' : '−'}${formatClock(Math.abs(jump.shiftSec!))})`
          : ''),
    );
  } else if (a.edits.status === 'no_edits_found') parts.push('no splices found');
  const best = a.match.candidates[0];
  if (a.match.status === 'matched' && best)
    parts.push(`time match ${utc(utcAtOffset(best.startUtc, clipAlignSec(a), 0))}`);
  return parts.join(', ').slice(0, 160);
}

function summaryFor(a: AnalyzeResult, ctx: VerdictContext): string {
  const s: string[] = [];
  if (!a.enf.detected) {
    s.push(
      `No ENF trace could be extracted because ${NO_ENF_PHRASE[a.enf.noEnfReason ?? 'no_hum'] ?? 'the hum is unusable'}.`,
    );
    if (a.grid.nominalHz !== null) {
      s.push(
        `There is still enough energy at ${a.grid.nominalHz} Hz to suggest that grid, with limited confidence.`,
      );
    }
    s.push('This is common and says nothing about whether the recording is genuine.');
  } else {
    s.push(gridFinding(a).split('. ')[0]!.replace(/\.$/, '') + '.');
    if (a.edits.status === 'suspected_edits') {
      s.push(
        'The hum trace has breaks that are typical of cut-and-joined audio; listen around the marked times.',
      );
    } else {
      s.push('The hum trace shows no breaks of the kind that splicing leaves.');
    }
    const best = a.match.candidates[0];
    if (a.match.status === 'matched' && best) {
      s.push(
        `The trace lines up with public grid data for a recording starting ${utc(utcAtOffset(best.startUtc, clipAlignSec(a), 0))}, which is a candidate recording time, not proof.`,
      );
    } else if (a.match.status === 'inconclusive') {
      s.push('Public grid data was searched without a clear time match.');
    }
    const jump = measuredJumps(a)[0];
    if (jump) {
      s.push(
        `Matching each piece on its own, the audio after ${formatClock(jump.startSec)} lines up ${jumpPhrase(jump.shiftSec!)}.`,
      );
    }
  }
  if (ctx.analysedPrefixSec !== null) {
    s.push(`Only the first ${formatClock(ctx.analysedPrefixSec)} of the recording were analysed.`);
  }
  return s.join(' ').slice(0, 1500);
}

const FINDERS: Record<FindingTopic, (a: AnalyzeResult) => string> = {
  grid: gridFinding,
  edits: editsFinding,
  time: timeFinding,
  quality: qualityFinding,
};
const TOPICS: FindingTopic[] = ['grid', 'edits', 'time', 'quality'];

export function caveatsFor(ctx: VerdictContext): string[] {
  const out: string[] = [...FIXED_CAVEATS];
  if (ctx.analysedPrefixSec !== null) {
    out.push(
      `The recording exceeded the analysis limit; only the first ${formatClock(ctx.analysedPrefixSec)} were analysed.`,
    );
  }
  for (const w of ctx.analysis.quality.warnings) {
    if (out.length >= 8) break;
    out.push(w.message.slice(0, 400));
  }
  return out.slice(0, 8);
}

export function templateVerdict(ctx: VerdictContext): Verdict {
  const a = ctx.analysis;
  const conf = deriveConfidence(a);
  return {
    headline: headlineFor(a),
    summary: summaryFor(a, ctx),
    findings: TOPICS.map((topic) => ({
      topic,
      statement: FINDERS[topic](a).slice(0, 600),
      confidence: conf[topic],
    })),
    caveats: caveatsFor(ctx),
    source: 'template',
    model: null,
  };
}

/**
 * Accepts a language-model draft only if it is consistent with the numbers: confidences are
 * overwritten, every topic is present once, the fixed caveats are kept, and the headline may
 * not contradict the detected grid or claim a time match that does not exist.
 */
export function reconcileDraft(
  draft: VerdictDraft,
  ctx: VerdictContext,
  model: string,
): Verdict | null {
  const a = ctx.analysis;
  const conf = deriveConfidence(a);
  const hz = a.grid.nominalHz;
  if (hz !== null && new RegExp(`\\b${hz === 50 ? 60 : 50}\\s?Hz`, 'i').test(draft.headline))
    return null;
  if (hz === null && /\b(is|was|on) (a |the )?(50|60)\s?Hz\b/i.test(draft.headline)) return null;
  if (a.match.status !== 'matched' && /\b(matched|recorded) (at|on|to)\b/i.test(draft.headline)) {
    return null;
  }

  const findings: Finding[] = TOPICS.map((topic) => {
    const fromDraft = draft.findings.find((f) => f.topic === topic);
    return {
      topic,
      statement: (fromDraft?.statement ?? FINDERS[topic](a)).slice(0, 600),
      confidence: conf[topic],
    };
  });
  const caveats = [...caveatsFor(ctx).slice(0, FIXED_CAVEATS.length)];
  for (const c of draft.caveats) {
    if (caveats.length >= 8) break;
    if (!caveats.includes(c)) caveats.push(c);
  }
  return {
    headline: draft.headline,
    summary: draft.summary,
    findings,
    caveats,
    source: 'llm',
    model,
  };
}

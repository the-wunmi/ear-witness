import { clipAlignSec, GRID_REGIONS, segmentAlignSec, utcAtOffset } from '@ear-witness/contracts';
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
  'Mains hum shows a grid frequency, not a place: every location on one grid shares the same hum, and equipment or playback can carry another grid’s frequency.',
  'No hum is not a sign of tampering: battery-powered devices, outdoor recording and heavy compression often leave none.',
  'A time match is the best fit among the days searched, not proof of when a recording was made.',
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

const NO_ENF_PHRASE: Record<string, string> = {
  no_hum: 'there is no measurable mains hum at 50 or 60 Hz or their multiples',
  low_snr: 'there is faint hum, but too weak to follow second by second',
  too_short: 'the recording is too short to follow the hum',
  not_mains_like: 'the hum present does not move the way grid frequency does',
  silent_or_clipped: 'the audio is silent or heavily clipped',
};

const MATCH_REASON_PHRASE: Record<string, string> = {
  not_requested: 'timing was not requested',
  no_enf: 'there is no usable hum trace to time',
  grid_unknown: 'the grid frequency could not be told',
  clip_too_short:
    'less than a minute of clear hum could be read, and timing needs at least two minutes',
  no_reference_for_grid: 'Ear Witness holds no public grid record for that frequency',
  no_reference_in_range:
    'Ear Witness holds no grid record for the time searched, or the window given is shorter than the recording',
  weak_peak: 'no start time matched well enough to count',
};

function gridFinding(a: AnalyzeResult): string {
  const hz = a.grid.nominalHz;
  if (hz === null) {
    return 'No mains hum strong enough to name a grid frequency was found at 50 Hz, 60 Hz or their multiples.';
  }
  const chosen = a.grid.candidates.find((c) => c.nominalHz === hz);
  const other = a.grid.candidates.find((c) => c.nominalHz !== hz);
  const snr =
    chosen && other
      ? ` Hum at ${hz} Hz and its multiples is ${chosen.combinedSnrDb.toFixed(1)} dB above background noise, against ${other.combinedSnrDb.toFixed(1)} dB at ${other.nominalHz} Hz.`
      : '';
  if (a.grid.requested !== 'auto')
    return `The hum was traced at ${hz} Hz because the grid was set by hand; 50 against 60 Hz was not tested.${snr}`;
  return `The recording carries ${hz} Hz mains hum, the grid frequency used in ${GRID_REGIONS[hz]}.${snr}`;
}

function editsFinding(a: AnalyzeResult): string {
  const e = a.edits;
  if (e.status === 'not_assessed') {
    return 'Breaks were not checked because there is no reliable hum trace.';
  }
  if (e.status === 'no_edits_found') {
    return `The hum stays in step over ${formatClock(a.quality.durationSec)}, with no sudden jumps. That fits an unedited recording but does not prove it: a cut that keeps the hum in step, or falls where the hum is too faint to read, can be missed.`;
  }
  const items = e.discontinuities.slice(0, 5).map((d) => {
    const kind =
      d.kind === 'frequency_jump'
        ? 'frequency step'
        : d.kind === 'phase_jump'
          ? 'jump out of step'
          : 'fade-out';
    return `${kind} at ${formatClock(d.timeSec)} (score ${d.confidence.toFixed(2)})`;
  });
  const more = e.discontinuities.length > 5 ? ` and ${e.discontinuities.length - 5} more` : '';
  const n = e.discontinuities.length;
  return `${n} break${n === 1 ? '' : 's'} in the hum: ${items.join(', ')}${more}. Scores run from 0 to 1 and a break is reported from 0.5; they are not probabilities. Edits, pauses and dropouts all cause breaks.`;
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
    ? `${size} later than it would if the recording ran straight on, so on these matches about ${size} is missing`
    : `${size} earlier than it would if the recording ran straight on, so on these matches parts overlap or are out of order by about ${size}`;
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
  return ` Matched part by part between the breaks: ${parts.join('; ')}.`;
}

function timeFinding(a: AnalyzeResult): string {
  const m = a.match;
  const best = m.candidates[0];
  if (m.status === 'matched' && best) {
    const whole = m.segments.length > 0 ? 'Taken as one piece, the best' : 'The best';
    const align = clipAlignSec(a);
    const from = utcAtOffset(best.startUtc, align, 0);
    const to = utcAtOffset(best.startUtc, align, a.input.durationSec);
    return `${whole} match in the ${best.area} grid record (${best.source}) puts the recording at ${utc(from)} to ${utc(to)}: correlation ${best.correlation.toFixed(2)}, ${best.zScore.toFixed(1)} standard deviations above the other start times tried. It is the best fit among the days searched.${segmentsPhrase(a)}`;
  }
  if (m.status === 'inconclusive') {
    const searched = m.searched.map((s) => s.area).join(', ') || 'stored';
    const peak = best
      ? ` The best start time reached correlation ${best.correlation.toFixed(2)}.`
      : '';
    return `The ${searched} grid record was searched, but ${MATCH_REASON_PHRASE[m.reason ?? 'weak_peak']}.${peak}${segmentsPhrase(a)}`;
  }
  return `No time match: ${MATCH_REASON_PHRASE[m.reason ?? 'not_requested'] ?? 'matching was not attempted'}.`;
}

function qualityFinding(a: AnalyzeResult): string {
  const q = a.quality;
  if (q.rating === 'none') {
    return `No usable hum over ${formatClock(q.durationSec)} of audio.`;
  }
  const snr =
    q.medianSnrDb !== null
      ? `median reading ${q.medianSnrDb.toFixed(1)} dB above background noise, `
      : '';
  const err =
    q.frameErrorHz !== null
      ? `, estimated error of one reading about ±${q.frameErrorHz.toFixed(4)} Hz`
      : '';
  return `Hum quality is ${q.rating}: ${snr}${Math.floor(q.validFrameRatio * 100)}% of seconds readable${err}.`;
}

function headlineFor(a: AnalyzeResult): string {
  if (!a.enf.detected) {
    if (a.grid.nominalHz !== null) {
      return `${a.grid.nominalHz} Hz hum present, but too faint to follow: breaks and time cannot be checked`;
    }
    return 'No mains hum detected: breaks and time cannot be checked';
  }
  const parts = [`${a.grid.nominalHz} Hz hum`];
  const cuts = a.edits.discontinuities;
  if (a.edits.status === 'suspected_edits') {
    const first = formatClock(cuts[0]?.timeSec ?? 0);
    parts.push(
      cuts.length === 1 ? `1 break at ${first}` : `${cuts.length} breaks, first at ${first}`,
    );
    const jump = measuredJumps(a)[0];
    if (jump && jump.shiftSec! > 0) parts.push(`about ${formatClock(jump.shiftSec!)} missing`);
  } else if (a.edits.status === 'no_edits_found') parts.push('no break found');
  const best = a.match.candidates[0];
  if (a.match.status === 'matched' && best) {
    const days = a.match.searched.reduce(
      (n, s) =>
        n + Math.max(1, Math.round((Date.parse(s.endUtc) - Date.parse(s.startUtc)) / 86_400_000)),
      0,
    );
    parts.push(
      `best time fit ${utc(utcAtOffset(best.startUtc, clipAlignSec(a), 0))} (days searched: ${days})`,
    );
  }
  return parts.join('; ').slice(0, 160);
}

function summaryFor(a: AnalyzeResult, ctx: VerdictContext): string {
  const s: string[] = [];
  if (!a.enf.detected) {
    s.push(
      `No hum trace could be drawn because ${NO_ENF_PHRASE[a.enf.noEnfReason ?? 'no_hum'] ?? 'the hum is unusable'}.`,
    );
    if (a.grid.nominalHz !== null) {
      s.push(
        `There is still enough hum at ${a.grid.nominalHz} Hz to suggest that grid frequency, with limited confidence.`,
      );
    }
    s.push(
      'This is common, and on its own it says nothing about whether the recording is genuine.',
    );
  } else {
    s.push(gridFinding(a).split('. ')[0]!.replace(/\.$/, '') + '.');
    if (a.edits.status === 'suspected_edits') {
      s.push(
        'The hum breaks at the marked times. Edits, pauses and dropouts all cause this; listen around them.',
      );
    } else {
      s.push(
        'No break in the hum was found. A cut that keeps the hum in step, or falls inside a faint stretch, can still be missed.',
      );
    }
    const best = a.match.candidates[0];
    if (a.match.status === 'matched' && best) {
      s.push(
        `The hum best matches the public grid record for a start at ${utc(utcAtOffset(best.startUtc, clipAlignSec(a), 0))}. That is the best fit among the days searched, not proof of when it was recorded.`,
      );
    } else if (a.match.status === 'inconclusive') {
      s.push(
        'The public grid record was searched, but no start time matched well enough to count.',
      );
    }
    const jump = measuredJumps(a)[0];
    if (jump) {
      s.push(
        `Matching each part separately, the audio after ${formatClock(jump.startSec)} matches ${jumpPhrase(jump.shiftSec!)}.`,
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

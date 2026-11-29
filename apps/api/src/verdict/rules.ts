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

/** "2 min", "1 min 5 s", "45 s", "1 h 2 min": a length of time, never a clock reading. */
export function formatSpan(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return r ? `${m} min ${r} s` : `${m} min`;
  return `${r} s`;
}

/** "hour", "2 hours" or "45 min", to follow "the first". */
function firstSpan(sec: number): string {
  if (sec > 0 && sec % 3600 === 0) return sec === 3600 ? 'hour' : `${sec / 3600} hours`;
  return formatSpan(sec);
}

/** "13:20 UTC on 15 Oct 2026": a best-fit start, to the nearest minute. */
function minuteDay(iso: string): string {
  const d = new Date(Math.round(Date.parse(iso) / 60_000) * 60_000);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${d.toISOString().slice(11, 16)} UTC on ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Break thresholds, from the analysis when the engine published them. */
function breakBars(a: AnalyzeResult): { phaseZ: number; freqZ: number } {
  return { phaseZ: a.thresholds?.phaseZ ?? 10, freqZ: a.thresholds?.freqZ ?? 6 };
}

/** Every reported break is a fade-out: the hum could not be followed, not seen to jump. */
function fadesOnly(a: AnalyzeResult): boolean {
  const cuts = a.edits.discontinuities;
  return cuts.length > 0 && cuts.every((d) => d.kind === 'gap');
}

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
  grid_unknown: 'the grid frequency could not be named',
  clip_too_short:
    'less than a minute of clear hum could be read, and timing needs at least two minutes',
  no_reference_for_grid:
    'Ear Witness has no public second-by-second record for that grid frequency',
  no_reference_in_range:
    'Ear Witness holds no grid record for the time searched, or the window given is shorter than the recording',
  weak_peak:
    'no start time matched well enough to count; the recording may come from another grid or another day',
};

function gridFinding(a: AnalyzeResult): string {
  const hz = a.grid.nominalHz;
  if (hz === null) {
    return 'No power-line hum strong enough to name a grid frequency was found at 50 Hz, 60 Hz or their multiples.';
  }
  const chosen = a.grid.candidates.find((c) => c.nominalHz === hz);
  const other = a.grid.candidates.find((c) => c.nominalHz !== hz);
  const snr =
    chosen && other
      ? ` Hum at ${hz} Hz and its multiples is ${chosen.combinedSnrDb.toFixed(1)} dB above background noise, against ${other.combinedSnrDb.toFixed(1)} dB at ${other.nominalHz} Hz.`
      : '';
  if (a.grid.requested !== 'auto')
    return `The hum was traced at ${hz} Hz because the grid was set by hand; 50 against 60 Hz was not tested.${snr}`;
  return `The recording carries ${hz} Hz power-line hum, the grid frequency used in ${GRID_REGIONS[hz]}.${snr}`;
}

function editsFinding(a: AnalyzeResult): string {
  const e = a.edits;
  if (e.status === 'not_assessed') {
    return 'Breaks were not checked because there is no reliable hum trace.';
  }
  if (e.status === 'no_edits_found') {
    return `The hum stays in step over ${formatClock(a.quality.durationSec)}, with no sudden jumps. That fits an unedited recording but does not prove it: a cut that keeps the hum in step, or falls where the hum is too faint to read, can be missed.`;
  }
  const bars = breakBars(a);
  const items = e.discontinuities.slice(0, 5).map((d) => {
    const at = formatClock(d.timeSec);
    const z = (bar: number) =>
      d.zScore !== null ? `stands out at z ${d.zScore.toFixed(1)}, where ${bar} is needed` : '';
    if (d.kind === 'gap') return `hum too faint to read for ${formatSpan(d.gapSec ?? 0)} at ${at}`;
    if (d.phaseJumpRad !== null) {
      const deg = `${Math.round((Math.abs(d.phaseJumpRad) * 180) / Math.PI)}°`;
      const score = z(bars.phaseZ);
      return `jump out of step at ${at} (${deg}${score ? `; ${score}` : ''})`;
    }
    const mhz =
      d.magnitudeHz !== null ? `${(Math.abs(d.magnitudeHz) * 1000).toFixed(1)} mHz` : null;
    const score = z(bars.freqZ);
    const detail = [mhz, score].filter(Boolean).join('; ');
    return `frequency step at ${at}${detail ? ` (${detail})` : ''}`;
  });
  const more = e.discontinuities.length > 5 ? ` and ${e.discontinuities.length - 5} more` : '';
  const n = e.discontinuities.length;
  if (fadesOnly(a))
    return `The hum fades too far to read: ${items.join(', ')}${more}. A cut inside a fade would not show, so ${n === 1 ? 'that stretch' : 'those stretches'} cannot be checked. A fade on its own is not a sign of editing.`;
  return `${n} break${n === 1 ? '' : 's'} in the hum: ${items.join(', ')}${more}. An edit, a pause in recording or a dropout can each cause a break; the hum cannot say which.`;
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
  const size = formatSpan(Math.abs(shiftSec));
  return shiftSec > 0
    ? `${size} later than it would if the recording ran straight on, so about ${size} is missing, if these matches are right`
    : `${size} earlier than it would if the recording ran straight on. Either parts overlap or are out of order by about ${size}, or one of these matches is wrong`;
}

function segmentsPhrase(a: AnalyzeResult): string {
  const matched = a.match.segments.filter((g) => g.status === 'matched' && g.candidate);
  if (matched.length === 0) return '';
  const parts = matched.slice(0, 4).map((g) => {
    const align = segmentAlignSec(a, g);
    const from = utcAtOffset(g.candidate!.startUtc, align, g.startSec);
    const at = `${formatClock(g.startSec)} to ${formatClock(g.endSec)} matches from ${utc(from)}`;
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
    return `${whole} match in the ${best.area} grid record runs from ${utc(from)} to ${utc(to)}. It tracks the record at r ${best.correlation.toFixed(2)} and stands out from the other start times at z ${best.zScore.toFixed(1)}. It is the best fit among the days searched, not proof of when the recording was made.${segmentsPhrase(a)}`;
  }
  if (m.status === 'inconclusive') {
    const searched = m.searched.map((s) => s.area).join(', ') || 'stored';
    const peak = best ? ` The best start time reached r ${best.correlation.toFixed(2)}.` : '';
    return `The ${searched} grid record was searched, but ${MATCH_REASON_PHRASE[m.reason ?? 'weak_peak']}.${peak}${segmentsPhrase(a)}`;
  }
  const why = MATCH_REASON_PHRASE[m.reason ?? 'not_requested'] ?? 'timing was not attempted';
  return `Not timed: ${why}.`;
}

function qualityFinding(a: AnalyzeResult): string {
  const q = a.quality;
  if (q.rating === 'none') {
    return `No usable hum over ${formatClock(q.durationSec)} of audio.`;
  }
  const snr =
    q.medianSnrDb !== null
      ? `typical reading ${q.medianSnrDb.toFixed(1)} dB above background noise; `
      : '';
  const total = a.enf.timesSec.length;
  const usable = a.enf.freqHz.filter((v) => v !== null).length;
  const count = total
    ? `${usable} of ${total} one-second readings usable`
    : `${Math.floor(q.validFrameRatio * 100)}% of readings usable`;
  const err =
    q.frameErrorHz !== null
      ? `; estimated error of one reading about ${(q.frameErrorHz * 1000).toFixed(1)} mHz`
      : '';
  return `Hum quality is ${q.rating}: ${snr}${count}${err}.`;
}

/** Why no trace was drawn, as the opening of a headline, when the grid could still be named. */
const NAMED_NO_TRACE: Record<string, string> = {
  low_snr: 'hum present, but too faint to follow',
  too_short: 'hum present, but the recording is too short to follow it',
  not_mains_like: 'hum present, but it does not move like grid hum',
  no_hum: 'hum present, but too faint to follow',
  silent_or_clipped: 'hum present, but the audio is silent or clipped',
};

/** The same, when no grid frequency could be named. */
const UNNAMED_NO_TRACE: Record<string, string> = {
  no_hum: 'No measurable power-line hum: breaks and time cannot be checked',
  low_snr: 'Hum too faint to name a grid: breaks and time cannot be checked',
  too_short: 'Recording too short to follow the hum: breaks and time cannot be checked',
  not_mains_like: 'Hum does not move like grid hum: breaks and time cannot be checked',
  silent_or_clipped: 'Silent or clipped audio: nothing can be checked',
};

function noTraceHeadline(a: AnalyzeResult): string {
  const why = a.enf.noEnfReason ?? 'no_hum';
  const hz = a.grid.nominalHz;
  if (hz !== null)
    return `${hz} Hz ${NAMED_NO_TRACE[why] ?? NAMED_NO_TRACE.low_snr}: breaks and time cannot be checked`;
  const bar = a.thresholds?.gridMinCombinedSnrDb ?? 10;
  const both =
    a.grid.candidates.length > 1 && a.grid.candidates.every((c) => c.combinedSnrDb >= bar);
  if (why === 'not_mains_like' && both)
    return 'Hum near both 50 and 60 Hz; grid cannot be named, so breaks and time cannot be checked';
  return UNNAMED_NO_TRACE[why] ?? UNNAMED_NO_TRACE.no_hum!;
}

/** Joins headline sentences, dropping trailing ones rather than cutting a word in half. */
function fitHeadline(parts: string[], max = 160): string {
  let out = parts[0]!;
  for (const p of parts.slice(1)) {
    if (`${out} ${p}`.length > max) break;
    out = `${out} ${p}`;
  }
  return out.slice(0, max);
}

function headlineFor(a: AnalyzeResult): string {
  if (!a.enf.detected) return noTraceHeadline(a);
  const parts = [`${a.grid.nominalHz} Hz hum.`];
  const cuts = a.edits.discontinuities;
  if (a.edits.status === 'suspected_edits') {
    const first = formatClock(cuts[0]?.timeSec ?? 0);
    if (fadesOnly(a))
      parts.push(
        cuts.length === 1
          ? `Hum unreadable for ${formatSpan(cuts[0]!.gapSec ?? 0)} at ${first}.`
          : `Hum unreadable in ${cuts.length} stretches, first at ${first}.`,
      );
    else {
      const jump = measuredJumps(a)[0];
      const lost =
        jump && jump.shiftSec! > 0
          ? `; about ${formatSpan(jump.shiftSec!)} missing if the time match holds`
          : '';
      parts.push(
        cuts.length === 1
          ? `Break at ${first}${lost}.`
          : `${cuts.length} breaks, first at ${first}${lost}.`,
      );
    }
  } else if (a.edits.status === 'no_edits_found') parts.push('No break found.');
  const best = a.match.candidates[0];
  if (a.match.status === 'matched' && best) {
    const days = a.match.searched.reduce(
      (n, s) =>
        n + Math.max(1, Math.round((Date.parse(s.endUtc) - Date.parse(s.startUtc)) / 86_400_000)),
      0,
    );
    parts.push(
      `Best fit: started about ${minuteDay(utcAtOffset(best.startUtc, clipAlignSec(a), 0))} (${days} day${days === 1 ? '' : 's'} searched).`,
    );
  }
  return fitHeadline(parts);
}

function summaryFor(a: AnalyzeResult, ctx: VerdictContext): string {
  const s: string[] = [];
  if (!a.enf.detected) {
    s.push(
      `No hum trace could be drawn because ${NO_ENF_PHRASE[a.enf.noEnfReason ?? 'no_hum'] ?? 'the hum is unusable'}.`,
    );
    if (a.grid.nominalHz !== null) {
      s.push(
        `There is still enough hum at ${a.grid.nominalHz} Hz to suggest that grid frequency, with low confidence.`,
      );
    }
    s.push(
      'This is common, and on its own it says nothing about whether the recording is genuine.',
    );
  } else {
    s.push(gridFinding(a).split('. ')[0]!.replace(/\.$/, '') + '.');
    if (a.edits.status === 'suspected_edits' && fadesOnly(a)) {
      const at = a.edits.discontinuities.map((d) => formatClock(d.timeSec)).join(', ');
      s.push(
        `The hum fades too far to read at ${at}, so ${a.edits.discontinuities.length === 1 ? 'that stretch' : 'those stretches'} cannot be checked for cuts.`,
      );
    } else if (a.edits.status === 'suspected_edits') {
      s.push(
        'The hum breaks at the marked times. An edit, a pause or a dropout can each cause this, and the hum cannot say which; listen around them.',
      );
    } else {
      s.push(
        'No break in the hum was found. A cut can still be missed if it keeps the hum in step or falls in a stretch too faint to read.',
      );
    }
    const best = a.match.candidates[0];
    if (a.match.status === 'matched' && best) {
      s.push(
        `The hum best matches the public grid record for a start at ${utc(utcAtOffset(best.startUtc, clipAlignSec(a), 0))}. That is the best fit among the days searched, not proof of when it was recorded.`,
      );
    } else if (a.match.status === 'inconclusive') {
      s.push(
        'The public grid record was searched, but no start time matched well enough to count. The recording may come from another grid or another day.',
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
    s.push(`Only the first ${firstSpan(ctx.analysedPrefixSec)} of the recording was analysed.`);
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
      `The recording was longer than the analysis limit; only the first ${firstSpan(ctx.analysedPrefixSec)} was analysed.`,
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
 * Accepts a language-model headline only if it is consistent with the numbers: it may not
 * contradict the detected grid or claim a time match that does not exist. The summary and every
 * finding statement always come from the fixed rules, so no caveat can be worded away; the fixed
 * caveats are kept and any extra ones follow them.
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

  const findings: Finding[] = TOPICS.map((topic) => ({
    topic,
    statement: FINDERS[topic](a).slice(0, 600),
    confidence: conf[topic],
  }));
  const caveats = [...caveatsFor(ctx).slice(0, FIXED_CAVEATS.length)];
  for (const c of draft.caveats) {
    if (caveats.length >= 8) break;
    if (!caveats.includes(c)) caveats.push(c);
  }
  return {
    headline: draft.headline,
    summary: summaryFor(a, ctx),
    findings,
    caveats,
    source: 'llm',
    model,
  };
}

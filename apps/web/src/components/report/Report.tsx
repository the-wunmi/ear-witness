import {
  type AnalyzeResult,
  type CaseDetail,
  claimEntered,
  type ClaimPart,
  claimPlace,
  type ClaimPlaceInfo,
  type Discontinuity,
  type EngineThresholds,
  shortPlaceName,
} from '@ear-witness/contracts';
import { useState, type ReactNode } from 'react';
import { useReferenceSeries } from '../../api/queries';
import { MATCH_REASON } from '../../lib/copy';
import {
  cycleWords,
  fmtClock,
  fmtDate,
  fmtDb,
  fmtDegrees,
  fmtHz,
  fmtInt,
  fmtLength,
  fmtMilliHz,
  fmtMinute,
  fmtNum,
  fmtR,
  fmtTime,
  fmtZ,
  keepUnits,
  plural,
  PM,
} from '../../lib/format';
import {
  claimsSoFar,
  type Joint,
  offsetsTried,
  type Piece,
  searchedBrief,
  searchedSpan,
  stepDone,
  type Timing,
  timingOf,
  wholePlacement,
} from '../../lib/report';
import {
  cutMeasure,
  gridMargin,
  gridMeasure,
  stepMeasure,
  thresholdsOf,
  timeMeasure,
  weakestCut,
} from '../../lib/strength';
import { Appendix } from './Appendix';
import { ClockFigure, meanDifference, type Stretch } from './ClockFigure';
import { FileLine } from './Exhibit';
import { cutLabel, HumFigure } from './HumFigure';
import { Listen } from './Listen';
import { Recording, usePlayer } from './Recording';
import { OverlayFigure } from './OverlayFigure';
import { Findings, pendingRow, Readings, type Row, type RowClaim } from './Findings';
import { HeardBefore } from './HeardBefore';
import { ClaimLedger, gridBasis, HarmonicFigure } from './parts';
import { Progress } from './Progress';
import { numbered, ReportFrame, reportToc } from './ReportFrame';

const TIME_PAD_BEFORE = 120;
const TIME_PAD_AFTER = 90;

function cutKind(d: Discontinuity): string {
  return d.kind === 'phase_jump'
    ? 'Jumps out of step'
    : d.kind === 'frequency_jump'
      ? 'Frequency steps'
      : 'Hum fades out';
}

function cutSize(d: Discontinuity): string {
  if (d.phaseJumpRad !== null) return fmtDegrees(d.phaseJumpRad);
  if (d.magnitudeHz !== null) return fmtMilliHz(d.magnitudeHz, 1, true);
  return fmtLength(d.gapSec ?? 0);
}

/** "133°" or "118° to 141°". */
function range(values: number[], fmt: (v: number) => string): string {
  const lo = fmt(Math.min(...values));
  const hi = fmt(Math.max(...values));
  return lo === hi ? lo : `${lo} to ${hi}`;
}

/** Every reported break is a fade-out: the hum could not be followed, not seen to jump. */
function fadesOnly(cuts: Discontinuity[]): boolean {
  return cuts.length > 0 && cuts.every((c) => c.kind === 'gap');
}

/** "far more than" only where a break stands well clear of its threshold, so no adjective outruns z. */
function beyond(d: Discontinuity, t: EngineThresholds): string {
  const bar = d.phaseJumpRad !== null ? t.phaseZ : t.freqZ;
  return d.zScore !== null && d.zScore >= 2 * bar
    ? 'far more than its normal drift from one second to the next'
    : 'more than its normal drift from one second to the next would explain';
}

/** "Score (z; 10 needed)" when every break has the same bar, else plain "Score (z)". */
function zHeader(cuts: Discontinuity[], t: EngineThresholds): string {
  const bars = new Set(
    cuts
      .filter((c) => c.zScore !== null)
      .map((c) => (c.phaseJumpRad !== null ? t.phaseZ : t.freqZ)),
  );
  return bars.size === 1 ? `Score (z; ${fmtNum([...bars][0]!, 0)} needed)` : 'Score (z)';
}

/** What the hum does at the breaks, in one plain sentence. */
export function cutBasis(cuts: Discontinuity[], t: EngineThresholds): string {
  if (cuts.length === 1) {
    const d = cuts[0]!;
    if (d.phaseJumpRad !== null)
      return `The hum suddenly jumps out of step by ${cycleWords(d.phaseJumpRad)} (${fmtDegrees(d.phaseJumpRad)}), ${beyond(d, t)}.`;
    if (d.magnitudeHz !== null)
      return `The hum’s frequency suddenly steps ${fmtMilliHz(d.magnitudeHz, 1, true)}, ${beyond(d, t)}.`;
    return `The hum is too faint to follow for ${fmtLength(d.gapSec ?? 0)}. A cut inside that stretch would not show, but a fade on its own is not a sign of editing.`;
  }
  const phase = cuts.filter((c) => c.phaseJumpRad !== null);
  const freq = cuts.filter((c) => c.phaseJumpRad === null && c.magnitudeHz !== null);
  const gaps = cuts.length - phase.length - freq.length;
  const parts = [
    phase.length
      ? `${plural(phase.length, 'jump', 'jumps')} out of step (${range(
          phase.map((c) => c.phaseJumpRad!),
          fmtDegrees,
        )})`
      : null,
    freq.length
      ? `${plural(freq.length, 'frequency step')} (${range(
          freq.map((c) => Math.abs(c.magnitudeHz!)),
          (v) => fmtMilliHz(v, 0),
        )})`
      : null,
    gaps ? plural(gaps, 'fade-out') : null,
  ].filter(Boolean);
  const text = parts.join(' and ');
  const tail =
    phase.length + freq.length
      ? ', each more than the hum’s normal drift would explain'
      : ', where the hum is too faint to follow';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${tail}.`;
}

const JOINT_WORD: Record<Joint['kind'], string> = {
  continuous: 'continuous',
  missing: 'missing',
  repeated: 'repeated',
  reordered: 'out of order',
};

/** "2 min 00 s" when every gap is the same length to the second, else "1 min 58 s to 2 min 01 s". */
function eachGap(joints: Joint[]): string {
  return range(
    joints.map((j) => Math.abs(Math.round(j.shiftSec))),
    (v) => fmtLength(v),
  );
}

/** "2 min ± 2 s", with the ± set in the sans so it does not shrink between display numerals. */
function withPm(value: string, sec: number): ReactNode {
  return (
    <>
      {value}
      {'\u202f'}
      <span className="pm">±</span>
      {'\u202f'}
      {keepUnits(`${sec} s`)}
    </>
  );
}

/** "Ukraine" for a claimed place; "Great Britain" for "United Kingdom (Great Britain)". */
function placeName(code: string | null | undefined): { name: string; hz: number } | null {
  const p = claimPlace(code);
  if (!p) return null;
  return { name: shortPlaceName(p), hz: p.hz };
}

/** What a timed match in a grid record adds to a place that fits the frequency, if anything. */
function placeAndRecord(place: ClaimPlaceInfo | null, area: string | null): string {
  if (!place || !area) return '';
  if (place.area === area)
    return ` The hum also matches the ${area} grid record (section 4). Hum from another grid would not normally match it, but this is still a best fit, not proof.`;
  return ` The hum’s best time match is in the ${area} grid record, which does not cover ${shortPlaceName(place)} (section 4).`;
}

/**
 * The claim column once the verdict line has said the fact: only what the reader needs to weigh
 * the verdict, so the finding beside it is not restated.
 */
function placeClaim(c: RowClaim, hz: number, d: CaseDetail, area: string | null): RowClaim {
  if (!c || !('verdict' in c)) return c;
  const place = claimPlace(d.claim?.place);
  if (c.verdict === 'contradicts')
    return {
      ...c,
      reason: `The hum could instead come from a ${hz} Hz appliance near the microphone, or from playing the audio through ${hz} Hz equipment.`,
    };
  if (c.verdict === 'consistent')
    return {
      ...c,
      reason: `That does not prove it: any country on a ${hz} Hz grid, or ${hz} Hz equipment nearby, gives the same hum.${placeAndRecord(place, area)}`,
    };
  return c;
}

function uneditedClaim(c: RowClaim, cuts: Discontinuity[]): RowClaim {
  if (!c || !('verdict' in c)) return c;
  if (c.verdict === 'contradicts')
    return {
      ...c,
      reason: fadesOnly(cuts)
        ? 'Ear Witness counts a fade as a break, because a cut inside it would not show. The fade itself is not a sign of editing.'
        : `A recording made in one take does not usually break like ${cuts.length === 1 ? 'this' : 'these'}. An edit, a pause or a dropout can (section 2).`,
    };
  if (c.verdict === 'consistent')
    return {
      ...c,
      reason:
        'A cut can still be missed if it keeps the hum in step or falls in a stretch too faint to read.',
    };
  return c;
}

/** A later row on the unedited claim: the reason only, since the break row gave the verdict. */
function uneditedFollow(c: RowClaim, reason: string): RowClaim {
  return c && 'verdict' in c ? { follow: 'unedited', reason } : null;
}

function findingRows(
  d: CaseDetail,
  a: AnalyzeResult,
  timing: Timing | null,
  matchDone: boolean,
): Row[] {
  const t = thresholdsOf(a);
  const hz = a.grid.nominalHz!;
  const cuts = a.edits.discontinuities;
  const entered = claimEntered(d.claim);
  const { parts, pending } = claimsSoFar(d);
  const claimFor = (part: ClaimPart['part']): RowClaim => {
    if (!entered) return null;
    const hit = parts.find((p) => p.part === part);
    if (hit) return hit;
    if (pending.includes(part)) return { pending: part };
    return { notClaimed: part };
  };
  const against = (c: RowClaim) => !!c && 'verdict' in c && c.verdict === 'contradicts';
  const largest = a.edits.largestPhaseStep;

  const place = claimFor('place');
  const unedited = claimFor('unedited');
  const byHand = a.grid.requested !== 'auto';
  const rows: Row[] = [
    {
      id: 'grid',
      q: 'Which grid?',
      value: byHand ? `${hz} Hz (set by hand)` : `${hz} Hz`,
      measure: gridMeasure(a.grid, t),
      basis: gridBasis(a.grid, t),
      claim: placeClaim(place, hz, d, matchDone && timing ? timing.first.cand.area : null),
      alarm: against(place),
    },
    cuts.length
      ? {
          id: 'cut',
          q: 'Does the hum break?',
          value: fadesOnly(cuts)
            ? cuts.length === 1
              ? `Not readable for ${fmtLength(cuts[0]!.gapSec ?? 0)}, at ${fmtClock(cuts[0]!.timeSec)}`
              : `Not readable in ${plural(cuts.length, 'stretch', 'stretches')}`
            : cuts.length === 1
              ? `Yes, at ${fmtClock(cuts[0]!.timeSec)}`
              : `Yes, ${plural(cuts.length, 'time')}`,
          sub: cuts.length > 1 ? `first at ${fmtClock(cuts[0]!.timeSec)}` : undefined,
          measure: cuts.length === 1 ? cutMeasure(cuts[0]!, t) : weakestCut(cuts, t),
          basis: cutBasis(cuts, t),
          claim: uneditedClaim(unedited, cuts),
          alarm: !fadesOnly(cuts) || against(unedited),
        }
      : {
          id: 'cut',
          q: 'Does the hum break?',
          value: 'No break found',
          measure: largest ? stepMeasure(largest, t) : null,
          basis: largest
            ? `The hum stays in step. Its largest jump, at ${fmtClock(largest.timeSec)}, is too small to count as a break.`
            : 'The hum stays in step all the way through.',
          claim: uneditedClaim(unedited, cuts),
          alarm: against(unedited),
        },
  ];

  if (cuts.length) {
    const spliced = !!timing && timing.joints.length > 0;
    if (!matchDone) rows.push(pendingRow('missing', 'Is any time missing?'));
    else if (spliced && timing) {
      const missing = timing.joints.filter((j) => j.kind === 'missing');
      const res = timing.resolutionSec;
      const total = timing.missingSec ?? 0;
      const day = fmtDate(timing.recordingStartUtc);
      rows.push({
        id: 'missing',
        q: 'Is any time missing?',
        value: missing.length
          ? withPm(fmtLength(total), 2 * res * missing.length)
          : 'Nothing missing',
        sub: missing.length
          ? missing.length === 1
            ? `missing at ${fmtClock(missing[0]!.atSec)}, if the ${day} match is right`
            : `missing in ${missing.length} gaps of ${eachGap(missing)}, if the ${day} match is right`
          : undefined,
        measure: timing.weakest?.measure ?? null,
        basis: missing.length
          ? undefined
          : 'Each part follows straight on from the one before it in the grid record.',
        claim: uneditedFollow(
          unedited,
          missing.length
            ? `If that match is right, ${missing.length === 1 ? 'this time was' : 'these times were'} not recorded or ${missing.length === 1 ? 'was' : 'were'} cut out.`
            : 'No time is missing between the parts.',
        ),
        alarm: missing.length > 0,
      });
      const back = timing.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered');
      if (back.length) {
        rows.push({
          id: 'repeated',
          q: 'Do any parts overlap in time?',
          value:
            timing.repeatedJoints > 0
              ? `Yes, at ${plural(timing.repeatedJoints, 'join')}`
              : `Out of order at ${plural(timing.reorderedJoints, 'join')}`,
          sub: `each jumps back ${eachGap(back)}`,
          measure: timing.weakest?.measure ?? null,
          basis:
            timing.repeatedJoints > 0
              ? 'On these matches, a later part falls on clock time an earlier part already covers. Audio may be repeated or joined in from another recording, or one of the part matches may be wrong. The hum cannot say which.'
              : 'On these matches, later parts fall earlier in the grid record than the parts before them, as when audio is put out of order, or one of the part matches is wrong.',
          claim: uneditedFollow(
            unedited,
            'A recording made in one go would not do this, unless one of these matches is wrong.',
          ),
          alarm: true,
        });
      }
    } else {
      rows.push({
        id: 'missing',
        q: 'Is any time missing?',
        quiet: true,
        value: 'Cannot tell',
        basis: timing
          ? 'The parts either side of the break could not each be matched to the grid record.'
          : MATCH_REASON[a.match.reason ?? 'weak_peak'],
        claim: uneditedFollow(unedited, 'The gap at the break could not be measured.'),
      });
    }
  }

  const time = claimFor('time');
  const timeClaimed = !!time && !('notClaimed' in time);
  if (!matchDone) rows.push(pendingRow('when', 'When was it recorded?', time));
  else if (timing) {
    const best = timing.first.cand;
    const back = timing.joints.some((j) => j.kind === 'repeated' || j.kind === 'reordered');
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: `About ${fmtMinute(timing.recordingStartUtc)}`,
      sub: back
        ? `where part 1 starts, best fit, ${fmtDate(timing.recordingStartUtc)}; each part has its own time (section 3)`
        : `best fit, ${fmtDate(timing.recordingStartUtc)}, ${searchedBrief(d, a)}`,
      measure: timeMeasure(best, t),
      basis: `Ear Witness tried ${fmtInt(offsetsTried(a))} start times in the ${best.area} grid record. This one fitted ${timing.pieces.length ? 'the first part of the recording' : 'the recording'} best. It is a best fit among the times tried, not proof of when it was recorded.`,
      claim: time,
      alarm: against(time),
    });
  } else if (timeClaimed || a.match.reason !== 'no_reference_for_grid') {
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      quiet: true,
      value: 'Cannot tell',
      basis: MATCH_REASON[a.match.reason ?? 'weak_peak'],
      claim: time,
      alarm: against(time),
    });
  }
  return rows;
}

/** The evidence sections a report has rows for, numbered in order. */
function sectionsOf(rows: Row[]) {
  return numbered(rows.map((r) => (r.id === 'repeated' ? 'missing' : r.id)));
}

/** Where each frequency is the usual mains supply, for the verdict's one line on the grid. */
const USED_IN: Record<number, string> = {
  50: 'the mains frequency in most of Europe, Africa, Asia and Oceania',
  60: 'the mains frequency in most of the Americas',
};

/** Said once at the top of every report, so a reader arriving from a shared link knows the hum. */
const WHAT_HUM_IS =
  'Recordings made near mains power pick up a faint hum from the electricity grid.';

/**
 * The report's verdict: the sentence that matters most becomes the headline, alarms first, and
 * the deck says what the hum is, what the headline does and does not mean, then the rest. Only
 * what the hum shows on its own goes in the headline; a gap rests on a match in the grid record,
 * so it is stated with that condition in the deck.
 */
function verdictOf(
  d: CaseDetail,
  a: AnalyzeResult,
  timing: Timing | null,
  matchDone: boolean,
): { headline: ReactNode; deck: ReactNode } {
  const cuts = a.edits.discontinuities;
  const hz = a.grid.nominalHz!;
  const placeBad = claimsSoFar(d).parts.some(
    (p) => p.part === 'place' && p.verdict === 'contradicts',
  );
  const claimed = placeName(d.claim?.place);
  const missing = timing?.joints.filter((j) => j.kind === 'missing') ?? [];
  const back = timing?.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered') ?? [];
  const total = timing?.missingSec ?? 0;
  /** gloss: what the sentence means, said straight after it when it leads. */
  const sentences: Array<{ text: ReactNode; alarm: boolean; gloss?: string; inDeck?: string }> = [];

  if (!cuts.length)
    sentences.push({
      text: 'No break was found in the power-line hum.',
      alarm: false,
      inDeck: 'No break was found in the hum.',
    });
  else if (fadesOnly(cuts))
    sentences.push({
      text: keepUnits(
        cuts.length === 1
          ? `The power-line hum fades too far to follow for ${fmtLength(cuts[0]!.gapSec ?? 0)} at ${fmtClock(cuts[0]!.timeSec)}.`
          : `The power-line hum fades too far to follow ${cuts.length} times, first at ${fmtClock(cuts[0]!.timeSec)}.`,
      ),
      alarm: false,
      gloss: 'A cut inside a fade would not show, but a fade on its own is not a sign of editing.',
    });
  else
    sentences.push({
      text: keepUnits(
        cuts.length === 1
          ? `The power-line hum in this recording jumps at ${fmtClock(cuts[0]!.timeSec)}.`
          : `The power-line hum in this recording jumps ${cuts.length} times, first at ${fmtClock(cuts[0]!.timeSec)}.`,
      ),
      alarm: true,
      gloss: `A jump like ${cuts.length === 1 ? 'this' : 'these'} is what a cut, a pause or a dropout leaves, and the hum cannot tell which.`,
    });

  sentences.push(
    a.grid.requested !== 'auto'
      ? {
          text: `The grid was set by hand to ${hz}\u00a0Hz, so Ear Witness did not test 50 against 60\u00a0Hz.`,
          alarm: false,
        }
      : placeBad && claimed
        ? {
            text: `The power-line hum is at ${hz}\u00a0Hz, but ${claimed.name}’s grid runs at ${claimed.hz}\u00a0Hz.`,
            alarm: true,
            gloss: `That points away from ${claimed.name}, but does not rule it out: ${hz}\u00a0Hz equipment nearby, or playback through it, leaves the same hum.`,
          }
        : { text: `The hum runs at ${hz}\u00a0Hz, ${USED_IN[hz]}.`, alarm: false },
  );

  let when = 'Timing against the grid record is still running.';
  if (matchDone) {
    const lost =
      missing.length === 1
        ? `${fmtLength(total)} ${total === 1 ? 'is' : 'are'} missing at ${fmtClock(missing[0]!.atSec)}`
        : missing.length > 1
          ? `${fmtLength(total)} are missing across ${missing.length} gaps`
          : '';
    const start = timing ? fmtMinute(timing.recordingStartUtc) : '';
    if (timing && back.length)
      when = `Matched part by part against the ${timing.first.cand.area} grid record, the first part fits best from about ${start} on ${fmtDate(timing.recordingStartUtc)}. If those matches are right, some parts overlap in time${lost ? `, and ${lost}` : ''}.`;
    else if (timing)
      when = `Compared with the ${timing.first.cand.area} grid record, the hum fits best with a start at about ${start} on ${fmtDate(timing.recordingStartUtc)}, ${searchedBrief(d, a)}. That is a best fit, not proof of the time.${
        lost ? ` If it is right, ${lost}.` : ''
      }`;
    else if (a.match.reason === 'no_reference_for_grid' && hz === 60)
      when =
        'Ear Witness has no public second-by-second record for any 60\u00a0Hz grid, so it cannot time the recording.';
    else when = `The recording could not be timed. ${MATCH_REASON[a.match.reason ?? 'weak_peak']}`;
  }
  sentences.push({ text: keepUnits(when), alarm: false });

  const lead = sentences.find((x) => x.alarm) ?? sentences[0]!;
  const rest: Array<{ text: ReactNode; alarm: boolean }> = [
    { text: WHAT_HUM_IS, alarm: false },
    ...(lead.gloss ? [{ text: keepUnits(lead.gloss), alarm: false }] : []),
    ...sentences
      .filter((x) => x !== lead)
      .map((x) => ({ text: x.inDeck ?? x.text, alarm: x.alarm })),
  ];
  return {
    headline: lead.alarm ? <span className="alarm">{lead.text}</span> : lead.text,
    deck: rest.map((x, i) => (
      <span key={i} className={x.alarm ? 'alarm' : undefined}>
        {i > 0 ? ' ' : ''}
        {x.text}
      </span>
    )),
  };
}

function figOneCaption(a: AnalyzeResult, frameSnrDb: number): ReactNode {
  const cuts = a.edits.discontinuities;
  const first = cuts[0];
  const ys = a.enf.freqHz.filter((v): v is number => v !== null);
  const st = a.enf.stats;
  const faint = ys.length < a.enf.timesSec.length;
  return (
    <>
      <b>Fig. 1.</b> The hum&rsquo;s frequency, read once a second.{' '}
      {keepUnits(
        `It drifts between ${fmtHz(Math.min(...ys), 3)} and ${fmtHz(Math.max(...ys), 3)}.`,
      )}{' '}
      {first && cuts.length === 1
        ? `The red line marks the ${first.kind === 'gap' ? 'fade-out' : 'break'} at ${fmtClock(first.timeSec)}. `
        : cuts.length > 1
          ? `Red lines mark the ${cuts.length} breaks. `
          : ''}
      {faint ? 'Ticks under the axis mark seconds where the hum was too faint to read. ' : ''}
      {keepUnits(
        `(${plural(ys.length, 'reading')}, each from ${fmtInt(a.params.frameSec)} s of audio${
          st
            ? `; typical hum ${fmtDb(st.medianSnrDb)} above background noise; readings under ${fmtDb(frameSnrDb)} are skipped`
            : ''
        }.)`,
      )}
    </>
  );
}

/**
 * The head of a finished report, its verdict, Fig. 1 and findings, for showing away from the
 * report itself; section links lead back to it.
 */
export function Excerpt({ d }: { d: CaseDetail }) {
  const a = d.analysis;
  const [cursor, setCursor] = useState<number | null>(null);
  if (!a || !a.enf.detected || d.status !== 'completed') return null;
  const timing = timingOf(a);
  const cuts = a.edits.discontinuities;
  const v = verdictOf(d, a, timing, true);
  const rows = findingRows(d, a, timing, true);
  const numbers = new Map(sectionsOf(rows).map((x) => [x.id, x.no]));
  return (
    <>
      <p className="headline headline--excerpt">{v.headline}</p>
      <p className="deck">{v.deck}</p>
      <figure className="figure">
        <HumFigure
          a={a}
          cuts={cuts.map((c) => ({
            timeSec: c.timeSec,
            label: cutLabel(c.timeSec, c.phaseJumpRad, c.magnitudeHz),
          }))}
          cursor={cursor}
          onCursor={setCursor}
          frameSnrDb={thresholdsOf(a).frameSnrDb}
        />
        <figcaption className="caption">{figOneCaption(a, thresholdsOf(a).frameSnrDb)}</figcaption>
      </figure>
      <Findings
        rows={rows}
        numbers={numbers}
        withClaim={claimEntered(d.claim)}
        caption="Findings of the example report"
        base={`/cases/${d.slug}`}
      />
    </>
  );
}

export function Report({ d }: { d: CaseDetail }) {
  const a = d.analysis;
  const complete = d.status === 'completed';
  const analysed = !!a && stepDone(d, 'analyze');
  const matchDone = !!a && stepDone(d, 'match');
  const t = thresholdsOf(a);
  const timing = a && matchDone ? timingOf(a) : null;
  const [cursor, setCursor] = useState<number | null>(null);
  const [clock, setClock] = useState<number | null>(null);
  const player = usePlayer(d.slug, setCursor);
  const moveCursor = (sec: number | null) => {
    setCursor(sec);
    if (sec !== null) player.seek(sec);
  };
  const seekTo = (sec: number) => player.seek(sec);
  const ignoreHover = () => undefined;

  const stretches: Stretch[] = timing
    ? timing.pieces.length
      ? timing.pieces.map((p, i) => ({
          label: `part ${i + 1}, ${fmtClock(p.startSec)} to ${fmtClock(p.endSec)} ↔ ${fmtTime(p.startUtc)}`,
          short: `part ${i + 1}`,
          p,
        }))
      : [
          {
            label: `0:00 to ${fmtClock(timing.first.endSec)} ↔ ${fmtTime(timing.first.startUtc)}`,
            short: `from ${fmtTime(timing.first.startUtc)}`,
            p: timing.first,
          },
        ]
    : [];
  const spanFrom = stretches.length
    ? Math.min(...stretches.map((s) => Date.parse(s.p.startUtc))) - TIME_PAD_BEFORE * 1000
    : null;
  const spanTo = stretches.length
    ? Math.max(
        ...stretches.map((s) => Date.parse(s.p.startUtc) + (s.p.endSec - s.p.startSec) * 1000),
      ) +
      TIME_PAD_AFTER * 1000
    : null;
  const series = useReferenceSeries(
    timing?.first.cand.source ?? null,
    spanFrom === null ? null : new Date(spanFrom).toISOString(),
    spanTo === null || spanFrom === null
      ? null
      : new Date(Math.min(spanTo, spanFrom + 3 * 3600_000)).toISOString(),
  );

  if (!a || !analysed || !a.enf.detected) {
    return <Progress d={d} />;
  }

  const cuts = a.edits.discontinuities;
  const hz = a.grid.nominalHz!;
  const searched = a.match.searched[0] ?? null;
  const whole = wholePlacement(a);
  const pieces: Piece[] = timing?.pieces ?? [];
  const spliced = !!timing && timing.joints.length > 0;
  const mean = series.data && stretches.length ? meanDifference(a, stretches, series.data) : null;
  const rows = findingRows(d, a, timing, matchDone);
  const sections = sectionsOf(rows);
  const numbers = new Map(sections.map((x) => [x.id, x.no]));
  const missingJoints = timing?.joints.filter((j) => j.kind === 'missing') ?? [];
  const backJoints =
    timing?.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered') ?? [];
  const verdict = verdictOf(d, a, timing, matchDone);
  const sigma = a.quality.frameErrorHz;
  const firstCut = cuts[0];

  const jump = (sec: number) => {
    moveCursor(sec);
    document.getElementById('fig-1')?.scrollIntoView({ block: 'start' });
  };

  const agreement =
    mean !== null && sigma ? (
      <>
        {' '}
        The two lines differ by {fmtMilliHz(mean)} (thousandths of a hertz) on average,{' '}
        {Math.abs(mean - sigma) <= sigma * 0.5
          ? 'in line with'
          : mean > sigma
            ? 'well above'
            : 'well below'}{' '}
        the {fmtMilliHz(sigma)} error estimated for one reading from the hum&rsquo;s strength.
      </>
    ) : null;

  return (
    <ReportFrame
      d={d}
      toc={reportToc(complete, sections, !!d.related?.length)}
      actions={complete}
      headline={verdict.headline}
      deck={verdict.deck}
      ledger={<ClaimLedger d={d} />}
    >
      {!complete && <Progress d={d} inline />}
      <FileLine d={d} />

      {d.media && <Recording player={player} durationSec={a.input.durationSec} />}

      <figure className="figure figure--lead" id="fig-1">
        <HumFigure
          a={a}
          cuts={cuts.map((c) => ({
            timeSec: c.timeSec,
            label: cutLabel(c.timeSec, c.phaseJumpRad, c.magnitudeHz),
          }))}
          cursor={cursor}
          onCursor={player.playing ? ignoreHover : setCursor}
          onSeek={seekTo}
          frameSnrDb={t.frameSnrDb}
        />
        <figcaption className="caption">
          {figOneCaption(a, t.frameSnrDb)}
          {firstCut && complete && (
            <span className="caption__listen">
              <Listen
                slug={d.slug}
                fromSec={Math.max(0, firstCut.timeSec - 5)}
                toSec={Math.min(a.input.durationSec, firstCut.timeSec + 5)}
              />
            </span>
          )}
        </figcaption>
      </figure>

      <section id="findings" className="division division--first" aria-labelledby="findings-h">
        <h2 id="findings-h" className="division__h">
          Findings
        </h2>
        <Findings rows={rows} numbers={numbers} withClaim={claimEntered(d.claim)} />
        {complete && <Readings rows={rows} />}
      </section>

      <section id="evidence" className="division" aria-labelledby="evidence-h">
        <h2 id="evidence-h" className="division__h">
          Evidence
        </h2>

        <section id="grid" className="sub" aria-labelledby="grid-h">
          <h3 id="grid-h" className="sub__h">
            <span className="sub__no">{numbers.get('grid')}</span>Which grid?
          </h3>
          <div className="prose">
            {a.grid.requested !== 'auto' ? (
              <p>
                The grid was set by hand to {hz}&nbsp;Hz, so Ear Witness traced the hum there and
                did not test 50 against 60&nbsp;Hz. Fig. 2 shows how strong the hum is at each.
              </p>
            ) : (
              <p>
                {keepUnits(
                  `At ${hz} Hz the hum rises ${fmtDb(gridMargin(a.grid).winner)} above the background noise. At ${hz === 50 ? 60 : 50} Hz it reaches ${fmtDb(gridMargin(a.grid).loser)}${gridMargin(a.grid).loser < t.gridMinCombinedSnrDb ? ', too little to count' : ''}.`,
                )}
                {!d.claim?.place &&
                  ` One grid can cover many countries, and ${hz}\u00a0Hz equipment or playback would leave the same hum, so this gives a frequency, not a place.`}
              </p>
            )}
          </div>
          <HarmonicFigure g={a.grid} t={t} id="fig-2" />
        </section>

        <section id="cut" className="sub" aria-labelledby="cut-h">
          <h3 id="cut-h" className="sub__h">
            <span className="sub__no">{numbers.get('cut')}</span>Does the hum break?
          </h3>
          {cuts.length ? (
            <>
              <div className="prose">
                {fadesOnly(cuts) ? (
                  <p>
                    Mains hum is a wave whose frequency drifts only slowly, so a cut usually shows
                    as a jump. Here the hum fades too far to read{' '}
                    {cuts.length === 1 ? `at ${fmtClock(cuts[0]!.timeSec)}` : 'in places'}, and
                    across a fade a cut would not show. A fade on its own is not a sign of editing:
                    loud speech or music, an appliance switching off, or a moved microphone can all
                    cause one.
                  </p>
                ) : (
                  <p>
                    Mains hum is a wave whose frequency drifts only slowly, so in a recording made
                    in one go it stays in step from one second to the next. A join or a restart
                    usually knocks it out of step. Here that happens{' '}
                    {cuts.length === 1
                      ? `once, at ${fmtClock(cuts[0]!.timeSec)}.`
                      : `${cuts.length} times.`}{' '}
                    Edits, pauses, dropouts and phone or internet calls can all cause it, and the
                    hum cannot tell which. A break does not mean anything was hidden.
                  </p>
                )}
              </div>
              <div className="scroller" role="region" aria-label="Breaks" tabIndex={0}>
                <table className="table stack">
                  <thead>
                    <tr>
                      <th scope="col">Into the recording</th>
                      <th scope="col">What happens</th>
                      <th scope="col" className="num">
                        Size
                      </th>
                      <th scope="col" className="num">
                        {zHeader(cuts, t)}
                      </th>
                      <th scope="col">Listen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cuts.map((c) => (
                      <tr key={c.timeSec}>
                        <td data-label="Into the recording" className="nowrap">
                          <button
                            type="button"
                            className="linkbtn num"
                            aria-label={`Show ${fmtClock(c.timeSec)} on Fig. 1`}
                            onClick={() => jump(c.timeSec)}
                          >
                            {fmtClock(c.timeSec)}
                          </button>
                        </td>
                        <td data-label="What happens">{cutKind(c)}</td>
                        <td data-label="Size" className="num">
                          {cutSize(c)}
                        </td>
                        <td data-label="Score (z)" className="num">
                          {c.zScore === null ? 'not scored' : fmtZ(c.zScore)}
                        </td>
                        <td data-label="Listen">
                          <Listen
                            slug={d.slug}
                            fromSec={Math.max(0, c.timeSec - 5)}
                            toSec={Math.min(a.input.durationSec, c.timeSec + 5)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="prose">
              <p>
                Mains hum is a wave whose frequency drifts only slowly, so in a recording made in
                one go it stays in step from one second to the next. Here it stays in step all the
                way through. That fits a recording made in one go, but does not prove it (see
                Limits).
              </p>
            </div>
          )}
        </section>

        {numbers.has('missing') && (
          <section id="missing" className="sub" aria-labelledby="missing-h">
            <h3 id="missing-h" className="sub__h">
              <span className="sub__no">{numbers.get('missing')}</span>Is any time missing?
            </h3>
            {!matchDone ? (
              <div className="prose">
                <p className="muted">Measured once timing against the grid record finishes.</p>
              </div>
            ) : spliced && timing ? (
              <>
                <div className="prose">
                  <p>
                    {pieces.length === 2
                      ? `Ear Witness matched the part before the break and the part after it to the ${timing.first.cand.area} grid record separately.`
                      : `Ear Witness matched each of the ${pieces.length} parts between the breaks to the ${timing.first.cand.area} grid record separately.`}{' '}
                    {missingJoints.length === 1 && pieces.length === 2
                      ? keepUnits(
                          `If the recording ran straight on, part 2 would line up with the grid record at ${fmtTime(new Date(Date.parse(pieces[1]!.startUtc) - missingJoints[0]!.shiftSec * 1000).toISOString())}. It lines up at ${fmtTime(pieces[1]!.startUtc)}, so ${fmtLength(Math.round(missingJoints[0]!.shiftSec))} ${Math.round(missingJoints[0]!.shiftSec) === 1 ? 'is' : 'are'} unaccounted for, if both matches are right.`,
                        )
                      : missingJoints.length
                        ? keepUnits(
                            `At ${plural(missingJoints.length, 'join')} the next part matches later than it would if the recording ran straight on: ${fmtLength(timing.missingSec ?? 0)} in all.`,
                          )
                        : ''}{' '}
                    {backJoints.length > 0 &&
                      (timing.repeatedJoints > 0
                        ? `At ${plural(backJoints.length, 'join')} the next part jumps back onto clock time an earlier part already covers.`
                        : `At ${plural(backJoints.length, 'join')} the next part matches earlier than the one before it.`)}{' '}
                    The hum cannot say whether missing time was cut, paused or never recorded.
                  </p>
                </div>
                <PiecesTable pieces={pieces} joints={timing.joints} res={timing.resolutionSec} />
                <ClockSection
                  a={a}
                  stretches={stretches}
                  series={series}
                  cursor={clock}
                  onCursor={setClock}
                  fig={3}
                  caption={
                    <>
                      {pieces.length === 2 ? 'Both parts' : `All ${pieces.length} parts`} matched to
                      the {timing.first.cand.area} grid record (dark line), with the recording in
                      blue beneath.
                      {missingJoints.length > 0
                        ? ' Grey marks clock time the recording does not cover, if these matches are right.'
                        : ''}
                      {agreement}
                    </>
                  }
                />
              </>
            ) : (
              <div className="prose">
                <p>
                  {timing
                    ? 'The parts either side of the break could not each be matched to the grid record, so the gap between them cannot be measured.'
                    : `${MATCH_REASON[a.match.reason ?? 'weak_peak']} Without a match for each part, the gap between them cannot be measured.`}
                </p>
              </div>
            )}
          </section>
        )}

        {numbers.has('when') && (
          <section id="when" className="sub" aria-labelledby="when-h">
            <h3 id="when-h" className="sub__h">
              <span className="sub__no">{numbers.get('when')}</span>When was it recorded?
            </h3>
            <div className="prose">
              {!matchDone ? (
                <p className="muted">Measured once timing against the grid record finishes.</p>
              ) : timing ? (
                <p>
                  {backJoints.length
                    ? keepUnits(
                        `Part 1 fits the ${timing.first.cand.area} grid record best from ${fmtTime(timing.recordingStartUtc)} on ${fmtDate(timing.recordingStartUtc)}. Overlapping parts have no single start, so section 3 times each part.`,
                      )
                    : keepUnits(
                        `The best fit is a start at ${fmtTime(timing.recordingStartUtc)} ± ${timing.resolutionSec} s (record step only) on ${fmtDate(timing.recordingStartUtc)}, ${searchedBrief(d, a)}.`,
                      )}{' '}
                  {keepUnits(
                    pieces.length
                      ? `Ear Witness tried ${fmtInt(offsetsTried(a))} start times. Part 1 stands out from the rest with a score (z) of ${fmtZ(pieces[0]!.cand.zScore)}${
                          pieces.length === 2
                            ? `, and part 2 with ${fmtZ(pieces[1]!.cand.zScore)}`
                            : `, the others with ${range(
                                pieces.slice(1).map((p) => p.cand.zScore),
                                fmtZ,
                              )}`
                        }; ${fmtNum(t.matchZ, 0)} is needed to count.`
                      : `Ear Witness tried ${fmtInt(offsetsTried(a))} start times. This one stands out from the rest with a score (z) of ${fmtZ(timing.first.cand.zScore)}; ${fmtNum(t.matchZ, 0)} is needed to count.`,
                  )}{' '}
                  With that many tries, one always comes out on top. So this is the best fit, not
                  proof, and Ear Witness puts no odds on it.
                </p>
              ) : (
                <p>
                  {a.match.reason === 'no_reference_for_grid' && hz === 60
                    ? 'Ear Witness has no public second-by-second record for any 60\u00a0Hz grid, so 60\u00a0Hz recordings get the grid and break checks only.'
                    : MATCH_REASON[a.match.reason ?? 'weak_peak']}
                  {searched &&
                    keepUnits(
                      ` Searched ${searchedSpan(searched)}: ${fmtInt(offsetsTried(a))} possible start times.`,
                    )}
                </p>
              )}
            </div>
            {timing && !spliced && (
              <ClockSection
                a={a}
                stretches={stretches}
                series={series}
                cursor={clock}
                onCursor={setClock}
                fig={3}
                caption={
                  <>
                    The recording (blue) matched to the {timing.first.cand.area} grid record (dark
                    line).{agreement}
                  </>
                }
              />
            )}
            {whole && a.match.overlay && matchDone && (
              <details className="disclose">
                <summary>
                  Other start times considered ({a.match.candidates.length - 1})
                  {spliced && firstCut ? ', and the whole recording matched as one piece' : ''}
                </summary>
                {spliced && firstCut && (
                  <figure className="figure">
                    <OverlayFigure
                      a={a}
                      whole={whole}
                      cutSec={firstCut.timeSec}
                      label={`The whole recording matched as one piece, from ${fmtTime(whole.startUtc)}; after ${fmtClock(firstCut.timeSec)} the lines part.`}
                    />
                    <figcaption className="caption">
                      <b>Fig. 4.</b> The whole recording matched as one piece, starting{' '}
                      {fmtTime(whole.startUtc)}. It fits only up to the break; after it the lines
                      part, and the hatching shows where it no longer fits. Its score (z{' '}
                      {fmtZ(whole.cand.zScore)}) is lower than part 1&rsquo;s because one start time
                      has to cover the audio after the break too.
                    </figcaption>
                  </figure>
                )}
                <Candidates a={a} spliced={spliced} />
              </details>
            )}
          </section>
        )}
      </section>

      {d.related && d.related.length > 0 && <HeardBefore related={d.related} />}

      {complete && <Appendix d={d} a={a} timing={timing} series={series.data ?? null} />}
    </ReportFrame>
  );
}

function PiecesTable({ pieces, joints, res }: { pieces: Piece[]; joints: Joint[]; res: number }) {
  return (
    <>
      <p className="table-caption">Each part matched separately; grid record times in UTC.</p>
      <div className="scroller" role="region" aria-label="Parts" tabIndex={0}>
        <table className="table stack">
          <thead>
            <tr>
              <th scope="col">Part</th>
              <th scope="col">Into the recording</th>
              <th scope="col">In the grid record</th>
              <th scope="col" className="num">
                Fit (r)
              </th>
              <th scope="col" className="num">
                Score (z)
              </th>
              <th scope="col">Before this part</th>
            </tr>
          </thead>
          <tbody>
            {pieces.map((p, i) => {
              const end = new Date(
                Date.parse(p.startUtc) + (p.endSec - p.startSec) * 1000,
              ).toISOString();
              const j = joints.find((x) => x.to === i + 1);
              return (
                <tr key={p.index}>
                  <td data-label="Part" className="num-text">
                    {i + 1}
                  </td>
                  <td data-label="Into the recording" className="nowrap num-text">
                    {fmtClock(p.startSec)} to {fmtClock(p.endSec)}
                  </td>
                  <td data-label="In the grid record" className="nowrap num-text">
                    {fmtTime(p.startUtc).replace(' UTC', '')} to {fmtTime(end).replace(' UTC', '')}
                  </td>
                  <td data-label="Fit (r)" className="num">
                    {fmtR(p.cand.correlation)}
                  </td>
                  <td data-label="Score (z)" className="num">
                    {fmtZ(p.cand.zScore)}
                  </td>
                  <td data-label="Before this part" className="num-text">
                    {i === 0 ? (
                      <span className="muted">start of the recording</span>
                    ) : !j ? (
                      <span className="muted">cannot tell</span>
                    ) : j.kind === 'continuous' ? (
                      'runs straight on'
                    ) : (
                      <span className="alarm">
                        {keepUnits(
                          `${fmtLength(Math.abs(Math.round(j.shiftSec)))} ${JOINT_WORD[j.kind]}${PM}${2 * res} s`,
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ClockSection({
  a,
  stretches,
  series,
  cursor,
  onCursor,
  fig,
  caption,
}: {
  a: AnalyzeResult;
  stretches: Stretch[];
  series: ReturnType<typeof useReferenceSeries>;
  cursor: number | null;
  onCursor: (v: number | null) => void;
  fig: number;
  caption: ReactNode;
}) {
  return (
    <figure className="figure" id={`fig-${fig}`}>
      {series.data ? (
        <ClockFigure
          a={a}
          stretches={stretches}
          series={series.data}
          cursor={cursor}
          onCursor={onCursor}
        />
      ) : (
        <p className="reserve">
          {series.isError
            ? 'The grid record for this stretch could not be read.'
            : 'Reading the grid record…'}
        </p>
      )}
      <figcaption className="caption">
        <b>Fig. {fig}.</b> {caption}
      </figcaption>
    </figure>
  );
}

function Candidates({ a, spliced }: { a: AnalyzeResult; spliced: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? a.match.candidates : a.match.candidates.slice(0, 3);
  const s = a.match.searched[0];
  const start = (c: (typeof shown)[number]) =>
    new Date(Date.parse(c.startUtc) - (c.alignSec ?? a.enf.timesSec[0] ?? 0) * 1000).toISOString();
  return (
    <div className="candidates">
      <p className="table-caption">
        {s ? `${s.area} grid record, ${searchedSpan(s)}. ` : ''}Start times for the whole recording,
        in UTC, ranked by score.
      </p>
      <div className="scroller" role="region" aria-label="Start times considered" tabIndex={0}>
        <table className="table table--dense candidates__table">
          <thead>
            <tr>
              <th scope="col" className="num" aria-sort="descending">
                Score (z)
              </th>
              <th scope="col" className="num">
                Lead over the next (z)
              </th>
              <th scope="col">Start</th>
              <th scope="col" className="num">
                Fit (r)
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c, k) => {
              const next = a.match.candidates[k + 1];
              return (
                <tr key={c.rank}>
                  <td className="num">{fmtZ(c.zScore)}</td>
                  <td className="num">{next ? fmtZ(c.zScore - next.zScore) : 'last'}</td>
                  <td className="nowrap num-text">
                    {fmtDate(start(c))}, {fmtTime(start(c))}
                  </td>
                  <td className="num">{fmtR(c.correlation)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        Ranked by score (z), not by fit (r): a smooth stretch of hum fits many nearby times about
        equally well.
        {spliced
          ? ' The time given above comes from matching each part separately, not from this table.'
          : ''}
      </p>
      {a.match.candidates.length > 3 && (
        <p className="small">
          <button
            type="button"
            className="linkbtn"
            onClick={() => setAll(!all)}
            aria-expanded={all}
          >
            {all ? 'Show the top 3' : `Show all ${a.match.candidates.length}`}
          </button>
        </p>
      )}
    </div>
  );
}

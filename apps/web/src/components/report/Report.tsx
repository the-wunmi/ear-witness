import {
  type AnalyzeResult,
  type CaseDetail,
  claimEntered,
  type ClaimPart,
  claimPlace,
  type Discontinuity,
} from '@ear-witness/contracts';
import { useState, type ReactNode } from 'react';
import { useReferenceSeries } from '../../api/queries';
import { MATCH_REASON } from '../../lib/copy';
import {
  fmtClock,
  fmtDate,
  fmtDb,
  fmtDegrees,
  fmtHz,
  fmtIn,
  fmtInt,
  fmtLength,
  fmtMilliHz,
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
import { ClaimLedger, gridBasis, HarmonicFigure } from './parts';
import { Progress } from './Progress';
import { numbered, ReportFrame, reportToc } from './ReportFrame';

const TIME_PAD_BEFORE = 120;
const TIME_PAD_AFTER = 90;

function cutKind(d: Discontinuity): string {
  return d.kind === 'phase_jump'
    ? 'Phase jump'
    : d.kind === 'frequency_jump'
      ? 'Frequency step'
      : 'Gap in the hum';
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

/** What the hum does at the breaks, in one plain sentence. */
export function cutBasis(cuts: Discontinuity[]): string {
  if (cuts.length === 1) {
    const d = cuts[0]!;
    if (d.phaseJumpRad !== null)
      return `The hum’s phase jumps ${fmtDegrees(d.phaseJumpRad)} at once, far beyond its normal second-to-second wobble.`;
    if (d.magnitudeHz !== null)
      return `The hum’s frequency steps ${fmtMilliHz(d.magnitudeHz, 1, true)} at once, far beyond its normal wobble.`;
    return `The hum drops out for ${fmtLength(d.gapSec ?? 0)}.`;
  }
  const phase = cuts.filter((c) => c.phaseJumpRad !== null);
  const freq = cuts.filter((c) => c.phaseJumpRad === null && c.magnitudeHz !== null);
  const gaps = cuts.length - phase.length - freq.length;
  const parts = [
    phase.length
      ? `${plural(phase.length, 'phase jump')} of ${range(
          phase.map((c) => c.phaseJumpRad!),
          fmtDegrees,
        )}`
      : null,
    freq.length
      ? `${plural(freq.length, 'frequency step')} of ${range(
          freq.map((c) => Math.abs(c.magnitudeHz!)),
          (v) => fmtMilliHz(v, 0),
        )}`
      : null,
    gaps ? plural(gaps, 'drop-out') : null,
  ].filter(Boolean);
  const text = parts.join(' and ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}, each far beyond the hum’s normal wobble.`;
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
  return { name: /\(([^)]+)\)/.exec(p.name)?.[1] ?? p.name, hz: p.hz };
}

/**
 * The claim column once the verdict line has said the fact: only what the reader needs to weigh
 * the verdict, so the finding beside it is not restated.
 */
function placeClaim(c: RowClaim, hz: number): RowClaim {
  if (!c || !('verdict' in c)) return c;
  if (c.verdict === 'contradicts')
    return {
      ...c,
      reason: `A ${hz} Hz appliance near the microphone, or playback through ${hz} Hz equipment, would also leave this hum.`,
    };
  if (c.verdict === 'consistent')
    return {
      ...c,
      reason: `It fits, but does not place it there: any ${hz} Hz grid, or ${hz} Hz equipment nearby, gives the same hum.`,
    };
  return c;
}

function uneditedClaim(c: RowClaim, breaks: number): RowClaim {
  if (!c || !('verdict' in c)) return c;
  if (c.verdict === 'contradicts')
    return {
      ...c,
      reason: `One continuous capture does not break like ${breaks === 1 ? 'this' : 'these'}; an edit, a pause and resume, or a dropout does.`,
    };
  if (c.verdict === 'consistent')
    return { ...c, reason: 'A cut that lands in phase can still be missed.' };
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
  const rows: Row[] = [
    {
      id: 'grid',
      q: 'Which grid?',
      value: `${hz} Hz`,
      measure: gridMeasure(a.grid, t),
      basis: gridBasis(a.grid, t),
      claim: placeClaim(place, hz),
      alarm: against(place),
    },
    cuts.length
      ? {
          id: 'cut',
          q: 'Does the hum break?',
          value:
            cuts.length === 1
              ? `Yes, ${fmtIn(cuts[0]!.timeSec)}`
              : `Yes, ${plural(cuts.length, 'time')}`,
          sub: cuts.length > 1 ? `first ${fmtIn(cuts[0]!.timeSec)}` : undefined,
          measure: cuts.length === 1 ? cutMeasure(cuts[0]!, t) : weakestCut(cuts, t),
          basis: cutBasis(cuts),
          claim: uneditedClaim(unedited, cuts.length),
          alarm: true,
        }
      : {
          id: 'cut',
          q: 'Does the hum break?',
          value: 'No break found',
          measure: largest ? stepMeasure(largest, t) : null,
          basis: largest
            ? `The largest phase step, ${fmtDegrees(largest.phaseJumpRad)} at ${fmtIn(largest.timeSec)}, is within the hum’s normal wobble.`
            : 'No phase step comes near the bar.',
          claim: uneditedClaim(unedited, 0),
          alarm: against(unedited),
        },
  ];

  if (cuts.length) {
    const spliced = !!timing && timing.joints.length > 0;
    if (!matchDone) rows.push(pendingRow('missing', 'What is missing?'));
    else if (spliced && timing) {
      const missing = timing.joints.filter((j) => j.kind === 'missing');
      const res = timing.resolutionSec;
      const total = timing.missingSec ?? 0;
      const day = fmtDate(timing.recordingStartUtc);
      rows.push({
        id: 'missing',
        q: 'What is missing?',
        value: missing.length
          ? withPm(fmtLength(total), 2 * res * missing.length)
          : 'Nothing missing',
        sub: missing.length
          ? missing.length === 1
            ? `of real time between pieces ${missing[0]!.from} and ${missing[0]!.to}, on their ${day} placements`
            : `of real time, in ${missing.length} gaps of ${eachGap(missing)}, on the ${day} placements`
          : undefined,
        measure: timing.weakest?.measure ?? null,
        basis: missing.length
          ? undefined
          : 'Every piece follows on from the one before it on the grid record.',
        claim: uneditedFollow(
          unedited,
          missing.length
            ? 'If those placements hold, this real time is not in the recording.'
            : 'No real time is missing between the pieces.',
        ),
        alarm: missing.length > 0,
      });
      const back = timing.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered');
      if (back.length) {
        rows.push({
          id: 'repeated',
          q: 'Is any audio repeated?',
          value:
            timing.repeatedJoints > 0
              ? `Yes, at ${plural(timing.repeatedJoints, 'join')}`
              : `Out of order at ${plural(timing.reorderedJoints, 'join')}`,
          sub: `each jumps back ${eachGap(back)}`,
          measure: timing.weakest?.measure ?? null,
          basis:
            timing.repeatedJoints > 0
              ? 'Later pieces land on grid time an earlier piece already covers.'
              : 'Later pieces land earlier on the grid record than the pieces before them.',
          claim: uneditedFollow(unedited, 'The same stretch of audio appears more than once.'),
          alarm: true,
        });
      }
    } else {
      rows.push({
        id: 'missing',
        q: 'What is missing?',
        quiet: true,
        value: 'Cannot tell',
        basis: timing
          ? 'The pieces either side of the break could not each be placed on the grid record.'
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
      value: withPm(fmtTime(timing.recordingStartUtc), timing.resolutionSec),
      sub: back
        ? `piece 1 starts, ${fmtDate(timing.recordingStartUtc)}; each piece has its own time (§3)`
        : `candidate start, ${fmtDate(timing.recordingStartUtc)}, ${searchedBrief(d, a)}`,
      measure: timeMeasure(best, t),
      basis: `${timing.pieces.length ? 'Piece 1 fits' : 'The recording fits'} the ${best.area} record here better than at any other of the ${fmtInt(offsetsTried(a))} alignments tried.`,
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

/**
 * The report's verdict: the sentence that matters most becomes the headline, alarms first, and
 * the rest follow it as the deck. Only what the hum shows on its own goes in the headline; a gap
 * rests on a placement in the grid record, so it is stated with its condition in the deck.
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
  const sentences: Array<{ text: ReactNode; alarm: boolean }> = [];

  if (!cuts.length) sentences.push({ text: 'No break in the hum was found.', alarm: false });
  else
    sentences.push({
      text: keepUnits(
        cuts.length === 1
          ? `The hum breaks ${fmtClock(cuts[0]!.timeSec)} into the recording.`
          : `The hum breaks ${cuts.length} times, first ${fmtClock(cuts[0]!.timeSec)} into the recording.`,
      ),
      alarm: true,
    });

  sentences.push(
    placeBad && claimed
      ? {
          text: `The hum is ${hz}\u00a0Hz; ${claimed.name}’s grid runs at ${claimed.hz}\u00a0Hz.`,
          alarm: true,
        }
      : { text: `The hum is ${hz}\u00a0Hz.`, alarm: false },
  );

  let when = 'Timing against the grid record is still running.';
  if (matchDone) {
    const lost =
      missing.length === 1
        ? `${fmtLength(total)} of real time is missing at the break`
        : missing.length > 1
          ? `${fmtLength(total)} of real time is missing across ${missing.length} gaps`
          : '';
    if (timing && back.length)
      when = `Its pieces fit the ${timing.first.cand.area} record on ${fmtDate(timing.recordingStartUtc)}, the first from ${fmtTime(timing.recordingStartUtc)}; on those placements some audio repeats${lost ? ` and ${lost}` : ''}.`;
    else if (timing)
      when = `Its candidate start is ${fmtTime(timing.recordingStartUtc)} on ${fmtDate(timing.recordingStartUtc)}${
        lost ? `; on ${missing.length === 1 ? 'that placement' : 'those placements'}, ${lost}` : ''
      }.`;
    else if (a.match.reason === 'no_reference_for_grid' && hz === 60)
      when = 'It cannot be timed: no open per-second record exists for 60\u00a0Hz grids.';
    else {
      const r = MATCH_REASON[a.match.reason ?? 'weak_peak'];
      when = `It cannot be timed: ${r.startsWith('Ear Witness') ? r : `${r.charAt(0).toLowerCase()}${r.slice(1)}`}`;
    }
  }
  sentences.push({ text: keepUnits(when), alarm: false });

  const lead = sentences.find((x) => x.alarm) ?? sentences[0]!;
  const rest = sentences.filter((x) => x !== lead);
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
      <b>Fig. 1.</b> The {a.grid.nominalHz}&nbsp;Hz hum&rsquo;s frequency, one reading a second from
      overlapping {fmtInt(a.params.frameSec)}&nbsp;s windows:{' '}
      {keepUnits(
        `${plural(ys.length, 'reading')}, ${fmtHz(Math.min(...ys), 3)} to ${fmtHz(Math.max(...ys), 3)}${
          st
            ? `, median ${fmtDb(st.medianSnrDb)} above noise (a second counts from ${fmtDb(frameSnrDb)})`
            : ''
        }.`,
      )}{' '}
      {first && cuts.length === 1
        ? `The red line marks the break ${fmtIn(first.timeSec)}. `
        : cuts.length > 1
          ? `Red lines mark the ${cuts.length} breaks. `
          : ''}
      {faint ? 'Ticks under the axis mark seconds where the hum was too faint to read.' : ''}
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
          label: `piece ${i + 1}, ${fmtClock(p.startSec)} to ${fmtIn(p.endSec)} ↔ ${fmtTime(p.startUtc)}`,
          short: `piece ${i + 1}`,
          p,
        }))
      : [
          {
            label: `0:00 to ${fmtIn(timing.first.endSec)} ↔ ${fmtTime(timing.first.startUtc)}`,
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
        The mean difference, {fmtMilliHz(mean)},{' '}
        {Math.abs(mean - sigma) <= sigma * 0.5 ? 'is close to' : 'compares with'} the{' '}
        {fmtMilliHz(sigma)} error of a single reading.
      </>
    ) : null;

  return (
    <ReportFrame
      d={d}
      toc={reportToc(complete, sections)}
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
            <p>
              The hum is consistent with a {hz}&nbsp;Hz grid and not with a {hz === 50 ? 60 : 50}
              &nbsp;Hz one.
              {!d.claim?.place &&
                ` A grid spans many countries, and ${hz}\u00a0Hz equipment or playback would leave the same hum, so this names a frequency, not a place.`}
            </p>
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
                <p>
                  Mains hum keeps a steady phase from one second to the next. Where audio is joined,
                  or a recorder pauses and resumes, the phase jumps;{' '}
                  {cuts.length === 1
                    ? 'that happens once here.'
                    : `that happens ${cuts.length} times here.`}{' '}
                  The hum alone cannot say which.
                </p>
              </div>
              <div className="scroller" role="region" aria-label="Breaks" tabIndex={0}>
                <table className="table stack">
                  <thead>
                    <tr>
                      <th scope="col">Into the recording</th>
                      <th scope="col">What changed</th>
                      <th scope="col" className="num">
                        Size
                      </th>
                      <th scope="col" className="num">
                        Stands out (z)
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
                            aria-label={`Show ${fmtIn(c.timeSec)} on Fig. 1`}
                            onClick={() => jump(c.timeSec)}
                          >
                            {fmtIn(c.timeSec)}
                          </button>
                        </td>
                        <td data-label="What changed">{cutKind(c)}</td>
                        <td data-label="Size" className="num">
                          {cutSize(c)}
                        </td>
                        <td data-label="Stands out (z)" className="num">
                          {c.zScore === null ? 'not measured' : fmtZ(c.zScore)}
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
                Mains hum keeps a steady phase from one second to the next, and nowhere here does it
                jump far enough to report. A cut that lands in phase can still be missed, so this is
                weaker evidence than a break.
              </p>
            </div>
          )}
        </section>

        {numbers.has('missing') && (
          <section id="missing" className="sub" aria-labelledby="missing-h">
            <h3 id="missing-h" className="sub__h">
              <span className="sub__no">{numbers.get('missing')}</span>What is missing?
            </h3>
            {!matchDone ? (
              <div className="prose">
                <p className="muted">Measured once matching against the grid record finishes.</p>
              </div>
            ) : spliced && timing ? (
              <>
                <div className="prose">
                  <p>
                    {pieces.length === 2
                      ? `Each piece either side of the break was placed on the ${timing.first.cand.area} record on its own.`
                      : `Each of the ${pieces.length} pieces between the breaks was placed on the ${timing.first.cand.area} record on its own.`}{' '}
                    {missingJoints.length === 1 && pieces.length === 2
                      ? keepUnits(
                          `The second lands ${fmtLength(missingJoints[0]!.shiftSec)} later than continuous playback from the first would put it.`,
                        )
                      : missingJoints.length
                        ? keepUnits(
                            `At ${plural(missingJoints.length, 'join')} the next piece lands later than continuous playback would: ${fmtLength(timing.missingSec ?? 0)} in all.`,
                          )
                        : ''}{' '}
                    {backJoints.length > 0 &&
                      (timing.repeatedJoints > 0
                        ? `At ${plural(backJoints.length, 'join')} the next piece jumps back onto grid time an earlier piece covers, so that audio repeats.`
                        : `At ${plural(backJoints.length, 'join')} the next piece lands earlier than the one before it.`)}{' '}
                    Whether missing time was removed, paused or never recorded, the hum cannot say.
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
                      {pieces.length === 2 ? 'Both pieces' : `All ${pieces.length} pieces`} placed
                      on the {timing.first.cand.area} record (dark line), the recording in blue
                      beneath
                      {missingJoints.length > 0 ? '; grey is time the recording lacks' : ''}.
                      {agreement}
                    </>
                  }
                />
              </>
            ) : (
              <div className="prose">
                <p>
                  {timing
                    ? 'The pieces either side of the break could not each be placed on the grid record, so the gap between them cannot be measured.'
                    : `${MATCH_REASON[a.match.reason ?? 'weak_peak']} Without a placement for each piece, the gap between them cannot be measured.`}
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
                <p className="muted">Measured once matching against the grid record finishes.</p>
              ) : timing ? (
                <p>
                  {backJoints.length
                    ? keepUnits(
                        `Piece 1 fits the ${timing.first.cand.area} record from ${fmtTime(timing.recordingStartUtc)} on ${fmtDate(timing.recordingStartUtc)}; repeated audio has no single start, so section 3 times each piece.`,
                      )
                    : keepUnits(
                        `If it was recorded on ${fmtDate(timing.recordingStartUtc)}, it started at ${fmtTime(timing.recordingStartUtc)}, to the record’s ${plural(timing.resolutionSec, 'second')}.`,
                      )}{' '}
                  {keepUnits(
                    pieces.length
                      ? `Piece 1 stands out at z ${fmtZ(pieces[0]!.cand.zScore)}${
                          pieces.length === 2
                            ? ` and piece 2 at z ${fmtZ(pieces[1]!.cand.zScore)}`
                            : `, the others at z ${range(
                                pieces.slice(1).map((p) => p.cand.zScore),
                                fmtZ,
                              )}`
                        } among the alignments tried.`
                      : `It stands out at z ${fmtZ(timing.first.cand.zScore)} among the ${fmtInt(offsetsTried(a))} alignments tried.`,
                  )}{' '}
                  Among that many, one always scores highest, so no chance-match probability is
                  given.
                </p>
              ) : (
                <p>
                  {MATCH_REASON[a.match.reason ?? 'weak_peak']}{' '}
                  {a.match.reason === 'no_reference_for_grid' &&
                    hz === 60 &&
                    'No open per-second record exists for 60\u00a0Hz grids, so 60\u00a0Hz recordings get the grid and break checks only.'}
                  {searched &&
                    keepUnits(
                      ` Searched ${searchedSpan(searched)}, ${fmtInt(offsetsTried(a))} alignments.`,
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
                    The recording placed on the {timing.first.cand.area} record (dark line), the
                    recording in blue beneath.{agreement}
                  </>
                }
              />
            )}
            {whole && a.match.overlay && matchDone && (
              <details className="disclose">
                <summary>
                  Whole-recording alignment and the{' '}
                  {plural(a.match.candidates.length - 1, 'other placement')} considered
                </summary>
                {spliced && firstCut && (
                  <figure className="figure">
                    <OverlayFigure
                      a={a}
                      whole={whole}
                      cutSec={firstCut.timeSec}
                      label={`The whole recording laid on its best single alignment, from ${fmtTime(whole.startUtc)}; after ${fmtIn(firstCut.timeSec)} the curves part.`}
                    />
                    <figcaption className="caption">
                      <b>Fig. 4.</b> The whole recording on its best single alignment, from{' '}
                      {fmtTime(whole.startUtc)}. The curves part after the break; hatched is where
                      it no longer fits. Its z ({fmtZ(whole.cand.zScore)}) is lower than piece
                      1&rsquo;s because one alignment must also span the piece after the break.
                    </figcaption>
                  </figure>
                )}
                <Candidates a={a} spliced={spliced} />
              </details>
            )}
          </section>
        )}
      </section>

      {complete && <Appendix d={d} a={a} timing={timing} series={series.data ?? null} />}
    </ReportFrame>
  );
}

function PiecesTable({ pieces, joints, res }: { pieces: Piece[]; joints: Joint[]; res: number }) {
  return (
    <>
      <p className="table-caption">Each piece matched on its own; grid record times in UTC.</p>
      <div className="scroller" role="region" aria-label="Pieces" tabIndex={0}>
        <table className="table stack">
          <thead>
            <tr>
              <th scope="col">Piece</th>
              <th scope="col">Into the recording</th>
              <th scope="col">On the grid record</th>
              <th scope="col" className="num">
                Match (r)
              </th>
              <th scope="col" className="num">
                Stands out (z)
              </th>
              <th scope="col">Join with the piece before</th>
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
                  <td data-label="Piece" className="num-text">
                    {i + 1}
                  </td>
                  <td data-label="Into the recording" className="nowrap num-text">
                    {fmtClock(p.startSec)} to {fmtClock(p.endSec)}
                  </td>
                  <td data-label="On the grid record" className="nowrap num-text">
                    {fmtTime(p.startUtc).replace(' UTC', '')} to {fmtTime(end).replace(' UTC', '')}
                  </td>
                  <td data-label="Match (r)" className="num">
                    {fmtR(p.cand.correlation)}
                  </td>
                  <td data-label="Stands out (z)" className="num">
                    {fmtZ(p.cand.zScore)}
                  </td>
                  <td data-label="Join before" className="num-text">
                    {i === 0 ? (
                      <span className="muted">first piece</span>
                    ) : !j ? (
                      <span className="muted">cannot tell</span>
                    ) : j.kind === 'continuous' ? (
                      'continuous'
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
  const top = a.match.candidates[0];
  const rival = top
    ? a.match.candidates.slice(1).find((c) => c.correlation > top.correlation)
    : undefined;
  return (
    <div className="candidates">
      <p className="table-caption">
        {s ? `${s.area} record, ${searchedSpan(s)}. ` : ''}Whole-recording placements ranked by z;
        start is the recording&rsquo;s first instant, UTC.
      </p>
      <div className="scroller" role="region" aria-label="Placements considered" tabIndex={0}>
        <table className="table table--dense candidates__table">
          <thead>
            <tr>
              <th scope="col" className="num" aria-sort="descending">
                Stands out (z)
              </th>
              <th scope="col" className="num">
                Lead over the next (z)
              </th>
              <th scope="col">Start</th>
              <th scope="col" className="num">
                Match (r)
              </th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c, k) => {
              const next = a.match.candidates[k + 1];
              const higher = top && k > 0 && c.correlation > top.correlation;
              return (
                <tr key={c.rank}>
                  <td className="num">{fmtZ(c.zScore)}</td>
                  <td className="num">{next ? fmtZ(c.zScore - next.zScore) : 'last'}</td>
                  <td className="nowrap num-text">
                    {fmtDate(start(c))}, {fmtTime(start(c))}
                  </td>
                  <td className="num">{fmtR(c.correlation)}</td>
                  <td className="muted">{higher ? 'higher r than the top placement' : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        Ranked by z, not r: a smooth stretch of hum reaches a high r at many neighbouring
        placements, and z measures how far one stands clear of the rest.
        {rival && top
          ? ` The placement from ${fmtTime(start(rival))} has the higher r (${fmtR(rival.correlation)}) but stands out less (z ${fmtZ(rival.zScore)}). ${
              spliced
                ? 'Neither sets the time above, which comes from placing each piece on its own.'
                : 'A reviewer weighing r instead should consider it.'
            }`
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

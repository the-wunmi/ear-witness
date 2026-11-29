import {
  type AnalyzeResult,
  type CaseDetail,
  checkClaim,
  claimEntered,
  type ClaimPart,
  type Discontinuity,
} from '@ear-witness/contracts';
import { useState, type ReactNode } from 'react';
import { useReferenceSeries } from '../../api/queries';
import { MATCH_REASON } from '../../lib/copy';
import {
  fmtClock,
  fmtDate,
  fmtDegrees,
  fmtInt,
  fmtMilliHz,
  fmtNum,
  fmtR,
  fmtTime,
  fmtZ,
  keepUnits,
  plural,
} from '../../lib/format';
import {
  type Joint,
  offsetsTried,
  type Piece,
  searchedSpan,
  stepDone,
  type Timing,
  timingOf,
  wholePlacement,
} from '../../lib/report';
import { cutMeasure, gridMeasure, thresholdsOf, timeMeasure, weakestCut } from '../../lib/strength';
import { Appendix } from './Appendix';
import { ClockFigure, meanDifference, type Stretch } from './ClockFigure';
import { FileLine } from './Exhibit';
import { cutLabel, HumFigure, sigmaVisible } from './HumFigure';
import { Listen } from './Listen';
import { OverlayFigure } from './OverlayFigure';
import { Findings, pendingRow, type Row, type RowClaim } from './Findings';
import { ClaimLine, GridTable, gridBasis } from './parts';
import { Progress } from './Progress';
import { ReportFrame, reportToc } from './ReportFrame';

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
  return `${fmtInt(Math.round(d.gapSec ?? 0))} s`;
}

/** "133°" or "118° to 141°". */
function range(values: number[], fmt: (v: number) => string): string {
  const lo = fmt(Math.min(...values));
  const hi = fmt(Math.max(...values));
  return lo === hi ? lo : `${lo} to ${hi}`;
}

/** What the hum does at the cuts, in plain words; the statistics sit beside it. */
export function cutBasis(cuts: Discontinuity[]): string {
  if (cuts.length === 1) {
    const d = cuts[0]!;
    if (d.phaseJumpRad !== null)
      return `The hum's phase jumps ${fmtDegrees(d.phaseJumpRad)} at once, far beyond its normal second-to-second wobble`;
    if (d.magnitudeHz !== null)
      return `The hum's frequency steps ${fmtMilliHz(d.magnitudeHz, 1, true)} at once, far beyond its normal wobble`;
    return `The hum drops out for ${fmtInt(Math.round(d.gapSec ?? 0))} s`;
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
  return `${parts.join(' and ')}, each far beyond the hum's normal wobble`;
}

function shift(sec: number, res: number): string {
  return `${sec > 0 ? '+' : '−'}${fmtClock(Math.abs(sec))} ±${2 * res} s`;
}

const JOINT_WORD: Record<Joint['kind'], string> = {
  continuous: 'continuous',
  missing: 'material missing',
  repeated: 'material repeated',
  reordered: 'out of order',
};

/** "2:00" when every gap is the same length to the second, else "1:58 to 2:01". */
function eachGap(joints: Joint[]): string {
  return range(
    joints.map((j) => Math.abs(Math.round(j.shiftSec))),
    (v) => fmtClock(v),
  );
}

/** "if recorded on 15 Oct 2026, the only day searched" or the span searched. */
function onlyDay(startUtc: string, a: AnalyzeResult): string {
  const s = a.match.searched[0];
  const day = fmtDate(startUtc);
  if (!s) return `on ${day}`;
  const span = searchedSpan(s);
  return span === day
    ? `if recorded on ${day}, the only day searched`
    : `on ${day}; only ${span} was searched`;
}

function findingRows(
  d: CaseDetail,
  a: AnalyzeResult,
  timing: Timing | null,
  matchDone: boolean,
  claims: ClaimPart[] | null,
): Row[] {
  const t = thresholdsOf(a);
  const hz = a.grid.nominalHz!;
  const cuts = a.edits.discontinuities;
  const entered = claimEntered(d.claim);
  const claimFor = (part: ClaimPart['part']): RowClaim => {
    if (!entered) return null;
    const hit = claims?.find((p) => p.part === part);
    if (hit) return hit;
    const asked =
      part === 'place'
        ? !!d.claim?.place
        : part === 'unedited'
          ? !!d.claim?.unedited
          : !!d.claim?.time;
    return asked ? null : { notClaimed: part };
  };
  const against = (c: RowClaim) => !!c && 'verdict' in c && c.verdict === 'contradicts';
  const largest = a.edits.largestPhaseStep;
  const floor = `A cut under z ${fmtNum(t.phaseZ, 0)} or smaller than ${fmtDegrees(t.phaseMinRad)} would not be reported`;

  const place = claimFor('place');
  const unedited = claimFor('unedited');
  const rows: Row[] = [
    {
      id: 'grid',
      q: 'Which grid?',
      value: `${hz} Hz`,
      measure: gridMeasure(a.grid, t),
      basis: `${gridBasis(a.grid, t)}. Rules out ${hz === 50 ? 60 : 50} Hz countries; it does not name a place.`,
      claim: place,
      alarm: against(place),
    },
    cuts.length
      ? {
          id: 'cut',
          q: 'Was it cut?',
          value:
            cuts.length === 1
              ? `Yes, at ${fmtClock(cuts[0]!.timeSec)}`
              : `Yes, ${cuts.length} times`,
          sub:
            cuts.length > 1
              ? `first at ${fmtClock(cuts[0]!.timeSec)}; the weakest shown below`
              : undefined,
          measure: cuts.length === 1 ? cutMeasure(cuts[0]!, t) : weakestCut(cuts, t),
          basis: cutBasis(cuts),
          claim: unedited,
          alarm: true,
        }
      : {
          id: 'cut',
          q: 'Was it cut?',
          value: 'No cut detected',
          basis: largest
            ? `The largest phase step is ${fmtDegrees(largest.phaseJumpRad)} at ${fmtClock(largest.timeSec)} (z ${fmtZ(largest.zScore)}). ${floor}`
            : `No phase step reaches the bar. ${floor}`,
          claim: unedited,
          alarm: against(unedited),
        },
  ];

  const spliced = !!timing && timing.joints.length > 0;
  if (!matchDone)
    rows.push(pendingRow('missing', 'What is missing?', 'Matching against grid records'));
  else if (spliced && timing) {
    const missing = timing.joints.filter((j) => j.kind === 'missing');
    const res = timing.resolutionSec;
    const weakest = timing.weakest ? timing.weakest.measure : null;
    rows.push({
      id: 'missing',
      q: 'What is missing?',
      value: missing.length
        ? missing.length === 1
          ? `${fmtClock(timing.missingSec ?? 0)} ±${2 * res} s`
          : fmtClock(timing.missingSec ?? 0)
        : 'None missing',
      sub: missing.length
        ? missing.length === 1
          ? 'between the two pieces'
          : missing.every((j) => Math.round(j.shiftSec) === Math.round(missing[0]!.shiftSec))
            ? `${missing.length} gaps of ${eachGap(missing)} each, ±${2 * res} s per gap`
            : `in ${missing.length} gaps of ${eachGap(missing)}, ±${2 * res} s per gap`
        : undefined,
      measure: weakest,
      basis: (
        <>
          {missing.length === 1
            ? `Piece ${missing[0]!.to} lands ${fmtClock(missing[0]!.shiftSec)} later on the grid record than continuous playback from piece ${missing[0]!.from} would put it.`
            : missing.length
              ? `At ${plural(missing.length, 'join')} the next piece lands later on the grid record than continuous playback would put it; the total is the sum of those gaps.`
              : 'Every piece follows on from the one before it on the grid record.'}{' '}
          {missing.length > 0 &&
            keepUnits(
              `±${2 * res} s because each piece's place is read to the record's ${res} s resolution, and a gap is the difference of two places. The reading shown is the weakest piece's.`,
            )}
        </>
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
        sub: `jumps back ${eachGap(back)} each`,
        measure: weakest,
        basis:
          timing.repeatedJoints > 0
            ? 'Later pieces land on grid time an earlier piece already covers, so the same stretch of audio appears more than once.'
            : 'Later pieces land earlier on the grid record than the pieces before them.',
        alarm: true,
      });
    }
  } else if (cuts.length) {
    rows.push({
      id: 'missing',
      q: 'What is missing?',
      value: 'Cannot tell',
      basis: timing
        ? 'The pieces either side of the cut could not each be placed on the grid record.'
        : MATCH_REASON[a.match.reason ?? 'weak_peak'],
    });
  } else {
    rows.push({
      id: 'missing',
      q: 'What is missing?',
      value: 'Not measured',
      basis: 'No cut was detected, so there are no pieces to measure a gap between.',
    });
  }

  const time = claimFor('time');
  if (!matchDone)
    rows.push(pendingRow('when', 'When was it recorded?', 'Matching against grid records'));
  else if (timing) {
    const best = timing.first.cand;
    const back = timing.joints.some((j) => j.kind === 'repeated' || j.kind === 'reordered');
    const runner = timing.pieces.length ? null : (a.match.candidates[1] ?? null);
    const startOf = (c: NonNullable<typeof runner>) =>
      new Date(
        Date.parse(c.startUtc) - (c.alignSec ?? a.enf.timesSec[0] ?? 0) * 1000,
      ).toISOString();
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: `${fmtTime(timing.recordingStartUtc)} ±${timing.resolutionSec} s`,
      sub: back
        ? `piece 1 starts, ${onlyDay(timing.recordingStartUtc, a)}; each piece has its own time (§3)`
        : `candidate start, ${onlyDay(timing.recordingStartUtc, a)}`,
      measure: timeMeasure(best, t),
      basis: (
        <>
          {`${timing.pieces.length ? 'Piece 1 fits' : 'The recording fits'} the ${best.area} record better than any other of the ${fmtInt(offsetsTried(a))} alignments tried.`}{' '}
          {runner &&
            keepUnits(
              `The next best stands at z ${fmtZ(runner.zScore)}, from ${fmtTime(startOf(runner))}.`,
            )}{' '}
          {keepUnits(`±${timing.resolutionSec} s is the record's resolution.`)}
        </>
      ),
      claim: time,
      alarm: against(time),
    });
  } else {
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: 'Cannot tell',
      basis: MATCH_REASON[a.match.reason ?? 'weak_peak'],
      claim: time,
      alarm: against(time),
    });
  }
  return rows;
}

/** The report's opening sentence: what happened to the recording, in plain words. */
function Lede({
  a,
  timing,
  matchDone,
  claims,
}: {
  a: AnalyzeResult;
  timing: Timing | null;
  matchDone: boolean;
  claims: ClaimPart[] | null;
}) {
  const cuts = a.edits.discontinuities;
  const hz = a.grid.nominalHz!;
  const verdict = (part: ClaimPart['part']) => claims?.find((p) => p.part === part)?.verdict;
  const missing = timing?.joints.filter((j) => j.kind === 'missing') ?? [];
  const back = timing?.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered') ?? [];
  const total = timing?.missingSec ?? 0;

  let cut: ReactNode;
  if (!cuts.length) cut = 'No cut was detected.';
  else {
    const where =
      cuts.length === 1
        ? `Cut at ${fmtClock(cuts[0]!.timeSec)}`
        : `Cut ${cuts.length} times, first at ${fmtClock(cuts[0]!.timeSec)}`;
    const lost = !matchDone
      ? ''
      : missing.length === 1
        ? `, with about ${fmtClock(total)} missing`
        : missing.length > 1
          ? `, with about ${fmtClock(total)} missing in ${missing.length} gaps`
          : '';
    const repeats = back.length ? ' and some audio repeated' : '';
    const contra =
      verdict('unedited') === 'contradicts'
        ? ', which contradicts the claim that it is unedited'
        : '';
    cut = (
      <>
        <span className="alarm">
          {where}
          {lost}
          {repeats}
        </span>
        {contra}.
      </>
    );
  }

  const placeBad = verdict('place') === 'contradicts';
  const grid = (
    <>
      The hum is {hz}&nbsp;Hz,{' '}
      {placeBad ? (
        <span className="alarm">which contradicts the claimed place</span>
      ) : (
        `which rules out ${hz === 50 ? 60 : 50} Hz countries`
      )}
      .
    </>
  );

  let when: ReactNode = 'Timing against the grid record is still running.';
  if (matchDone) {
    if (timing && back.length)
      when = `Its pieces fit the ${timing.first.cand.area} record on ${fmtDate(timing.recordingStartUtc)}, the first from ${fmtTime(timing.recordingStartUtc)}; each piece has its own time.`;
    else if (timing) {
      const s = a.match.searched[0];
      const day = fmtDate(timing.recordingStartUtc);
      when =
        s && searchedSpan(s) === day
          ? `If it was recorded on ${day}, the only day searched, it started at ${fmtTime(timing.recordingStartUtc)}.`
          : `A candidate start is ${fmtTime(timing.recordingStartUtc)} on ${day}.`;
    } else {
      const r = MATCH_REASON[a.match.reason ?? 'weak_peak'];
      when = `It cannot be timed: ${r.startsWith('Ear Witness') ? r : `${r.charAt(0).toLowerCase()}${r.slice(1)}`}`;
    }
  }

  return (
    <p className="lede">
      {cut} {grid} {typeof when === 'string' ? keepUnits(when) : when}
    </p>
  );
}

/**
 * The head of a finished report, its verdict, findings and Fig. 1, for showing away from the
 * report itself; section links lead back to it.
 */
export function Excerpt({ d }: { d: CaseDetail }) {
  const a = d.analysis;
  const [cursor, setCursor] = useState<number | null>(null);
  if (!a || !a.enf.detected || d.status !== 'completed') return null;
  const timing = timingOf(a);
  const claims = checkClaim(d.claim, d.gridHz, d.enfDetected, d.brief);
  const cuts = a.edits.discontinuities;
  return (
    <>
      <Lede a={a} timing={timing} matchDone claims={claims} />
      <Findings
        rows={findingRows(d, a, timing, true, claims)}
        withClaim={claimEntered(d.claim)}
        caption="Findings of the example report"
        legend={false}
        base={`/cases/${d.slug}`}
      />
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
        <figcaption className="caption">
          <b>Fig. 1</b> of the report: the hum&rsquo;s frequency, one reading per second
          {cuts.length ? '; the red line marks the cut' : ''}.
        </figcaption>
      </figure>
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

  const stretches: Stretch[] = timing
    ? timing.pieces.length
      ? timing.pieces.map((p, i) => ({
          label: `piece ${i + 1}, ${fmtClock(p.startSec)} to ${fmtClock(p.endSec)} ↔ ${fmtTime(p.startUtc)}`,
          short: `piece ${i + 1}`,
          p,
        }))
      : [
          {
            label: `0:00 to ${fmtClock(timing.first.endSec)} ↔ ${fmtTime(timing.first.startUtc)}`,
            short: `0:00 ↔ ${fmtTime(timing.first.startUtc).replace(' UTC', '')}`,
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
  const claims = complete ? checkClaim(d.claim, d.gridHz, d.enfDetected, d.brief) : null;
  const hz = a.grid.nominalHz!;
  const searched = a.match.searched[0] ?? null;
  const whole = wholePlacement(a);
  const pieces: Piece[] = timing?.pieces ?? [];
  const spliced = !!timing && timing.joints.length > 0;
  const mean = series.data && stretches.length ? meanDifference(a, stretches, series.data) : null;
  const rows = findingRows(d, a, timing, matchDone, claims);
  const missingJoints = timing?.joints.filter((j) => j.kind === 'missing') ?? [];
  const backJoints =
    timing?.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered') ?? [];

  const jump = (sec: number) => {
    setCursor(sec);
    document.getElementById('fig-1')?.scrollIntoView({ block: 'start' });
  };

  const sigmaShows = sigmaVisible(a);
  const sigma = a.quality.frameErrorHz;
  const firstCut = cuts[0];
  const readings = a.enf.freqHz.filter((v) => v !== null).length;

  return (
    <ReportFrame
      d={d}
      toc={reportToc(complete)}
      actions={complete}
      lede={<Lede a={a} timing={timing} matchDone={matchDone} claims={claims} />}
    >
      {!complete && <Progress d={d} inline />}
      <ClaimLine d={d} />
      <FileLine d={d} />

      <section id="findings" aria-label="Findings">
        <Findings rows={rows} withClaim={claimEntered(d.claim)} />
      </section>

      <figure className="figure" id="fig-1">
        <HumFigure
          a={a}
          cuts={cuts.map((c) => ({
            timeSec: c.timeSec,
            label: cutLabel(c.timeSec, c.phaseJumpRad, c.magnitudeHz),
          }))}
          cursor={cursor}
          onCursor={setCursor}
          frameSnrDb={t.frameSnrDb}
        />
        <figcaption className="caption">
          <b>Fig. 1.</b> The frequency of the {hz}&nbsp;Hz hum through the recording: one reading
          per second, each from a {fmtNum(a.params.frameSec, 0)}&nbsp;s window, so neighbouring
          readings overlap and are not independent ({plural(readings, 'reading')}).{' '}
          {sigma !== null &&
            (sigmaShows
              ? `The band around the line is ±1σ frame error, ±${fmtMilliHz(sigma)}.`
              : `The ±1σ frame error is ±${fmtMilliHz(sigma)}, too narrow to draw at this scale.`)}{' '}
          {firstCut &&
            (cuts.length === 1 && firstCut.phaseJumpRad !== null ? (
              <>
                At {fmtClock(firstCut.timeSec)} the hum&rsquo;s phase jumps by{' '}
                {fmtDegrees(firstCut.phaseJumpRad)}, which uninterrupted capture does not produce.
              </>
            ) : cuts.length > 1 ? (
              <>The {cuts.length} red lines mark the breaks; section 2 lists them.</>
            ) : null)}
        </figcaption>
      </figure>

      <section id="grid" className="section" aria-labelledby="grid-h">
        <h2 id="grid-h" className="h2">
          <span className="h2__no">1</span>Which grid?
        </h2>
        <div className="prose">
          <p>
            The hum is consistent with a {hz}&nbsp;Hz grid and rules out countries on{' '}
            {hz === 50 ? 60 : 50}&nbsp;Hz. A grid spans many countries, so the hum names a
            frequency, not a place.
            {timing &&
              ` The time below was found in the ${timing.first.cand.area} record because that is a record Ear Witness holds; it does not place the recording there.`}
          </p>
        </div>
        <GridTable g={a.grid} t={t} id="fig-2" />
      </section>

      <section id="cut" className="section" aria-labelledby="cut-h">
        <h2 id="cut-h" className="h2">
          <span className="h2__no">2</span>Was it cut?
        </h2>
        {cuts.length ? (
          <>
            <div className="prose">
              <p>
                Mains hum keeps a steady phase from one second to the next. Where two pieces of
                audio are joined, or a recorder pauses and resumes, it jumps.{' '}
                {cuts.length === 1
                  ? 'That happens once here.'
                  : `That happens ${cuts.length} times here.`}{' '}
                Listen to the join to hear it for yourself.
              </p>
            </div>
            <div className="scroller" role="region" aria-label="Cuts" tabIndex={0}>
              <table className="table stack">
                <thead>
                  <tr>
                    <th scope="col">At</th>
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
                      <td data-label="At" className="nowrap">
                        <button
                          type="button"
                          className="linkbtn num"
                          aria-label={`Show ${fmtClock(c.timeSec)} on Fig. 1`}
                          onClick={() => jump(c.timeSec)}
                        >
                          {fmtClock(c.timeSec)}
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
              No cut was detected. Mains hum keeps a steady phase from one second to the next, and
              nowhere in this recording does it jump far enough to report.
              {a.edits.largestPhaseStep &&
                ` The largest phase step is ${fmtDegrees(a.edits.largestPhaseStep.phaseJumpRad)} at ${fmtClock(a.edits.largestPhaseStep.timeSec)}, z ${fmtZ(a.edits.largestPhaseStep.zScore)}.`}{' '}
              A cut that lands in phase can still be missed, so this is weaker evidence than a
              break.
            </p>
          </div>
        )}
        <p className="footnote">
          <b>z</b> is how far a value stands out from the ordinary, here the hum&rsquo;s
          second-to-second wobble, counted in robust standard deviations (taken from the median, so
          one big step does not stretch the scale). A phase step is reported from z{' '}
          {fmtNum(t.phaseZ, 0)} and {fmtDegrees(t.phaseMinRad)}; anything smaller is not.
        </p>
      </section>

      <section id="missing" className="section" aria-labelledby="missing-h">
        <h2 id="missing-h" className="h2">
          <span className="h2__no">3</span>What is missing?
        </h2>
        {!matchDone ? (
          <div className="prose">
            <p className="muted">Matching against grid records.</p>
          </div>
        ) : spliced && timing ? (
          <>
            <div className="prose">
              <p>
                {pieces.length === 2
                  ? `Each piece either side of the cut was placed on the ${timing.first.cand.area} grid record on its own.`
                  : `Each of the ${pieces.length} pieces between the cuts was placed on the ${timing.first.cand.area} grid record on its own.`}{' '}
                {missingJoints.length === 1 && pieces.length === 2
                  ? `The second piece lands ${fmtClock(missingJoints[0]!.shiftSec)} later than continuous playback from the first would put it, so about that much time is not in the file.`
                  : missingJoints.length
                    ? `At ${plural(missingJoints.length, 'join')} the next piece lands later than continuous playback would put it: ${fmtClock(timing.missingSec ?? 0)} in all is not in the file, the sum of the gaps in the table.`
                    : ''}{' '}
                {backJoints.length > 0 &&
                  (timing.repeatedJoints > 0
                    ? `At ${plural(backJoints.length, 'join')} the next piece jumps back ${eachGap(backJoints)}, onto grid time an earlier piece already covers, so that audio is repeated. One start time does not describe a file like this, so each piece is timed below.`
                    : `At ${plural(backJoints.length, 'join')} the next piece lands earlier than the one before it, so the pieces are out of order.`)}{' '}
                The hum cannot say whether missing time was removed, paused or recorded separately.
              </p>
            </div>
            <PiecesTable pieces={pieces} joints={timing.joints} res={timing.resolutionSec} />
            <p className="footnote">
              <b>Match (r)</b> is correlation, 1.000 when the curves move identically.{' '}
              <b>Stands out (z)</b> is how far this placement stands out from every other one tried.
              A match needs z {fmtNum(t.matchZ, 0)} and r {fmtR(t.matchCorrelation, 2)}. Each join
              is ±{2 * timing.resolutionSec}&nbsp;s: the difference of two placements, each read to
              the record&rsquo;s {timing.resolutionSec}&nbsp;s resolution.
            </p>
            <ClockSection
              a={a}
              stretches={stretches}
              series={series}
              cursor={clock}
              onCursor={setClock}
              fig={3}
              caption={
                <>
                  {pieces.length === 2 ? 'Both' : `All ${pieces.length}`} pieces of the recording
                  placed where each fits on the {timing.first.cand.area} grid record, recording
                  solid and record dashed.{' '}
                  {missingJoints.length > 0 &&
                    'The grey band is time the record covers and the recording does not. '}
                </>
              }
              mean={mean}
            />
          </>
        ) : (
          <div className="prose">
            <p>
              {cuts.length
                ? timing
                  ? 'The pieces either side of the cut could not each be placed on the grid record, so the gap between them cannot be measured.'
                  : `${MATCH_REASON[a.match.reason ?? 'weak_peak']} Without a placement for each piece, the gap between them cannot be measured.`
                : 'Not measured. A gap is measured between the pieces either side of a cut, and no cut was detected.'}
            </p>
          </div>
        )}
      </section>

      <section id="when" className="section" aria-labelledby="when-h">
        <h2 id="when-h" className="h2">
          <span className="h2__no">4</span>When was it recorded?
        </h2>
        <div className="prose">
          {!matchDone ? (
            <p className="muted">Matching against grid records.</p>
          ) : timing ? (
            <p>
              {backJoints.length
                ? `Piece 1 fits the ${timing.first.cand.area} record from ${fmtTime(timing.recordingStartUtc)} on ${fmtDate(timing.recordingStartUtc)}; the table in section 3 gives each piece its own time, because repeated audio has no single start.`
                : `If it was recorded on ${fmtDate(timing.recordingStartUtc)}, it started at ${fmtTime(timing.recordingStartUtc)}: a candidate start, to the record's resolution of ${plural(timing.resolutionSec, 'second')}.`}{' '}
              {pieces.length
                ? `Piece 1 stands out at z ${fmtZ(pieces[0]!.cand.zScore)}${
                    pieces.length === 2
                      ? ` and piece 2 at z ${fmtZ(pieces[1]!.cand.zScore)}`
                      : pieces.length > 2
                        ? `, the others at z ${range(
                            pieces.slice(1).map((p) => p.cand.zScore),
                            fmtZ,
                          )}`
                        : ''
                  } among the alignments tried.`
                : `It stands out at z ${fmtZ(timing.first.cand.zScore)} among the ${fmtInt(offsetsTried(a))} alignments tried.`}{' '}
              {searched &&
                `Only ${searchedSpan(searched)} was searched, so a match on another day cannot be ruled out.`}{' '}
              No chance-match probability is given: the z scale has not been calibrated against
              casework, and among {fmtInt(offsetsTried(a))} alignments one will always score
              highest. The readings come from overlapping frames, which makes r and z look stronger
              than independent samples would.
            </p>
          ) : (
            <p>
              {MATCH_REASON[a.match.reason ?? 'weak_peak']}{' '}
              {a.match.reason === 'no_reference_for_grid' &&
                hz === 60 &&
                'Open per-second grid records exist mainly for 50 Hz grids, so 60 Hz recordings get the grid and cut checks only.'}
              {searched &&
                ` Searched ${searchedSpan(searched)}, ${fmtInt(offsetsTried(a))} alignments.`}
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
                The recording placed where it fits on the {timing.first.cand.area} grid record,
                recording solid and record dashed.{' '}
              </>
            }
            mean={mean}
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
                  label={`The whole recording laid on its best single alignment, from ${fmtTime(whole.startUtc)}; after ${fmtClock(firstCut.timeSec)} the curves part.`}
                />
                <figcaption className="caption">
                  <b>Fig. 4.</b> The whole recording laid on one alignment from{' '}
                  {fmtTime(whole.startUtc)} (r {fmtR(whole.cand.correlation)}). The curves agree
                  until the cut at {fmtClock(firstCut.timeSec)}, then part; the hatched area is
                  where this alignment no longer fits. Across a cut one alignment cannot be right,
                  so the per-piece placements above are the basis for the time, and this is shown
                  for comparison only.
                </figcaption>
              </figure>
            )}
            <Candidates a={a} spliced={spliced} />
          </details>
        )}
      </section>

      {complete && <Appendix d={d} a={a} timing={timing} series={series.data ?? null} />}
    </ReportFrame>
  );
}

function PiecesTable({ pieces, joints, res }: { pieces: Piece[]; joints: Joint[]; res: number }) {
  return (
    <>
      <p className="table-caption">Each piece matched on its own; times UTC.</p>
      <div className="scroller" role="region" aria-label="Pieces" tabIndex={0}>
        <table className="table stack">
          <thead>
            <tr>
              <th scope="col">Piece</th>
              <th scope="col">In the recording</th>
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
                  <td data-label="In the recording" className="nowrap num-text">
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
                        {shift(Math.round(j.shiftSec), res)}, {JOINT_WORD[j.kind]}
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
  mean,
}: {
  a: AnalyzeResult;
  stretches: Stretch[];
  series: ReturnType<typeof useReferenceSeries>;
  cursor: number | null;
  onCursor: (v: number | null) => void;
  fig: number;
  caption: ReactNode;
  mean: number | null;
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
          mean={mean}
        />
      ) : (
        <p className="reserve">
          {series.isError
            ? 'The grid record for this stretch could not be read.'
            : 'Reading the grid record…'}
        </p>
      )}
      <figcaption className="caption">
        <b>Fig. {fig}.</b> {caption}The record is averaged over {fmtInt(a.enf.frameSec)}&nbsp;s, the
        length of each recording reading. Below, the recording minus the record.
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
  const rivals = top
    ? a.match.candidates.slice(1).filter((c) => c.correlation > top.correlation)
    : [];
  const rival = rivals[0];
  return (
    <div className="candidates">
      <p className="table-caption">
        {s ? `${s.area} record, ${searchedSpan(s)}. ` : ''}Whole-recording placements, ranked by z,
        how far each stands out from the {fmtInt(offsetsTried(a))} tried. Start is the
        recording&rsquo;s first instant, UTC.
      </p>
      <div className="scroller" role="region" aria-label="Placements considered" tabIndex={0}>
        <table className="table table--dense">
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
                  <td className="num">
                    {fmtR(c.correlation)}
                    {higher && <span className="flag"> higher r</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rival && top && (
        <p className="footnote footnote--plain">
          The placement from {fmtTime(start(rival))} has a higher r ({fmtR(rival.correlation)}) than
          the top one ({fmtR(top.correlation)}) but stands out less (z {fmtZ(rival.zScore)} against{' '}
          {fmtZ(top.zScore)}): its neighbouring placements fit almost as well, so it does not single
          out one moment.{' '}
          {spliced
            ? 'Neither is the basis for the time above, which comes from placing each piece on its own; across a cut, no whole-recording alignment can fit throughout.'
            : 'Ranking by z is the engine’s rule; a reviewer weighing r instead should consider this placement.'}
        </p>
      )}
      <p className="footnote">
        Ranked by z rather than r. A smooth stretch of hum can reach a high r at many neighbouring
        placements, so r alone does not single one out; z measures how far a placement stands clear
        of every other one tried.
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

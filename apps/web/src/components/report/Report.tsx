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
  stronger,
  type Timing,
  timingOf,
  wholePlacement,
} from '../../lib/report';
import { gradeCut, gradeGrid, type Strength, thresholdsOf } from '../../lib/strength';
import { Appendix } from './Appendix';
import { ClockFigure, meanDifference, type Stretch } from './ClockFigure';
import { Exhibit } from './Exhibit';
import { cutLabel, HumFigure, sigmaVisible } from './HumFigure';
import { Listen } from './Listen';
import { OverlayFigure } from './OverlayFigure';
import { ClaimLine, GridTable, gridBasis, StrengthWord, Verdict } from './parts';
import { Progress } from './Progress';
import { ReportFrame, type TocEntry } from './ReportFrame';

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

/** Plain words first, the statistic in brackets. */
export function cutBasis(cuts: Discontinuity[]): string {
  const zs = cuts.map((c) => c.zScore).filter((z): z is number => z !== null);
  const z = zs.length ? ` (z ${range(zs, fmtZ)})` : '';
  if (cuts.length === 1) {
    const d = cuts[0]!;
    if (d.phaseJumpRad !== null)
      return `The hum's phase jumps ${fmtDegrees(d.phaseJumpRad)} at once, far beyond its normal second-to-second wobble${z}`;
    if (d.magnitudeHz !== null)
      return `The hum's frequency steps ${fmtMilliHz(d.magnitudeHz, 1, true)} at once, far beyond its normal wobble${z}`;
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
  return `${parts.join(' and ')}, each far beyond the hum's normal wobble${z}`;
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

/** "2:00" when every gap is the same length to the second, else "2:00 to 2:01". */
function eachGap(joints: Joint[]): string {
  return range(
    joints.map((j) => Math.abs(j.shiftSec)),
    (v) => fmtClock(v),
  );
}

const PART_LABEL: Record<ClaimPart['part'], string> = {
  place: 'Place',
  unedited: 'Unedited',
  time: 'Time',
};

interface Row {
  id: string;
  href?: string;
  q: string;
  value: ReactNode;
  sub?: string;
  basis: ReactNode;
  strength: Strength | null;
  claim?: ClaimPart | { notClaimed: ClaimPart['part'] } | null;
  pending?: boolean;
}

function Findings({ rows, withClaim }: { rows: Row[]; withClaim: boolean }) {
  return (
    <table className="table findings stack">
      <caption className="sr-only">Findings</caption>
      <thead>
        <tr>
          <th scope="col">Question</th>
          <th scope="col">Finding</th>
          <th scope="col">Basis</th>
          {withClaim && <th scope="col">Claim</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const against = !!r.claim && 'verdict' in r.claim && r.claim.verdict === 'contradicts';
          return (
            <tr
              key={r.id}
              className={`${against ? 'is-against' : ''}${r.pending ? ' is-pending' : ''}`}
            >
              <th scope="row" className="findings__q">
                <a href={`#${r.href ?? r.id}`}>{r.q}</a>
              </th>
              <td className="findings__finding">
                <span className="findings__value">{r.value}</span>
                {r.sub && <small>{r.sub}</small>}
                {r.strength && (
                  <>
                    <span className="sr-only">, strength: </span>
                    <StrengthWord s={r.strength} />
                  </>
                )}
              </td>
              <td className="findings__basis">
                {typeof r.basis === 'string' ? keepUnits(r.basis) : r.basis}
              </td>
              {withClaim && (
                <td className="findings__claim">
                  {r.claim && 'notClaimed' in r.claim ? (
                    <span className="muted">{PART_LABEL[r.claim.notClaimed]}: not claimed.</span>
                  ) : r.claim ? (
                    <Verdict p={r.claim} />
                  ) : null}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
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
  const graded = cuts.map((c) => gradeCut(c, t));
  const searched = a.match.searched[0] ?? null;
  const entered = claimEntered(d.claim);
  const claimFor = (part: ClaimPart['part']): Row['claim'] => {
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
  const pending = (id: string, q: string, href?: string): Row => ({
    id,
    href,
    q,
    value: <span className="dots">···</span>,
    basis: 'Matching against grid records',
    strength: null,
    pending: true,
  });

  const rows: Row[] = [
    {
      id: 'grid',
      q: 'Which grid?',
      value: `${hz} Hz`,
      basis: gridBasis(a.grid, t),
      strength: gradeGrid(a.grid, t).strength,
      claim: claimFor('place'),
    },
    cuts.length
      ? {
          id: 'cut',
          q: 'Was it cut?',
          value:
            cuts.length === 1
              ? `Yes, at ${fmtClock(cuts[0]!.timeSec)}`
              : `Yes, ${cuts.length} times`,
          sub: cuts.length > 1 ? `first at ${fmtClock(cuts[0]!.timeSec)}` : undefined,
          basis: cutBasis(cuts),
          strength: graded.map((g) => g.strength).reduce(stronger),
          claim: claimFor('unedited'),
        }
      : {
          id: 'cut',
          q: 'Was it cut?',
          value: 'No cut found',
          basis: a.edits.largestPhaseStep
            ? `The largest phase step is ${fmtDegrees(a.edits.largestPhaseStep.phaseJumpRad)} (z ${fmtZ(a.edits.largestPhaseStep.zScore)}); a cut is reported from z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)}`
            : `No phase step reaches z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)}`,
          strength: null,
          claim: claimFor('unedited'),
        },
  ];

  const spliced = !!timing && timing.joints.length > 0;
  if (!matchDone) rows.push(pending('missing', 'What is missing?', 'cut'));
  else if (spliced && timing) {
    const missing = timing.joints.filter((j) => j.kind === 'missing');
    rows.push({
      id: 'missing',
      q: 'What is missing?',
      value: missing.length
        ? missing.length === 1
          ? `${fmtClock(timing.missingSec ?? 0)} ±${2 * timing.resolutionSec} s`
          : `${fmtClock(timing.missingSec ?? 0)} in ${missing.length} gaps`
        : 'No gap found',
      sub:
        missing.length > 1
          ? `each ${eachGap(missing)} ±${2 * timing.resolutionSec} s`
          : missing.length
            ? 'between the pieces'
            : undefined,
      basis: missing.length
        ? missing.length === 1
          ? `Piece ${missing[0]!.to} lands ${fmtClock(missing[0]!.shiftSec)} later on the grid record than continuous playback from piece ${missing[0]!.from} would put it`
          : `At ${plural(missing.length, 'join')} the next piece lands later on the grid record than continuous playback would put it; the gaps add up`
        : 'Every piece follows on from the one before it on the grid record',
      strength: missing.length ? timing.missingStrength : null,
    });
    const back = timing.joints.filter((j) => j.kind === 'repeated' || j.kind === 'reordered');
    if (back.length) {
      rows.push({
        id: 'repeated',
        href: 'missing',
        q: 'Is any audio repeated?',
        value:
          timing.repeatedJoints > 0
            ? `Yes, at ${plural(timing.repeatedJoints, 'join')}`
            : `Out of order at ${plural(timing.reorderedJoints, 'join')}`,
        sub: `jumps back ${eachGap(back)} each`,
        basis:
          timing.repeatedJoints > 0
            ? 'Later pieces land on grid time an earlier piece already covers, so the same stretch of audio appears more than once'
            : 'Later pieces land earlier on the grid record than the pieces before them',
        strength: timing.missingStrength,
      });
    }
  } else if (cuts.length) {
    rows.push({
      id: 'missing',
      href: 'cut',
      q: 'What is missing?',
      value: 'Cannot tell',
      basis: timing
        ? 'The pieces either side of the cut could not each be placed on the grid record'
        : MATCH_REASON[a.match.reason ?? 'weak_peak'],
      strength: null,
    });
  } else {
    rows.push({
      id: 'missing',
      href: 'cut',
      q: 'What is missing?',
      value: 'No gap found',
      basis: 'With no cut there are no pieces to measure a gap between',
      strength: null,
    });
  }

  if (!matchDone) rows.push(pending('when', 'When was it recorded?'));
  else if (timing) {
    const best = timing.first.cand;
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: fmtTime(timing.recordingStartUtc),
      sub: `${fmtDate(timing.recordingStartUtc)}; a candidate start, to the record's ${timing.resolutionSec} s resolution`,
      basis: `${timing.pieces.length ? 'Piece 1 fits' : 'Fits'} the ${best.area} record better than any other alignment tried (z ${fmtZ(best.zScore)} among ${fmtInt(offsetsTried(a))}; r ${fmtR(best.correlation)}). Only ${searched ? searchedSpan(searched) : 'the record held here'} was searched`,
      strength: timing.first.graded.strength,
      claim: claimFor('time'),
    });
  } else {
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: 'Cannot tell',
      basis: MATCH_REASON[a.match.reason ?? 'weak_peak'],
      strength: null,
      claim: claimFor('time'),
    });
  }
  return rows;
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
  const graded = cuts.map((c) => ({ c, g: gradeCut(c, t) }));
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

  const toc: TocEntry[] = [
    { id: 'findings', label: 'Findings' },
    { id: 'grid', no: 1, label: 'Which grid?' },
    { id: 'cut', no: 2, label: 'Was it cut?' },
    ...(spliced ? [{ id: 'missing', no: 3, label: 'What is missing?' }] : []),
    { id: 'when', no: spliced ? 4 : 3, label: 'When was it recorded?' },
    ...(complete
      ? [
          { id: 'limits', label: 'Limits' },
          { id: 'method', label: 'Method' },
        ]
      : []),
  ];

  const sigmaShows = sigmaVisible(a);
  const sigma = a.quality.frameErrorHz;
  const firstCut = cuts[0];

  return (
    <ReportFrame d={d} toc={toc} actions={complete}>
      {!complete && <Progress d={d} inline />}
      <Exhibit d={d} a={a} series={series.data ?? null} />
      <ClaimLine d={d} />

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
        />
        <figcaption className="caption">
          <b>Fig. 1.</b> The frequency of the {hz}&nbsp;Hz hum through the recording, one reading
          per second ({plural(a.enf.freqHz.filter((v) => v !== null).length, 'reading')}).{' '}
          {sigma !== null &&
            (sigmaShows
              ? `The shaded band is ±1σ frame error (±${fmtMilliHz(sigma)}).`
              : `The ±1σ frame error is ±${fmtMilliHz(sigma)}, narrower than the line at this scale.`)}{' '}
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
                    <th scope="col">Strength</th>
                    <th scope="col">Listen</th>
                  </tr>
                </thead>
                <tbody>
                  {graded.map(({ c, g }) => (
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
                      <td data-label="Strength">
                        <StrengthWord s={g.strength} />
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
              No cut found. Mains hum keeps a steady phase from one second to the next, and nowhere
              in this recording does it jump far enough to report.
              {a.edits.largestPhaseStep &&
                ` The largest phase step is ${fmtDegrees(a.edits.largestPhaseStep.phaseJumpRad)} at ${fmtClock(a.edits.largestPhaseStep.timeSec)}, z ${fmtZ(a.edits.largestPhaseStep.zScore)}; a cut is reported from z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)}.`}{' '}
              A cut that lands in phase can still be missed, so this is weaker evidence than a
              break.
            </p>
          </div>
        )}
        <p className="footnote">
          <b>z</b> is how far a value stands out from the ordinary, here the hum&rsquo;s
          second-to-second wobble, counted in robust standard deviations (taken from the median, so
          one big step does not stretch the scale). A phase step is reported above z{' '}
          {fmtNum(t.phaseZ, 0)} and {fmtDegrees(t.phaseMinRad)}.
        </p>
      </section>

      {spliced && timing && (
        <section id="missing" className="section" aria-labelledby="missing-h">
          <h2 id="missing-h" className="h2">
            <span className="h2__no">3</span>What is missing?
          </h2>
          <div className="prose">
            <p>
              {pieces.length === 2
                ? `Each piece either side of the cut was placed on the ${timing.first.cand.area} grid record on its own.`
                : `Each of the ${pieces.length} pieces between the cuts was placed on the ${timing.first.cand.area} grid record on its own.`}{' '}
              {missingJoints.length === 1 && pieces.length === 2
                ? `The second piece lands ${fmtClock(missingJoints[0]!.shiftSec)} later than continuous playback from the first would put it, so about that much time is not in the file.`
                : missingJoints.length
                  ? `At ${plural(missingJoints.length, 'join')} the next piece lands later than continuous playback would put it: ${fmtClock(timing.missingSec ?? 0)} in all is not in the file.`
                  : ''}{' '}
              {backJoints.length > 0 &&
                (timing.repeatedJoints > 0
                  ? `At ${plural(backJoints.length, 'join')} the next piece jumps back ${eachGap(backJoints)}, onto grid time an earlier piece already covers, so that audio is repeated.`
                  : `At ${plural(backJoints.length, 'join')} the next piece lands earlier than the one before it, so the pieces are out of order.`)}{' '}
              The hum cannot say whether missing time was removed, paused or recorded separately.
            </p>
          </div>
          <PiecesTable pieces={pieces} joints={timing.joints} res={timing.resolutionSec} />
          <p className="footnote">
            <b>Match (r)</b> is correlation, 1.000 when the curves move identically.{' '}
            <b>Stands out (z)</b> is how far this placement stands out from every other one tried. A
            match needs z {fmtNum(t.matchZ, 0)} and r {fmtR(t.matchCorrelation, 2)}.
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
                placed where each fits on the {timing.first.cand.area} grid record, recording solid
                and record dashed.{' '}
                {missingJoints.length > 0 &&
                  'The shaded band is time the record covers and the recording does not. '}
              </>
            }
            mean={mean}
          />
        </section>
      )}

      <section id="when" className="section" aria-labelledby="when-h">
        <h2 id="when-h" className="h2">
          <span className="h2__no">{spliced ? 4 : 3}</span>When was it recorded?
        </h2>
        <div className="prose">
          {!matchDone ? (
            <p className="muted">Matching against grid records.</p>
          ) : timing ? (
            <p>
              The recording starts at {fmtTime(timing.recordingStartUtc)} on{' '}
              {fmtDate(timing.recordingStartUtc)}: a candidate start, to the record&rsquo;s
              resolution of {plural(timing.resolutionSec, 'second')}.{' '}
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
              highest.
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
                  until the cut at {fmtClock(firstCut.timeSec)}, then part. Across a cut one
                  alignment cannot be right, so the per-piece placements above are the basis for the
                  time, and this is shown for comparison only.
                </figcaption>
              </figure>
            )}
            <Candidates a={a} />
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
                  <td data-label="Piece">{i + 1}</td>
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
                  <td data-label="Join before">
                    {i === 0 ? (
                      <span className="muted">first piece</span>
                    ) : !j ? (
                      <span className="muted">cannot tell</span>
                    ) : j.kind === 'continuous' ? (
                      'continuous'
                    ) : (
                      `${shift(j.shiftSec, res)}, ${JOINT_WORD[j.kind]}`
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
        length of each recording reading. Below, the recording minus the record
        {mean !== null ? `: mean absolute difference ${fmtMilliHz(mean)}` : ''}.
      </figcaption>
    </figure>
  );
}

function Candidates({ a }: { a: AnalyzeResult }) {
  const [all, setAll] = useState(false);
  const shown = all ? a.match.candidates : a.match.candidates.slice(0, 3);
  const s = a.match.searched[0];
  const start = (c: (typeof shown)[number]) =>
    new Date(Date.parse(c.startUtc) - (c.alignSec ?? a.enf.timesSec[0] ?? 0) * 1000).toISOString();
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
              return (
                <tr key={c.rank}>
                  <td className="num">{fmtZ(c.zScore)}</td>
                  <td className="num">{next ? fmtZ(c.zScore - next.zScore) : 'last'}</td>
                  <td className="nowrap">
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
        Ranked by z rather than r. A smooth stretch of hum can reach a high r at many neighbouring
        placements, so r alone does not single one out; z measures how far a placement stands clear
        of every other one tried. A higher r with a lower z is a placement that many others nearly
        equal.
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

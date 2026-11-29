import {
  type AnalyzeResult,
  type CaseDetail,
  checkClaim,
  type Discontinuity,
  GRID_REGIONS,
} from '@ear-witness/contracts';
import { useState } from 'react';
import { useReferenceSeries } from '../../api/queries';
import { MATCH_REASON } from '../../lib/copy';
import {
  fmtClock,
  fmtDate,
  fmtDegrees,
  fmtInt,
  fmtMilliHz,
  fmtNum,
  keepUnits,
  fmtR,
  fmtTime,
  fmtZ,
  plural,
} from '../../lib/format';
import {
  offsetsTried,
  type Piece,
  runnerUp,
  searchedSpan,
  stepDone,
  type Timing,
  timingOf,
  wholePlacement,
} from '../../lib/report';
import { gradeCut, gradeGrid, type Strength, thresholdsOf } from '../../lib/strength';
import { ClockFigure, meanDifference, type Stretch } from './ClockFigure';
import { cutLabel, HumFigure, sigmaVisible } from './HumFigure';
import { Listen } from './Listen';
import { OverlayFigure } from './OverlayFigure';
import { ClaimCheck, GridTable, gridBasis, StrengthWord } from './parts';
import { Appendix } from './Appendix';
import { Progress } from './Progress';
import { ReportFrame, type TocEntry } from './ReportFrame';

const TIME_PAD_BEFORE = 120;
const TIME_PAD_AFTER = 90;

function cutsOf(a: AnalyzeResult): Discontinuity[] {
  return a.edits.discontinuities;
}

/** One sentence for the lede: the findings and their limit, in the order of the table. */
export function ledeOf(a: AnalyzeResult, timing: Timing | null, matchDone: boolean): string {
  const hz = a.grid.nominalHz;
  const cuts = cutsOf(a);
  const first: string[] = [];
  if (cuts.length === 0) first.push(`The ${hz} Hz hum runs without a break`);
  else if (cuts.length === 1) {
    const at = fmtClock(cuts[0]!.timeSec);
    first.push(
      timing?.missingSec && timing.missingSec >= 1
        ? `The recording was cut at ${at}, and about ${fmtClock(timing.missingSec)} is missing between the pieces`
        : `The recording was cut at ${at}`,
    );
  } else {
    first.push(
      `The hum breaks ${cuts.length} times, at ${cuts.map((c) => fmtClock(c.timeSec)).join(', ')}`,
    );
  }
  let second = '';
  if (!matchDone) second = '';
  else if (timing) {
    const span = a.match.searched[0] ? searchedSpan(a.match.searched[0]) : '';
    const who = cuts.length ? `Its ${hz} Hz hum fits` : 'It fits';
    second = `${who} the ${timing.first.cand.area} grid record from ${fmtTime(timing.recordingStartUtc, false)} on ${fmtDate(timing.recordingStartUtc)}, a candidate time rather than proof: only ${span || 'the record held here'} was searched.`;
  } else {
    const reason = a.match.reason;
    second =
      reason === 'no_reference_for_grid'
        ? `It cannot be timed: this station holds no ${hz} Hz grid record.`
        : reason === 'no_reference_in_range'
          ? 'It cannot be timed: this station holds no grid record for the time searched.'
          : reason === 'clip_too_short'
            ? 'It is too short to place in time.'
            : 'No time on the grid record stands out as a match.';
  }
  return keepUnits(`${first.join('')}.${second ? ` ${second}` : ''}`);
}

function cutBasis(d: Discontinuity): string {
  if (d.phaseJumpRad !== null)
    return `phase jumps ${fmtDegrees(d.phaseJumpRad)}, far outside the hum's usual wobble (robust z ${fmtZ(d.zScore ?? 0)})`;
  if (d.magnitudeHz !== null)
    return `frequency steps ${fmtMilliHz(d.magnitudeHz, 1, true)} (robust z ${fmtZ(d.zScore ?? 0)})`;
  return `the hum drops out for ${fmtInt(Math.round(d.gapSec ?? 0))} s`;
}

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

interface Row {
  id: string;
  q: string;
  value: React.ReactNode;
  sub?: string;
  basis: React.ReactNode;
  strength: Strength | null | 'pending';
  flagged?: boolean;
}

function Findings({ rows }: { rows: Row[] }) {
  return (
    <table className="table findings stack" aria-describedby="findings-note">
      <caption className="sr-only">Findings</caption>
      <thead>
        <tr>
          <th scope="col">Question</th>
          <th scope="col">Finding</th>
          <th scope="col">Basis</th>
          <th scope="col">Strength</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr
            key={r.id}
            className={`${r.flagged ? 'is-flagged' : ''}${r.strength === 'pending' ? ' is-pending' : ''}`}
          >
            <td className="findings__q">
              <a href={`#${r.id}`}>{r.q}</a>
            </td>
            <td>
              <span className={`findings__value${r.flagged ? ' alarm' : ''}`}>
                {r.value}
                {r.sub && <small>{r.sub}</small>}
              </span>
            </td>
            <td className="findings__basis" data-label="Basis">
              {typeof r.basis === 'string' ? keepUnits(r.basis) : r.basis}
            </td>
            <td data-label="Strength">
              {r.strength === 'pending' ? (
                <span className="dots">···</span>
              ) : (
                <StrengthWord s={r.strength} />
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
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
          label: `piece ${i + 1}, ${fmtClock(p.startSec)} to ${fmtClock(p.endSec)} ↔ ${fmtTime(p.startUtc)}${p.shiftSec ? ` (${p.shiftSec > 0 ? '+' : ''}${fmtClock(Math.round(p.shiftSec))})` : ''}`,
          short: `piece ${i + 1} ↔ ${fmtTime(p.startUtc).replace(' UTC', '')}`,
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

  const cuts = cutsOf(a);
  const grid = gradeGrid(a.grid, t);
  const graded = cuts.map((c) => ({ c, g: gradeCut(c, t) }));
  const claimParts = complete ? checkClaim(d.claim, d.gridHz, d.enfDetected, d.brief) : null;
  const hz = a.grid.nominalHz!;
  const searched = a.match.searched[0] ?? null;
  const whole = wholePlacement(a);
  const pieces: Piece[] = timing?.pieces ?? [];
  const spliced = pieces.length >= 2 && timing?.missingSec !== null;
  const mean = series.data && stretches.length ? meanDifference(a, stretches, series.data) : null;

  const jump = (sec: number) => {
    setCursor(sec);
    document.getElementById('fig-1')?.scrollIntoView({ block: 'start' });
  };

  const rows: Row[] = [
    {
      id: 'grid',
      q: 'Which grid?',
      value: `${hz} Hz`,
      basis: gridBasis(a.grid),
      strength: grid.strength,
    },
    cuts.length
      ? {
          id: 'cut',
          q: 'Was it cut?',
          value:
            cuts.length === 1
              ? `Yes, at ${fmtClock(cuts[0]!.timeSec)}`
              : `Yes, ${cuts.length} times`,
          basis: cutBasis(cuts[0]!),
          strength: graded.map((x) => x.g.strength).reduce((m, s) => (order(s) > order(m) ? s : m)),
          flagged: true,
        }
      : {
          id: 'cut',
          q: 'Was it cut?',
          value: 'No break found',
          basis: a.edits.largestPhaseStep
            ? `largest phase step ${fmtDegrees(a.edits.largestPhaseStep.phaseJumpRad)} (robust z ${fmtZ(a.edits.largestPhaseStep.zScore)}); a cut is reported from z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)}`
            : `no phase step above robust z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)}`,
          strength: null,
        },
  ];
  if (spliced && timing) {
    rows.push({
      id: 'missing',
      q: 'What is missing?',
      value: `${fmtClock(timing.missingSec ?? 0)} ±${2 * timing.resolutionSec} s`,
      sub: 'between the pieces',
      basis: `piece 2 sits ${fmtClock(timing.missingSec ?? 0)} later on the grid record than continuous playback would put it`,
      strength: timing.missingStrength,
      flagged: true,
    });
  }
  if (!matchDone) {
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: <span className="dots">···</span>,
      basis: 'Matching against grid records',
      strength: 'pending',
    });
  } else if (timing) {
    const best = timing.first.cand;
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: `${fmtTime(timing.recordingStartUtc)} ±${timing.resolutionSec} s`,
      sub: `${fmtDate(timing.recordingStartUtc)}, a candidate`,
      basis: `${pieces.length ? 'piece 1 ' : ''}stands out ${fmtZ(best.zScore)}σ among ${fmtInt(offsetsTried(a))} alignments (r ${fmtR(best.correlation)}); searched only ${searched ? searchedSpan(searched) : 'the record held here'}`,
      strength: timing.first.graded.strength,
    });
  } else {
    rows.push({
      id: 'when',
      q: 'When was it recorded?',
      value: "Can't tell",
      basis: MATCH_REASON[a.match.reason ?? 'weak_peak'],
      strength: 'not established',
    });
  }

  const toc: TocEntry[] = [
    { id: 'findings', label: 'Findings' },
    { id: 'grid', no: 1, label: 'Which grid?' },
    { id: 'cut', no: 2, label: 'Was it cut?' },
    ...(spliced ? [{ id: 'missing', no: 3, label: 'What is missing?' }] : []),
    { id: 'when', no: spliced ? 4 : 3, label: 'When was it recorded?' },
    { id: 'limits', label: 'Limits' },
    { id: 'method', label: 'Method' },
  ];

  const sigmaShows = sigmaVisible(a);
  const sigma = a.quality.frameErrorHz;
  const firstCut = cuts[0];

  return (
    <ReportFrame d={d} toc={complete ? toc : null}>
      {!complete && <Progress d={d} inline />}
      <ClaimCheck d={d} parts={claimParts} />
      {complete && <p className="lede report__lede">{ledeOf(a, timing, matchDone)}</p>}

      <section id="findings" className="findings-wrap" aria-label="Findings">
        <div className="block">
          <Findings rows={rows} />
          <p id="findings-note" className="note">
            <b>Strength</b> is one scale for every finding, computed from how far the measurement
            clears the engine&rsquo;s own threshold: decisive, strong, moderate, or not established.
            Finding that something is absent is not graded.
          </p>
        </div>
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
          <b>Fig. 1.</b>{' '}
          {a.humBand
            ? 'Above, the hum band as a spectrogram, darkest where the hum is strongest; below, '
            : ''}
          the frequency of the {hz} Hz hum through the recording, one reading per second (
          {plural(a.enf.freqHz.filter((v) => v !== null).length, 'reading')}).{' '}
          {sigma !== null &&
            (sigmaShows
              ? `The shaded band is ±1σ frame error (±${fmtMilliHz(sigma)}).`
              : `The ±1σ frame error is ±${fmtMilliHz(sigma)}, narrower than the line at this scale.`)}{' '}
          {firstCut && firstCut.phaseJumpRad !== null && (
            <>
              At {fmtClock(firstCut.timeSec)} the hum&rsquo;s phase jumps by{' '}
              {fmtDegrees(firstCut.phaseJumpRad)}, which continuous audio cannot do.
            </>
          )}
        </figcaption>
      </figure>

      <section id="grid" className="section block" aria-labelledby="grid-h">
        <h2 id="grid-h" className="h2">
          <span className="h2__no">1</span>Which grid?
        </h2>
        <div className="prose">
          <p>
            The hum is consistent with a {hz} Hz grid and rules out countries on{' '}
            {hz === 50 ? 60 : 50} Hz. A grid spans many countries, so the hum names a frequency, not
            a place.
            {timing &&
              ` The time below was found in the ${timing.first.cand.area} record because that is a record this station holds; it does not place the recording there.`}
          </p>
        </div>
        <div className="wide">
          <GridTable g={a.grid} t={t} id="fig-2" />
        </div>
        <p className="note">
          <b>50 Hz</b> is used in {GRID_REGIONS[50]}.
        </p>
        <p className="note">
          <b>60 Hz</b> is used in {GRID_REGIONS[60]}.
        </p>
      </section>

      <section id="cut" className="section block" aria-labelledby="cut-h">
        <h2 id="cut-h" className="h2">
          <span className="h2__no">2</span>Was it cut?
        </h2>
        {cuts.length ? (
          <>
            <div className="prose">
              <p>
                Mains hum keeps a steady phase from one second to the next. Where two pieces of
                audio are joined, it jumps.{' '}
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
                      Robust z
                    </th>
                    <th scope="col">Strength</th>
                    <th scope="col">Listen</th>
                  </tr>
                </thead>
                <tbody>
                  {graded.map(({ c, g }) => (
                    <tr key={c.timeSec} className="is-flagged">
                      <td data-label="At" className="nowrap">
                        <button
                          type="button"
                          className="linkbtn alarm"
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
                      <td data-label="Robust z" className="num">
                        {c.zScore === null ? '—' : fmtZ(c.zScore)}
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
              No break. Mains hum keeps a steady phase from one second to the next, and nowhere in
              this recording does it jump far enough to report.
              {a.edits.largestPhaseStep &&
                ` The largest phase step is ${fmtDegrees(a.edits.largestPhaseStep.phaseJumpRad)} at ${fmtClock(a.edits.largestPhaseStep.timeSec)}, robust z ${fmtZ(a.edits.largestPhaseStep.zScore)}; a cut is reported from z ${fmtNum(t.phaseZ, 0)} and ${fmtDegrees(t.phaseMinRad)}.`}{' '}
              A cut that lands in phase can still be missed, so this is weaker evidence than a
              break.
            </p>
          </div>
        )}
        <p className="note">
          <b>Robust z</b> is how far a step stands out from the hum&rsquo;s ordinary
          second-to-second wobble, measured in robust standard deviations. A phase break is reported
          above z {fmtNum(t.phaseZ, 0)} and {fmtDegrees(t.phaseMinRad)}.
        </p>
      </section>

      {spliced && timing && (
        <section id="missing" className="section block" aria-labelledby="missing-h">
          <h2 id="missing-h" className="h2">
            <span className="h2__no">3</span>What is missing?
          </h2>
          <div className="prose">
            <p>
              Each piece either side of the cut was placed on the {timing.first.cand.area} grid
              record on its own. The second piece lands {fmtClock(timing.missingSec ?? 0)} later
              than continuous playback from the first would put it, so about that much time is not
              in the file. The hum cannot say whether that time was removed, paused or recorded
              separately.
            </p>
          </div>
          <PiecesTable pieces={pieces} res={timing.resolutionSec} />
          <p className="note">
            <b>r</b> is correlation, 1.000 when the curves move identically. <b>z</b> is how far
            this placement stands out from every other one tried; a match needs z{' '}
            {fmtNum(t.matchZ, 0)} and r {fmtR(t.matchCorrelation, 2)}.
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
                The two pieces of the recording placed where each fits on the{' '}
                {timing.first.cand.area} grid record. The shaded band is time the record covers and
                the recording does not.
              </>
            }
            mean={mean}
          />
        </section>
      )}

      <section id="when" className="section block" aria-labelledby="when-h">
        <h2 id="when-h" className="h2">
          <span className="h2__no">{spliced ? 4 : 3}</span>When was it recorded?
        </h2>
        <div className="prose">
          {timing ? (
            <p>
              The recording starts at {fmtTime(timing.recordingStartUtc)} on{' '}
              {fmtDate(timing.recordingStartUtc)}, ±{timing.resolutionSec} s at the record&rsquo;s
              one-second resolution.{' '}
              {pieces.length
                ? `Piece 1 stands out ${fmtZ(pieces[0]!.cand.zScore)}σ${pieces[1] ? ` and piece 2 ${fmtZ(pieces[1].cand.zScore)}σ` : ''} among the alignments tried.`
                : `It stands out ${fmtZ(timing.first.cand.zScore)}σ among the ${fmtInt(offsetsTried(a))} alignments tried${runnerUp(a) ? `; the next-best placement, more than five minutes away, stands out ${fmtZ(runnerUp(a)!.zScore)}σ` : ''}.`}{' '}
              {searched &&
                `Only ${searchedSpan(searched)} was searched, so a match on another day cannot be ruled out.`}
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
              <>The recording placed where it fits on the {timing.first.cand.area} grid record.</>
            }
            mean={mean}
          />
        )}
        {whole && a.match.overlay && (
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
                  until the cut at {fmtClock(firstCut.timeSec)}, then part, because the second piece
                  belongs {fmtClock(timing?.missingSec ?? 0)} later. Across a cut one alignment
                  cannot be right, so this is shown for comparison only.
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

function order(s: Strength): number {
  return ['not established', 'moderate', 'strong', 'decisive'].indexOf(s);
}

function PiecesTable({ pieces, res }: { pieces: Piece[]; res: number }) {
  return (
    <div className="scroller" role="region" aria-label="Pieces" tabIndex={0}>
      <table className="table stack">
        <caption>Each piece matched on its own; times UTC.</caption>
        <thead>
          <tr>
            <th scope="col">Piece</th>
            <th scope="col">In the recording</th>
            <th scope="col">On the grid record</th>
            <th scope="col" className="num">
              r
            </th>
            <th scope="col" className="num">
              z
            </th>
            <th scope="col">Against continuous playback</th>
          </tr>
        </thead>
        <tbody>
          {pieces.map((p, i) => {
            const end = new Date(
              Date.parse(p.startUtc) + (p.endSec - p.startSec) * 1000,
            ).toISOString();
            const gap = p.shiftSec !== null && Math.abs(p.shiftSec) >= 1;
            return (
              <tr key={p.index} className={gap ? 'is-flagged' : undefined}>
                <td data-label="Piece">{i + 1}</td>
                <td data-label="In the recording" className="nowrap">
                  {fmtClock(p.startSec)} to {fmtClock(p.endSec)}
                </td>
                <td data-label="On the grid record" className="nowrap">
                  {fmtTime(p.startUtc).replace(' UTC', '')} to {fmtTime(end).replace(' UTC', '')}
                </td>
                <td data-label="r" className="num">
                  {fmtR(p.cand.correlation)}
                </td>
                <td data-label="z" className="num">
                  {fmtZ(p.cand.zScore)}
                </td>
                <td data-label="Against playback">
                  {p.shiftSec === null ? (
                    <span className="muted">first piece</span>
                  ) : gap ? (
                    <span className="alarm">
                      {p.shiftSec > 0 ? '+' : '−'}
                      {fmtClock(Math.abs(p.shiftSec))} ±{2 * res} s,{' '}
                      {p.shiftSec > 0 ? 'material missing' : 'material repeated'}
                    </span>
                  ) : (
                    'continuous'
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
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
  caption: React.ReactNode;
  mean: number | null;
}) {
  return (
    <figure className="figure wide" id={`fig-${fig}`}>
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
            ? 'The grid record for this stretch could not be read from the station.'
            : 'Reading the grid record…'}
        </p>
      )}
      <figcaption className="caption">
        <b>Fig. {fig}.</b> {caption} The record is drawn dashed and averaged over{' '}
        {fmtInt(a.enf.frameSec)}&nbsp;s, the length of each recording reading; below, the difference
        between the two{mean !== null ? `, ${fmtMilliHz(mean)} on average` : ''}.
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
    <div className="scroller" role="region" aria-label="Placements considered" tabIndex={0}>
      <table className="table table--dense" style={{ maxWidth: 560, marginTop: 22 }}>
        <caption>
          {s ? `${s.area} record, ${searchedSpan(s)}` : ''}; ranked by z, how far each
          whole-recording placement stands out from the {fmtInt(offsetsTried(a))} tried. Start is
          the recording&rsquo;s first instant, UTC.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="num" aria-sort="descending">
              z ▼
            </th>
            <th scope="col">Start</th>
            <th scope="col" className="num">
              r
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <tr key={c.rank}>
              <td className="num">{fmtZ(c.zScore)}</td>
              <td className="nowrap">
                {fmtDate(start(c))}, {fmtTime(start(c))}
              </td>
              <td className="num">{fmtR(c.correlation)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {a.match.candidates.length > 3 && (
        <p className="small" style={{ marginTop: 10 }}>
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

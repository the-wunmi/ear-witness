import {
  type CaseDetail,
  checkClaim,
  claimEntered,
  type ClaimPart,
  claimPlace,
  type EngineThresholds,
  GRID_REGIONS,
  type GridResult,
} from '@ear-witness/contracts';
import { fmtDb, fmtNum, fmtSpan, keepUnits } from '../../lib/format';
import { gridMargin, type Measure } from '../../lib/strength';

/** The measured quantities a finding rests on, each beside the value the engine requires. */
export function MeasureLine({ m }: { m: Measure }) {
  return (
    <span className="measure">
      {m.readings.map((r, i) => (
        <span key={r.value} className="measure__reading">
          {i > 0 && <span aria-hidden="true">, </span>}
          {keepUnits(r.value)}
          <span className="measure__needs"> (needs {keepUnits(r.needs)})</span>
        </span>
      ))}
    </span>
  );
}

const RUN_IN: Record<ClaimPart['part'], Record<ClaimPart['verdict'], string>> = {
  place: {
    consistent: 'Consistent with the claimed place.',
    contradicts: 'Contradicts the claimed place.',
    cant_tell: 'Place cannot be checked.',
  },
  unedited: {
    consistent: 'Consistent with an unedited recording.',
    contradicts: 'Contradicts the claim that it is unedited.',
    cant_tell: 'Editing cannot be checked.',
  },
  time: {
    consistent: 'Consistent with the claimed time.',
    contradicts: 'Contradicts the claimed time.',
    cant_tell: 'Time cannot be checked.',
  },
};

/** One claimed part as a sentence: a bold run-in verdict, then the reason. */
export function Verdict({ p }: { p: ClaimPart }) {
  return (
    <span className={`verdict verdict--${p.verdict}`}>
      <b className="verdict__word">{RUN_IN[p.part][p.verdict]}</b>{' '}
      <span className="verdict__why">{keepUnits(p.reason)}</span>
    </span>
  );
}

const SHORT: Record<ClaimPart['part'], string> = {
  place: 'place',
  unedited: 'unedited',
  time: 'time',
};

const SHORT_VERDICT: Record<ClaimPart['verdict'], string> = {
  consistent: 'consistent',
  contradicts: 'contradicted',
  cant_tell: 'cannot tell',
};

/** The claim exactly as entered, quoted, then each part's verdict in a word. */
export function ClaimLine({ d }: { d: CaseDetail }) {
  const c = d.claim;
  if (!claimEntered(c)) return <p className="claimline">No claim of place or time was entered.</p>;
  const place = claimPlace(c.place);
  const asEntered = [
    place ? `recorded in ${place.name}` : null,
    c.unedited ? 'unedited' : null,
    c.time ? `made between ${fmtSpan(c.time.from, c.time.to)}` : null,
  ].filter(Boolean);
  const parts = d.status === 'completed' ? checkClaim(c, d.gridHz, d.enfDetected, d.brief) : [];
  return (
    <p className="claimline">
      Claim, as entered: <q>{asEntered.join('; ')}</q>.
      {parts.map((p) => (
        <span key={p.part}>
          {' '}
          <span
            className={p.verdict === 'contradicts' ? 'claimline__part alarm' : 'claimline__part'}
          >
            {SHORT[p.part].charAt(0).toUpperCase() + SHORT[p.part].slice(1)}{' '}
            {SHORT_VERDICT[p.verdict]}.
          </span>
        </span>
      ))}
    </p>
  );
}

/**
 * Fig. 2: harmonic levels of both families, each value with a bar on one shared dB scale. A
 * family far under the threshold at every harmonic is one line, not four empty bars.
 */
export function GridTable({ g, t, id }: { g: GridResult; t: EngineThresholds; id: string }) {
  const max = Math.max(
    t.gridMinCombinedSnrDb * 1.5,
    ...g.candidates.flatMap((c) => [c.combinedSnrDb, ...c.harmonics.map((h) => h.snrDb)]),
  );
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  const won = g.nominalHz;
  const quiet = (v: number) => v < t.gridMinCombinedSnrDb / 2;
  const cell = (v: number, mine: boolean, combined: boolean) => (
    <>
      <span className={combined ? 'num num--strong' : 'num'}>{fmtDb(v)}</span>
      <span className="bar-track" aria-hidden="true">
        <span className={`bar${mine ? '' : ' bar--other'}`} style={{ width: pct(v) }} />
        {combined && <span className="threshold" style={{ left: pct(t.gridMinCombinedSnrDb) }} />}
      </span>
    </>
  );
  return (
    <figure className="figure" id={id}>
      <div className="scroller" role="region" aria-label="Hum level by harmonic" tabIndex={0}>
        <table className="table bars stack">
          <thead>
            <tr>
              <th scope="col">Family</th>
              {['1st', '2nd', '3rd', '4th'].map((h) => (
                <th key={h} scope="col">
                  {h} harmonic
                </th>
              ))}
              <th scope="col">
                Combined: needs {fmtDb(t.gridMinCombinedSnrDb)}, and {fmtDb(t.gridMinMarginDb)} over
                the other family
              </th>
            </tr>
          </thead>
          <tbody>
            {g.candidates.map((c) => {
              const mine = c.nominalHz === won;
              const flat = !mine && c.harmonics.every((h) => quiet(h.snrDb));
              return (
                <tr key={c.nominalHz} className={flat ? 'bars__flat' : undefined}>
                  <th scope="row" className="bars__family">
                    {c.nominalHz} Hz
                  </th>
                  {flat ? (
                    <td colSpan={c.harmonics.length} data-label="Harmonics" className="muted">
                      Every harmonic at or under{' '}
                      {fmtDb(Math.max(0, ...c.harmonics.map((h) => h.snrDb)))}: no peak stands out
                      from the noise.
                    </td>
                  ) : (
                    c.harmonics.map((h) => (
                      <td key={h.harmonic} data-label={`${fmtNum(h.freqHz, 0)} Hz`}>
                        {cell(h.snrDb, mine, false)}
                      </td>
                    ))
                  )}
                  <td data-label="Combined">{cell(c.combinedSnrDb, mine, true)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <figcaption className="caption">
        <b>Fig. 2.</b> Hum at each harmonic of both mains frequencies, from one spectrum of the
        whole recording: the peak&rsquo;s height above the noise beside it, every bar on one scale
        from 0 to {fmtNum(max, 0)} dB. <b>Combined</b> is the power mean of a family&rsquo;s two
        strongest harmonics, so it sits between them and can be lower than the strongest one; a
        single noise spike is diluted rather than counted. A family must reach{' '}
        {fmtDb(t.gridMinCombinedSnrDb)} combined (the dashed mark) and beat the other by{' '}
        {fmtDb(t.gridMinMarginDb)} before a grid is called. <b>50 Hz</b> is used in{' '}
        {GRID_REGIONS[50]}. <b>60 Hz</b> is used in {GRID_REGIONS[60]}.
      </figcaption>
    </figure>
  );
}

export function gridBasis(g: GridResult, t: EngineThresholds): string {
  const { loser } = gridMargin(g);
  const other = g.nominalHz === 60 ? 50 : 60;
  return loser < t.gridMinCombinedSnrDb
    ? `Clear ${g.nominalHz} Hz hum at its harmonics, and none at ${other} Hz (Fig. 2)`
    : `${g.nominalHz} Hz hum is clear and ${other} Hz hum is weaker (Fig. 2)`;
}

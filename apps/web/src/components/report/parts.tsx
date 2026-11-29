import {
  type CaseDetail,
  type ClaimPart,
  claimPlace,
  type EngineThresholds,
  type GridResult,
} from '@ear-witness/contracts';
import { fmtDateTime, fmtDb, fmtNum, fmtTime, keepUnits } from '../../lib/format';
import { gridMargin, type Strength } from '../../lib/strength';

export function StrengthWord({ s }: { s: Strength | null }) {
  if (s === null) return <span className="strength strength--none">not graded</span>;
  return <span className={`strength${s === 'not established' ? ' strength--none' : ''}`}>{s}</span>;
}

const PART_NAME: Record<ClaimPart['part'], string> = {
  place: 'Place',
  unedited: 'Unedited',
  time: 'Time',
};

const STAMP: Record<ClaimPart['verdict'], string> = {
  consistent: 'Consistent',
  contradicts: 'Contradicts',
  cant_tell: "Can't tell",
};

/** The claim exactly as entered, then one verdict per part. Nothing is drawn when none was entered. */
export function ClaimCheck({ d, parts }: { d: CaseDetail; parts: ClaimPart[] | null }) {
  const c = d.claim;
  if (!c) return <p className="noclaim">No claim of place or time was entered.</p>;
  const place = claimPlace(c.place);
  const asEntered = [
    place ? `recorded in ${place.name}` : null,
    c.unedited ? 'unedited' : null,
    c.time ? `made between ${fmtDateTime(c.time.from)} and ${fmtTime(c.time.to, false)}` : null,
  ].filter(Boolean);
  return (
    <section className="claimcheck" aria-labelledby="claim-h">
      <h2 id="claim-h" className="sr-only">
        The claim checked against the findings
      </h2>
      <p className="claimcheck__asis">
        Claim, as entered: <q>{asEntered.join('; ')}</q>
      </p>
      {parts === null ? (
        <p className="small">Each part is checked when the report is finished.</p>
      ) : (
        <div className="claimcheck__parts">
          {parts.map((p) => (
            <div key={p.part} className={`claimpart claimpart--${p.verdict}`}>
              <p className="claimpart__name">{PART_NAME[p.part]}</p>
              <p className={`stamp stamp--${p.verdict}`}>{STAMP[p.verdict]}</p>
              <p className="claimpart__why">{keepUnits(p.reason)}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Fig. 2: harmonic levels of both families as a table, each value with a bar on one shared dB scale. */
export function GridTable({ g, t, id }: { g: GridResult; t: EngineThresholds; id: string }) {
  const max = Math.max(
    t.gridMinCombinedSnrDb * 1.5,
    ...g.candidates.flatMap((c) => [c.combinedSnrDb, ...c.harmonics.map((h) => h.snrDb)]),
  );
  const pct = (v: number) => `${Math.max(0, Math.min(100, (v / max) * 100))}%`;
  const won = g.nominalHz;
  const cell = (v: number, mine: boolean, combined: boolean) => (
    <>
      <span className={combined ? 'h3' : undefined}>{fmtDb(v)}</span>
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
              <th scope="col">Combined</th>
            </tr>
          </thead>
          <tbody>
            {g.candidates.map((c) => {
              const mine = c.nominalHz === won;
              return (
                <tr key={c.nominalHz}>
                  <th scope="row" className="bars__family">
                    {c.nominalHz} Hz
                  </th>
                  {c.harmonics.map((h) => (
                    <td key={h.harmonic} data-label={`${fmtNum(h.freqHz, 0)} Hz`}>
                      {cell(h.snrDb, mine, false)}
                    </td>
                  ))}
                  <td data-label="Combined">
                    {cell(c.combinedSnrDb, mine, true)}
                    {!mine && c.combinedSnrDb < t.gridMinCombinedSnrDb && (
                      <span className="small muted"> noise floor</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <figcaption className="caption">
        <b>Fig. 2.</b> Hum at each harmonic of both mains frequencies over the whole recording: the
        peak&rsquo;s height above the noise beside it, every bar on one scale from 0 to{' '}
        {fmtNum(max, 0)} dB. The dashed mark is {fmtDb(t.gridMinCombinedSnrDb)}, the combined level
        a family needs before a grid is called.
      </figcaption>
    </figure>
  );
}

export function gridBasis(g: GridResult): string {
  const { winner, loser } = gridMargin(g);
  const other = g.nominalHz === 60 ? 50 : 60;
  return `${g.nominalHz} Hz harmonics ${fmtDb(winner)} above the noise; ${other} Hz ${fmtDb(loser)}`;
}

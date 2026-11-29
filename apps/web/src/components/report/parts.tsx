import {
  type CaseDetail,
  claimEntered,
  type ClaimPart,
  claimPlace,
  type EngineThresholds,
  GRID_REGIONS,
  type GridResult,
} from '@ear-witness/contracts';
import { fmtDb, fmtNum, fmtSpan, keepUnits } from '../../lib/format';
import { gridMargin, type Strength } from '../../lib/strength';

export function StrengthWord({ s }: { s: Strength }) {
  return <span className="strength">{s}</span>;
}

const PART_NAME: Record<ClaimPart['part'], string> = {
  place: 'Place',
  unedited: 'Unedited',
  time: 'Time',
};

const VERDICT: Record<ClaimPart['verdict'], string> = {
  consistent: 'consistent',
  contradicts: 'inconsistent',
  cant_tell: 'cannot tell',
};

/** One claimed part, set inline: "Unedited: inconsistent. The hum breaks at 7:00…" */
export function Verdict({ p }: { p: ClaimPart }) {
  return (
    <span className={`verdict verdict--${p.verdict}`}>
      <span className="verdict__word">
        {PART_NAME[p.part]}: {VERDICT[p.verdict]}.
      </span>{' '}
      <span className="verdict__why">{keepUnits(p.reason)}</span>
    </span>
  );
}

export function verdictWord(v: ClaimPart['verdict']): string {
  return VERDICT[v];
}

/** The claim exactly as entered, quoted; the verdicts sit beside each finding. */
export function ClaimLine({ d }: { d: CaseDetail }) {
  const c = d.claim;
  if (!claimEntered(c)) return <p className="claimline">No claim of place or time was entered.</p>;
  const place = claimPlace(c.place);
  const asEntered = [
    place ? `recorded in ${place.name}` : null,
    c.unedited ? 'unedited' : null,
    c.time ? `made between ${fmtSpan(c.time.from, c.time.to)}` : null,
  ].filter(Boolean);
  return (
    <p className="claimline">
      Claim, as entered: <q>{asEntered.join('; ')}</q>
    </p>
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
              <th scope="col">Combined, against the {fmtDb(t.gridMinCombinedSnrDb)} threshold</th>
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
                  <td data-label="Combined">{cell(c.combinedSnrDb, mine, true)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <figcaption className="caption">
        <b>Fig. 2.</b> Hum at each harmonic of both mains frequencies over the whole recording: the
        peak&rsquo;s height above the noise beside it, every bar on one scale from 0 to{' '}
        {fmtNum(max, 0)} dB. Only the combined level has a threshold: a family must reach{' '}
        {fmtDb(t.gridMinCombinedSnrDb)}, the dashed mark, before a grid is called. <b>50 Hz</b> is
        used in {GRID_REGIONS[50]}. <b>60 Hz</b> is used in {GRID_REGIONS[60]}.
      </figcaption>
    </figure>
  );
}

export function gridBasis(g: GridResult, t: EngineThresholds): string {
  const { winner, loser } = gridMargin(g);
  const other = g.nominalHz === 60 ? 50 : 60;
  const otherWord =
    loser < t.gridMinCombinedSnrDb ? `no ${other} Hz hum` : `${other} Hz hum is weaker`;
  return `${g.nominalHz} Hz hum is clear and ${otherWord} (${fmtDb(winner)} and ${fmtDb(loser)} above the noise)`;
}

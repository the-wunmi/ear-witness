import {
  type CaseDetail,
  claimEntered,
  type ClaimPart,
  claimPlace,
  type EngineThresholds,
  type GridResult,
  shortPlaceName,
  windowText,
} from '@ear-witness/contracts';
import { niceTicks } from '../../lib/chart';
import { NOT_ASSESSED, NOT_YET, PART_LABEL, VERDICT_WORD, verdictPhrase } from '../../lib/copy';
import { fmtDb, fmtNum, keepUnits } from '../../lib/format';
import { claimsSoFar } from '../../lib/report';
import { gridMargin } from '../../lib/strength';

/** One claimed part: its verdict in the report's fixed words, then the reason. */
export function Verdict({ p }: { p: ClaimPart }) {
  return (
    <span className={`verdict verdict--${p.verdict}`}>
      <b className="verdict__word">{verdictPhrase(p.part, VERDICT_WORD[p.verdict])}.</b>{' '}
      <span className="verdict__why">{keepUnits(p.reason)}</span>
    </span>
  );
}

/** The claim as entered, quoted, and each part's verdict in a word: the only summary of the claim. */
export function ClaimLedger({ d }: { d: CaseDetail }) {
  const c = d.claim;
  if (!claimEntered(c)) return <p className="ledger ledger--none">No claim was entered.</p>;
  const place = claimPlace(c.place);
  const asEntered = [
    place ? `recorded in ${shortPlaceName(place)}` : null,
    c.unedited ? `${place ? 'as ' : ''}one continuous, unedited take` : null,
    c.time ? `made between ${windowText(c.time.from, c.time.to)}` : null,
  ].filter(Boolean);
  const { parts, pending } = claimsSoFar(d);
  const order: Array<ClaimPart['part']> = ['place', 'unedited', 'time'];
  return (
    <div className="ledger">
      <p className="ledger__claim">
        Claim: <q>{asEntered.join(', ')}</q>
      </p>
      <ul className="ledger__parts" aria-label="Claim checked against the hum">
        {order.map((part) => {
          const p = parts.find((x) => x.part === part);
          if (p)
            return (
              <li key={part} className={p.verdict === 'contradicts' ? 'alarm' : undefined}>
                {PART(part)} <b>{VERDICT_WORD[p.verdict]}</b>
              </li>
            );
          if (pending.includes(part))
            return (
              <li key={part} className="muted">
                {PART(part)} {d.status === 'failed' ? NOT_ASSESSED : NOT_YET}
              </li>
            );
          return null;
        })}
      </ul>
    </div>
  );
}

function PART(part: ClaimPart['part']): string {
  return `${PART_LABEL[part]}:`;
}

const ORDINAL = ['1st', '2nd', '3rd', '4th', '5th', '6th'];

/**
 * Fig. 2: every harmonic of both families on one shared axis, so a 50 Hz bar and a 60 Hz bar can
 * be compared by eye. Combined levels sit on the same axis, with the threshold a grid is named from.
 */
export function HarmonicFigure({ g, t, id }: { g: GridResult; t: EngineThresholds; id: string }) {
  const values = g.candidates.flatMap((c) => [c.combinedSnrDb, ...c.harmonics.map((h) => h.snrDb)]);
  const ticks = niceTicks(0, Math.max(t.gridMinCombinedSnrDb * 1.5, ...values), 5);
  const top = ticks[ticks.length - 1] ?? 20;
  const at = (v: number) => Math.max(0, Math.min(1, v / top));
  const room = '76px';
  const left = (v: number) => `calc((100% - ${room}) * ${at(v).toFixed(4)})`;
  const won = g.nominalHz;
  const families = [...g.candidates].sort((a, b) => a.nominalHz - b.nominalHz);
  const count = Math.max(...families.map((c) => c.harmonics.length));

  const row = (key: string, head: string | null, family: number, v: number, combined: boolean) => {
    const mine = family === won;
    return (
      <tr key={key} className={combined ? 'hbars__row hbars__row--combined' : 'hbars__row'}>
        <th scope="row">
          <span className={head ? 'hbars__h' : 'hbars__h hbars__h--repeat'}>
            {head ?? <span className="sr-only">{key.split('-')[0]}</span>}
          </span>
          <span className="hbars__f">{family} Hz</span>
        </th>
        <td>
          <span className="hbars__track">
            <span
              className={mine ? 'hbars__bar' : 'hbars__bar hbars__bar--other'}
              style={{ width: left(v) }}
            />
            <span className="hbars__val num" style={{ left: `calc(${left(v)} + 6px)` }}>
              {fmtDb(v)}
            </span>
            {combined && (
              <span
                className="hbars__bar-line"
                style={{ left: left(t.gridMinCombinedSnrDb) }}
                aria-hidden="true"
              />
            )}
          </span>
        </td>
      </tr>
    );
  };

  return (
    <figure className="figure" id={id}>
      <table className="hbars">
        <caption className="sr-only">
          Hum above background noise at each multiple of 50 Hz and 60 Hz, and combined for each
        </caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Peak</th>
            <th scope="col">Above background noise</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: count }, (_, k) =>
            families.map((c, i) => {
              const h = c.harmonics[k];
              if (!h) return null;
              return row(
                `${ORDINAL[k]} harmonic-${c.nominalHz}`,
                i === 0 ? `${ORDINAL[k]} harmonic` : null,
                c.nominalHz,
                h.snrDb,
                false,
              );
            }),
          )}
          {families.map((c, i) =>
            row(
              `Combined-${c.nominalHz}`,
              i === 0 ? 'Combined' : null,
              c.nominalHz,
              c.combinedSnrDb,
              true,
            ),
          )}
        </tbody>
        <tfoot aria-hidden="true">
          <tr>
            <td />
            <td>
              <span className="hbars__axis">
                {ticks.map((v) => (
                  <span key={v} className="hbars__tick num" style={{ left: left(v) }}>
                    {fmtNum(v, 0)}
                  </span>
                ))}
                <span className="hbars__unit">dB above background noise</span>
              </span>
            </td>
          </tr>
        </tfoot>
      </table>
      <figcaption className="caption">
        <b>Fig. 2.</b> How strong the hum is at 50&nbsp;Hz and its multiples (harmonics), against
        60&nbsp;Hz and its multiples.{' '}
        {g.requested === 'auto'
          ? `Ear Witness names a grid only when the hum at one frequency, with its multiples combined, is at least ${fmtDb(t.gridMinCombinedSnrDb)} above the background noise (dashed line) and at least ${fmtDb(t.gridMinMarginDb)} stronger than the hum at the other frequency. Every 10\u00a0dB is ten times the power.`
          : `The grid was set by hand to ${g.requested}\u00a0Hz, so this test was not used; the bars show what the recording holds at each.`}
      </figcaption>
    </figure>
  );
}

/** Hum this far above the level a grid is named from is called clear; closer, it is "just above". */
const CLEAR_BY_DB = 5;

export function gridBasis(g: GridResult, t: EngineThresholds): string {
  const { winner, loser } = gridMargin(g);
  const other = g.nominalHz === 60 ? 50 : 60;
  if (g.requested !== 'auto')
    return `The grid was set by hand to ${g.nominalHz} Hz, so the test of 50 against 60 Hz was skipped (Fig.\u00a02).`;
  if (loser >= t.gridMinCombinedSnrDb)
    return `${g.nominalHz} Hz hum, with weaker ${other} Hz hum also present (Fig.\u00a02). Hum at both frequencies can come from playback, re-recording or equipment built for the other grid.`;
  const lead =
    winner - t.gridMinCombinedSnrDb >= CLEAR_BY_DB
      ? `Clear ${g.nominalHz} Hz hum`
      : `${g.nominalHz} Hz hum, just above the level needed to name a grid`;
  return `${lead}; any ${other} Hz hum is too weak to count (Fig.\u00a02).`;
}

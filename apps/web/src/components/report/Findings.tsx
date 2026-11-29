import type { ClaimPart } from '@ear-witness/contracts';
import type { ReactNode } from 'react';
import { NOT_YET, verdictPhrase } from '../../lib/copy';
import { keepUnits } from '../../lib/format';
import type { Measure } from '../../lib/strength';
import { Verdict } from './parts';

export type RowClaim =
  | ClaimPart
  | { notClaimed: ClaimPart['part'] }
  | { pending: ClaimPart['part'] }
  /** A later row on a claim part whose verdict an earlier row already gave. */
  | { follow: ClaimPart['part']; reason: string }
  | null;

export interface Row {
  id: string;
  q: string;
  value: ReactNode;
  sub?: ReactNode;
  measure?: Measure | null;
  /** One sentence in plain words; the statistics are in the readings below the table. */
  basis?: ReactNode;
  claim?: RowClaim;
  /** The evidence says something is wrong here: a break, missing or repeated audio, a contradiction. */
  alarm?: boolean;
  pending?: boolean;
  /** Nothing was found to report: one plain line, not a display value. */
  quiet?: boolean;
}

function ClaimCell({ c }: { c: RowClaim | undefined }) {
  if (!c) return null;
  if ('notClaimed' in c) return <span className="sr-only">Not claimed</span>;
  if ('pending' in c) return <span className="muted">{verdictPhrase(c.pending, NOT_YET)}.</span>;
  if ('follow' in c) return <span className="verdict__why">{keepUnits(c.reason)}</span>;
  return <Verdict p={c} />;
}

export function Findings({
  rows,
  withClaim,
  numbers,
  caption = 'Findings',
  base = '',
}: {
  rows: Row[];
  withClaim: boolean;
  /** Section number of each row's evidence, by section id. */
  numbers: ReadonlyMap<string, number>;
  caption?: string;
  /** Page the section links point at, when the table is shown away from its report. */
  base?: string;
}) {
  return (
    <table className={`table findings stack${withClaim ? ' findings--claim' : ''}`}>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">Question</th>
          <th scope="col">Finding</th>
          {withClaim && <th scope="col">Claim</th>}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const section = r.id === 'repeated' ? 'missing' : r.id;
          const no = r.quiet ? undefined : numbers.get(section);
          const cls = [r.alarm && 'is-alarm', r.pending && 'is-pending', r.quiet && 'is-quiet'];
          return (
            <tr key={r.id} className={cls.filter(Boolean).join(' ') || undefined}>
              <th scope="row" className="findings__q">
                {r.q}
              </th>
              <td className="findings__finding" data-label="">
                {r.alarm && <span className="sr-only">Flagged: </span>}
                {r.quiet ? (
                  <span className="findings__quiet">
                    <b>{r.value}.</b> {typeof r.basis === 'string' ? keepUnits(r.basis) : r.basis}
                  </span>
                ) : (
                  <>
                    <span className="findings__value">{r.value}</span>
                    {r.sub && <span className="findings__sub">{r.sub}</span>}
                    {r.basis && (
                      <span className="findings__basis">
                        {typeof r.basis === 'string' ? keepUnits(r.basis) : r.basis}
                      </span>
                    )}
                  </>
                )}
                {!r.pending && no !== undefined && (
                  <a className="findings__jump" href={`${base}#${section}`}>
                    Details, §{no}
                    <span className="sr-only">, {r.q}</span>
                  </a>
                )}
              </td>
              {withClaim && (
                <td className="findings__claim" data-label="Claim">
                  <ClaimCell c={r.claim} />
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Every reading the findings rest on, beside the threshold it had to clear and its margin in its
 * own unit, with z and r defined once.
 */
export function Readings({ rows }: { rows: Row[] }) {
  const measured = rows.filter((r) => r.measure && !r.pending);
  if (!measured.length) return null;
  return (
    <details className="disclose readings">
      <summary>The measurements behind each finding, and the threshold each had to clear</summary>
      <div className="scroller" role="region" aria-label="Readings" tabIndex={0}>
        <table className="table table--dense readings__table">
          <thead>
            <tr>
              <th scope="col">Finding</th>
              <th scope="col">Reading</th>
              <th scope="col" className="num">
                Measured
              </th>
              <th scope="col" className="num">
                Threshold
              </th>
              <th scope="col" className="num">
                Cleared by
              </th>
            </tr>
          </thead>
          <tbody>
            {measured.flatMap((r) =>
              r.measure!.readings.map((x, i) => (
                <tr key={`${r.id}-${x.label}`}>
                  {i === 0 ? (
                    <th scope="row" rowSpan={r.measure!.readings.length}>
                      {r.q}
                    </th>
                  ) : null}
                  <td>{x.label}</td>
                  <td className="num">{keepUnits(x.value)}</td>
                  <td className="num">{keepUnits(x.needs)}</td>
                  <td className="num">{keepUnits(x.margin)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        <b>z</b> is a score for how unusual a value is compared with the rest: 0 is ordinary, and
        higher means it stands further apart. <b>r</b> says how closely the recording tracks the
        grid record, from 0 to 1, where 1 means they move identically. &ldquo;Cleared by&rdquo; is
        the measured value minus its threshold, in the reading&rsquo;s own unit, so figures in
        different units do not compare. A &plusmn; on a time or gap allows only for the grid
        record&rsquo;s step size, not for a recorder running fast or slow.{' '}
        <a href="/method#bars">How the thresholds are set</a>
      </p>
    </details>
  );
}

/** A row reserved for a finding not measured yet: ruled and empty, so nothing jumps when it fills. */
export function pendingRow(id: string, q: string, claim?: RowClaim): Row {
  return { id, q, value: <span className="sr-only">Not measured yet</span>, pending: true, claim };
}

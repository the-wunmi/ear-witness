import type { ClaimPart } from '@ear-witness/contracts';
import type { ReactNode } from 'react';
import { NOT_CLAIMED, NOT_YET, verdictPhrase } from '../../lib/copy';
import { keepUnits } from '../../lib/format';
import { type Measure, NO_ERROR_RATE, standing } from '../../lib/strength';
import { Verdict } from './parts';
import { QUESTIONS } from './ReportFrame';

export type RowClaim =
  | ClaimPart
  | { notClaimed: ClaimPart['part'] }
  | { pending: ClaimPart['part'] }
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
}

const SECTION_NO = new Map(QUESTIONS.map((q) => [q.id, q.no]));
const sectionOf = (id: string) => (id === 'repeated' ? 'missing' : id);

function ClaimCell({ c }: { c: RowClaim | undefined }) {
  if (!c) return null;
  if ('notClaimed' in c)
    return <span className="muted">{verdictPhrase(c.notClaimed, NOT_CLAIMED)}.</span>;
  if ('pending' in c) return <span className="muted">{verdictPhrase(c.pending, NOT_YET)}.</span>;
  return <Verdict p={c} />;
}

export function Findings({
  rows,
  withClaim,
  caption = 'Findings',
  base = '',
}: {
  rows: Row[];
  withClaim: boolean;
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
          const no = SECTION_NO.get(sectionOf(r.id));
          const cls = [r.alarm && 'is-alarm', r.pending && 'is-pending'].filter(Boolean);
          return (
            <tr key={r.id} className={cls.join(' ') || undefined}>
              <th scope="row" className="findings__q">
                {r.q}
              </th>
              <td className="findings__finding" data-label="">
                {r.alarm && <span className="sr-only">Flagged: </span>}
                <span className="findings__value">{r.value}</span>
                {r.sub && <span className="findings__sub">{r.sub}</span>}
                {r.basis && (
                  <span className="findings__basis">
                    {typeof r.basis === 'string' ? keepUnits(r.basis) : r.basis}
                  </span>
                )}
                {!r.pending && (r.measure || no !== undefined) && (
                  <span className="findings__foot">
                    {r.measure && <span>Strength: {standing(r.measure.ratio)}</span>}
                    {no !== undefined && (
                      <a
                        className="findings__jump"
                        href={`${base}#${sectionOf(r.id)}`}
                        aria-label={`Section ${no}, ${r.q}`}
                      >
                        Details, §{no}
                      </a>
                    )}
                  </span>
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
 * Every reading the findings rest on, beside the bar it had to pass, with z and r defined once.
 * The report's only statement that the bars are unvalidated is in the limits that follow.
 */
export function Readings({ rows }: { rows: Row[] }) {
  const measured = rows.filter((r) => r.measure && !r.pending);
  if (!measured.length) return null;
  return (
    <details className="disclose readings">
      <summary>Readings behind each finding, against the bar each had to pass</summary>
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
                Bar
              </th>
              <th scope="col">Strength</th>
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
                  <td>{standing(x.ratio)}</td>
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
      <p className="footnote">
        <b>z</b> counts how far a value stands out from the ordinary, in robust standard deviations.{' '}
        <b>r</b> is the correlation of the recording with the grid record, 1.000 when they move
        identically. A finding&rsquo;s strength is its weakest reading. <a href="/method#bars">How
        the bars are set</a>
      </p>
    </details>
  );
}

/** The four limits an examiner states beside the opinion, not after it. */
export function LimitsBrief({ searched, area }: { searched: string | null; area: string | null }) {
  return (
    <aside className="brief-limits" aria-labelledby="brief-limits-h">
      <h2 id="brief-limits-h" className="brief-limits__h">
        Limits of this opinion
      </h2>
      <ul>
        <li>
          {searched
            ? `Only ${searched} of the ${area ?? 'grid'} record was searched, so a time is a candidate.`
            : 'No grid record was searched, so nothing here says when it was recorded.'}
        </li>
        <li>{NO_ERROR_RATE}</li>
        <li>
          Speed and clock drift were not checked; each &plusmn; covers the grid record&rsquo;s
          resolution only.
        </li>
        <li>The hum may come from playback or nearby equipment rather than the scene.</li>
      </ul>
      <p className="small">
        <a href="#limits">All limits</a>
      </p>
    </aside>
  );
}

/** A row reserved for a finding not measured yet: ruled and empty, so nothing jumps when it fills. */
export function pendingRow(id: string, q: string, claim?: RowClaim): Row {
  return { id, q, value: <span className="sr-only">Not measured yet</span>, pending: true, claim };
}

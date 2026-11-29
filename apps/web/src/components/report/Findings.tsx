import type { ClaimPart } from '@ear-witness/contracts';
import type { ReactNode } from 'react';
import { keepUnits } from '../../lib/format';
import { type Measure, NO_ERROR_RATE } from '../../lib/strength';
import { MeasureLine, Verdict } from './parts';
import { QUESTIONS } from './ReportFrame';

export type RowClaim = ClaimPart | { notClaimed: ClaimPart['part'] } | null;

export interface Row {
  id: string;
  q: string;
  value: ReactNode;
  sub?: ReactNode;
  measure?: Measure | null;
  basis: ReactNode;
  claim?: RowClaim;
  /** The evidence says something is wrong here: a cut, missing or repeated audio, a contradiction. */
  alarm?: boolean;
  pending?: boolean;
}

const PART_LABEL: Record<ClaimPart['part'], string> = {
  place: 'Place',
  unedited: 'Unedited',
  time: 'Time',
};

const SECTION_NO = new Map(QUESTIONS.map((q) => [q.id, q.no]));

export function Findings({
  rows,
  withClaim,
  caption = 'Findings',
  legend = true,
  base = '',
}: {
  rows: Row[];
  withClaim: boolean;
  caption?: string;
  /** The line under the table explaining the bars. */
  legend?: boolean;
  /** Page the section links point at, when the table is shown away from its report. */
  base?: string;
}) {
  return (
    <>
      <table className="table findings stack">
        <caption className="sr-only">{caption}</caption>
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
            const no = SECTION_NO.get(r.id === 'repeated' ? 'missing' : r.id);
            const cls = [r.alarm && 'is-alarm', r.pending && 'is-pending'].filter(Boolean);
            return (
              <tr key={r.id} className={cls.join(' ') || undefined}>
                <th scope="row" className="findings__q">
                  {r.q}
                </th>
                <td className="findings__finding">
                  {r.alarm && <span className="sr-only">Flagged: </span>}
                  <span className="findings__value">{r.value}</span>
                  {r.sub && <span className="findings__sub">{r.sub}</span>}
                  {r.measure && <MeasureLine m={r.measure} />}
                </td>
                <td className="findings__basis">
                  {typeof r.basis === 'string' ? keepUnits(r.basis) : r.basis}
                  {!r.pending && no !== undefined && (
                    <>
                      {' '}
                      <a
                        className="findings__jump"
                        href={`${base}#${r.id === 'repeated' ? 'missing' : r.id}`}
                        aria-label={`Section ${no}, ${r.q}`}
                      >
                        §{no}
                      </a>
                    </>
                  )}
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
      {legend && (
        <p className="findings__legend">
          Under each finding, the reading it rests on and, in brackets, the value the engine needs
          before it reports that finding at all. Each kind of finding has its own bar.{' '}
          {NO_ERROR_RATE} <a href={`${base}#method`}>Method</a>
        </p>
      )}
    </>
  );
}

export function pendingRow(id: string, q: string, basis = 'Still being measured'): Row {
  return { id, q, value: 'Waiting', basis, pending: true };
}

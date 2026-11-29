import { type CaseSummary, checkClaim } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { describeError } from '../api/client';
import { useCaseList } from '../api/queries';
import { fmtClock, fmtDate, fmtDateTime, fmtTime, plural } from '../lib/format';

function claimCell(c: CaseSummary): { text: string; alarm: boolean } {
  if (!c.claim) return { text: 'no claim entered', alarm: false };
  if (c.status !== 'completed') return { text: 'not checked yet', alarm: false };
  const parts = checkClaim(c.claim, c.gridHz, c.enfDetected, c.brief);
  const bad = parts.filter((p) => p.verdict === 'contradicts').map((p) => p.part);
  const name = {
    place: 'the claimed place',
    unedited: 'the claim it is unedited',
    time: 'the claimed time',
  };
  if (bad.length)
    return { text: `contradicts ${bad.map((b) => name[b]).join(' and ')}`, alarm: true };
  if (parts.every((p) => p.verdict === 'consistent')) return { text: 'consistent', alarm: false };
  return { text: "partly can't tell", alarm: false };
}

function Row({ c }: { c: CaseSummary }) {
  const b = c.brief;
  const claim = claimCell(c);
  const running = c.status === 'queued' || c.status === 'running';
  return (
    <tr className={claim.alarm ? 'is-flagged' : undefined}>
      <td data-label="Received" className="nowrap">
        {fmtDateTime(c.createdAt)}
      </td>
      <td data-label="Case" className="register__title">
        <Link to={`/cases/${c.slug}`}>{c.title}</Link>
      </td>
      {c.status === 'failed' ? (
        <td data-label="Result" colSpan={4}>
          No report: the case stopped before analysis finished
        </td>
      ) : running ? (
        <td data-label="Result" colSpan={4} className="muted">
          {c.status === 'queued' ? 'Waiting for an analyser' : 'Being analysed'}
        </td>
      ) : (
        <>
          <td data-label="Grid" className="register__grid nowrap">
            {c.enfDetected === false ? (
              <span className="muted" style={{ fontSize: 17 }}>
                no hum
              </span>
            ) : c.gridHz ? (
              `${c.gridHz} Hz`
            ) : (
              '—'
            )}
          </td>
          <td data-label="Cut">
            {!b || b.editsStatus === 'not_assessed' ? (
              <span className="muted">not assessed</span>
            ) : b.cutsSec.length ? (
              <span className="alarm">
                {b.cutsSec.map((t) => fmtClock(t)).join(', ')}
                {b.missingSec !== null && b.missingSec >= 1
                  ? `, ${fmtClock(b.missingSec)} missing`
                  : ''}
              </span>
            ) : (
              'none found'
            )}
          </td>
          <td data-label="When" className="nowrap">
            {b?.recordingStartUtc ? (
              `${fmtDate(b.recordingStartUtc)}, ${fmtTime(b.recordingStartUtc, false)}`
            ) : (
              <span className="muted">can&rsquo;t tell</span>
            )}
          </td>
          <td
            data-label="Claim"
            className={
              claim.alarm ? 'alarm' : claim.text === 'no claim entered' ? 'muted' : undefined
            }
          >
            {claim.text}
          </td>
        </>
      )}
    </tr>
  );
}

export function CasesPage() {
  const list = useCaseList();
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="page" style={{ maxWidth: 1180 }}>
      <div className="outcome" style={{ maxWidth: 'none' }}>
        <h1 className="title">Register</h1>
        {list.isPending ? (
          <p className="meta" role="status" style={{ marginTop: 16 }}>
            Reading the register…
          </p>
        ) : list.isError ? (
          <p style={{ marginTop: 16 }}>{describeError(list.error)}</p>
        ) : items.length === 0 ? (
          <p style={{ marginTop: 16 }}>
            No reports yet. Start one from <Link to="/">New case</Link>.
          </p>
        ) : (
          <>
            <p className="meta" style={{ marginTop: 8 }}>
              {plural(items.length, 'report')}
              {list.hasNextPage ? ' so far' : ''}, newest first. Times are UTC.
            </p>
            <div className="scroller register" role="region" aria-label="Reports" tabIndex={0}>
              <table className="table stack">
                <thead>
                  <tr>
                    <th scope="col">Received</th>
                    <th scope="col">Case</th>
                    <th scope="col">Grid</th>
                    <th scope="col">Cut</th>
                    <th scope="col">Recorded</th>
                    <th scope="col">Claim</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((c) => (
                    <Row key={c.slug} c={c} />
                  ))}
                </tbody>
              </table>
            </div>
            {list.hasNextPage && (
              <p style={{ marginTop: 18 }}>
                <button
                  type="button"
                  className="linkbtn"
                  onClick={() => void list.fetchNextPage()}
                  disabled={list.isFetchingNextPage}
                >
                  {list.isFetchingNextPage ? 'Loading…' : 'Show older reports'}
                </button>
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

import { type CaseSummary, checkClaim } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { describeError } from '../api/client';
import { useMyCases } from '../api/queries';
import { fmtClock, fmtDate, fmtDateTime, fmtTime, plural } from '../lib/format';
import { forgetCase, useMySlugs } from '../lib/mine';
import { shiftTotals } from '../lib/report';

function claimCell(c: CaseSummary): { text: string; against: boolean } {
  if (!c.claim) return { text: 'not claimed', against: false };
  if (c.status !== 'completed') return { text: 'not checked yet', against: false };
  const parts = checkClaim(c.claim, c.gridHz, c.enfDetected, c.brief);
  const bad = parts.filter((p) => p.verdict === 'contradicts').map((p) => p.part);
  const name = {
    place: 'the claimed place',
    unedited: 'one unedited recording',
    time: 'the claimed time',
  };
  if (bad.length)
    return { text: `inconsistent with ${bad.map((b) => name[b]).join(' and ')}`, against: true };
  if (parts.every((p) => p.verdict === 'consistent')) return { text: 'consistent', against: false };
  return { text: 'partly cannot tell', against: false };
}

/** "cut at 7:00, 2:00 missing" or "7 cuts; 8:01 missing in 4 gaps; 3 jumps back". */
export function cutCell(c: CaseSummary): string {
  const b = c.brief;
  if (!b || b.editsStatus === 'not_assessed') return 'cannot tell';
  if (!b.cutsSec.length) return 'not found';
  const t = shiftTotals(b.shiftsSec);
  const parts = [
    b.cutsSec.length === 1 ? `cut at ${fmtClock(b.cutsSec[0]!)}` : `${b.cutsSec.length} cuts`,
  ];
  if (t.missingJoints === 1) parts.push(`${fmtClock(t.missingSec)} missing`);
  else if (t.missingJoints > 1)
    parts.push(`${fmtClock(t.missingSec)} missing in ${t.missingJoints} gaps`);
  if (t.backJoints) parts.push(plural(t.backJoints, 'jump back', 'jumps back'));
  return parts.join(t.backJoints || t.missingJoints > 1 ? '; ' : ', ');
}

function Row({ c }: { c: CaseSummary }) {
  const b = c.brief;
  const claim = claimCell(c);
  const running = c.status === 'queued' || c.status === 'running';
  return (
    <tr>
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
          <td data-label="Grid" className="nowrap">
            {c.enfDetected === false ? (
              <span className="muted">hum not found</span>
            ) : c.gridHz ? (
              <span className="num-text">{c.gridHz} Hz</span>
            ) : (
              <span className="muted">cannot tell</span>
            )}
          </td>
          <td data-label="Cut">{cutCell(c)}</td>
          <td data-label="Recorded" className="nowrap">
            {b?.recordingStartUtc ? (
              <>
                {fmtDate(b.recordingStartUtc)}, {fmtTime(b.recordingStartUtc, false)}
              </>
            ) : (
              <span className="muted">cannot tell</span>
            )}
          </td>
          <td
            data-label="Claim"
            className={claim.against ? 'alarm' : claim.text === 'not claimed' ? 'muted' : undefined}
          >
            {claim.text}
          </td>
        </>
      )}
      <td data-label="" className="register__forget no-print">
        <button
          type="button"
          className="linkbtn"
          onClick={() => forgetCase(c.slug)}
          aria-label={`Remove ${c.title} from this browser's list`}
        >
          Remove
        </button>
      </td>
    </tr>
  );
}

export function CasesPage() {
  const slugs = useMySlugs();
  const list = useMyCases(slugs);
  const items = list.data?.items ?? [];
  return (
    <div className="page page--wide">
      <h1 className="title">Cases</h1>
      <p className="doc__lede">
        Reports created or opened in this browser. Ear Witness does not list reports publicly:
        anyone with a report&rsquo;s link can open it, and nobody can browse for it. Removing a
        report here only takes it off this list.
      </p>
      {slugs.length === 0 ? (
        <p className="doc__p">
          No reports in this browser yet. <Link to="/">Start a new case</Link>.
        </p>
      ) : list.isPending ? (
        <p className="meta" role="status">
          Reading the list…
        </p>
      ) : list.isError ? (
        <p className="doc__p">{describeError(list.error)}</p>
      ) : (
        <>
          <p className="meta">{plural(items.length, 'report')}, newest first. Times are UTC.</p>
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
                  <th scope="col">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((c) => (
                  <Row key={c.slug} c={c} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

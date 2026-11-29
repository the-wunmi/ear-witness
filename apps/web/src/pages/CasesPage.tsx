import { type CaseSummary, checkClaim } from '@ear-witness/contracts';
import { Fragment, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { describeError } from '../api/client';
import { useMyCases } from '../api/queries';
import { VISIBLE_STEPS } from '../lib/copy';
import { fmtClock, fmtDate, fmtTime, plural } from '../lib/format';
import { forgetCase, rememberCase, useMySlugs } from '../lib/mine';
import { shiftTotals } from '../lib/report';

const UNDO_MS = 10_000;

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

/** "cut at 7:00, 2:00 missing" or "7 cuts; 8:00 missing in 4 gaps; 3 jumps back". */
export function cutCell(c: CaseSummary): string {
  const b = c.brief;
  if (!b || b.editsStatus === 'not_assessed') return 'cannot tell';
  if (!b.cutsSec.length) return 'none detected';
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

/** Why a case has no report, named by the step and status it stopped at. */
function failureText(c: CaseSummary): string {
  const f = c.failure;
  if (!f) return 'No report: the case stopped before analysis finished';
  const step =
    f.step === 'fetch' && c.sourceType === 'url'
      ? 'Download'
      : (VISIBLE_STEPS.find((s) => s.step === f.step)?.doing ?? 'Processing');
  return `${step} failed${f.httpStatus ? ` (HTTP ${f.httpStatus})` : ''}; no report`;
}

/** One phrase for what a case found, for short lists. */
export function caseResult(c: CaseSummary): { text: string; alarm: boolean } {
  if (c.status === 'failed') return { text: failureText(c), alarm: false };
  if (c.status === 'queued' || c.status === 'running')
    return { text: 'being analysed', alarm: false };
  if (c.enfDetected === false) return { text: 'no mains hum detected', alarm: false };
  const cut = cutCell(c);
  const claim = claimCell(c);
  return {
    text: [c.gridHz ? `${c.gridHz} Hz` : null, cut === 'none detected' ? 'no cut detected' : cut]
      .filter(Boolean)
      .join(', '),
    alarm: claim.against,
  };
}

function Row({ c, onRemove }: { c: CaseSummary; onRemove: (c: CaseSummary) => void }) {
  const b = c.brief;
  const claim = claimCell(c);
  const running = c.status === 'queued' || c.status === 'running';
  return (
    <tr className="register__row">
      <th scope="row" data-label="Case" className="register__title">
        <Link to={`/cases/${c.slug}`}>{c.title}</Link>
      </th>
      {c.status === 'failed' ? (
        <td data-label="Result" colSpan={4}>
          {failureText(c)}
        </td>
      ) : running ? (
        <td data-label="Result" colSpan={4} className="muted">
          {c.status === 'queued' ? 'Waiting for an analyser' : 'Being analysed'}
        </td>
      ) : (
        <>
          <td
            data-label="Claim"
            className={claim.against ? 'alarm' : claim.text === 'not claimed' ? 'muted' : undefined}
          >
            {claim.text}
          </td>
          <td data-label="Grid" className="nowrap">
            {c.enfDetected === false ? (
              <span className="muted">no hum detected</span>
            ) : c.gridHz ? (
              `${c.gridHz} Hz`
            ) : (
              <span className="muted">cannot tell</span>
            )}
          </td>
          <td data-label="Cut">{cutCell(c)}</td>
          <td data-label="Candidate time">
            {b?.recordingStartUtc ? (
              <>
                <span className="nowrap">
                  {fmtTime(b.recordingStartUtc, false).replace(' UTC', '')},{' '}
                  {fmtDate(b.recordingStartUtc)}
                </span>{' '}
                <span className="muted">(candidate)</span>
              </>
            ) : (
              <span className="muted">cannot tell</span>
            )}
          </td>
        </>
      )}
      <td data-label="Received" className="nowrap muted">
        {fmtTime(c.createdAt, false).replace(' UTC', '')}
      </td>
      <td data-label="" className="register__forget no-print">
        <button
          type="button"
          className="quietbtn"
          onClick={() => onRemove(c)}
          aria-label={`Remove ${c.title} from this list`}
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
  const [removed, setRemoved] = useState<{ slug: string; title: string; at: number } | null>(null);
  const items = (list.data?.items ?? []).filter((c) => c.slug !== removed?.slug);

  useEffect(() => {
    if (!removed) return;
    const id = setTimeout(() => setRemoved(null), UNDO_MS);
    return () => clearTimeout(id);
  }, [removed]);

  const remove = (c: CaseSummary) => {
    forgetCase(c.slug);
    setRemoved({ slug: c.slug, title: c.title, at: Date.now() });
  };
  const undo = () => {
    if (!removed) return;
    rememberCase(removed.slug);
    setRemoved(null);
  };

  const groups = items.reduce<Array<{ day: string; cases: CaseSummary[] }>>((acc, c) => {
    const day = fmtDate(c.createdAt);
    const last = acc[acc.length - 1];
    if (last && last.day === day) last.cases.push(c);
    else acc.push({ day, cases: [c] });
    return acc;
  }, []);

  return (
    <div className="page page--wide">
      <h1 className="title">Cases</h1>
      <p className="page__intro">
        Reports created or opened in this browser, newest first. Nothing is listed publicly: anyone
        with a report&rsquo;s link can open it, and nobody can browse for it.
      </p>
      <p className="undo" role="status">
        {removed && (
          <>
            Removed <q>{removed.title}</q> from this list. The report itself still exists.{' '}
            <button type="button" className="linkbtn" onClick={undo}>
              Undo
            </button>
          </>
        )}
      </p>
      {slugs.length === 0 && !removed ? (
        <p className="doc__p">
          No reports in this browser yet. <Link to="/">Start a new case</Link>.
        </p>
      ) : list.isPending && slugs.length > 0 ? (
        <p className="meta" role="status">
          Reading the list…
        </p>
      ) : list.isError ? (
        <p className="doc__p">{describeError(list.error)}</p>
      ) : items.length > 0 ? (
        <>
          <div className="scroller register" role="region" aria-label="Reports" tabIndex={0}>
            <table className="table stack">
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Claim</th>
                  <th scope="col">Grid</th>
                  <th scope="col">Cut</th>
                  <th scope="col">Candidate time, UTC</th>
                  <th scope="col">Received</th>
                  <th scope="col">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <Fragment key={g.day}>
                    <tr className="register__day">
                      <th scope="colgroup" colSpan={7}>
                        Received {g.day}
                        <span className="muted">, {plural(g.cases.length, 'report')}</span>
                      </th>
                    </tr>
                    {g.cases.map((c) => (
                      <Row key={c.slug} c={c} onRemove={remove} />
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="footnote">
            A candidate time is the best fit in the grid records this station holds. Only those days
            were searched, so a match on another day is not ruled out.
          </p>
        </>
      ) : null}
    </div>
  );
}

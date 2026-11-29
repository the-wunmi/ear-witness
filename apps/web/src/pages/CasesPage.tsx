import { type CaseSummary, checkClaim, type ClaimPart } from '@ear-witness/contracts';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { describeError } from '../api/client';
import { useMyCases } from '../api/queries';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { NOT_CLAIMED, NOT_YET, VERDICT_WORD, verdictPhrase, VISIBLE_STEPS } from '../lib/copy';
import {
  fmtDate,
  fmtDuration,
  fmtIn,
  fmtLength,
  fmtTime,
  fmtUtc,
  keepUnits,
  plural,
} from '../lib/format';
import { forgetCase, rememberCase, useMySlugs } from '../lib/mine';
import { shiftTotals } from '../lib/report';

const cap = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

function claimParts(c: CaseSummary): ClaimPart[] {
  if (!c.claim || c.status !== 'completed') return [];
  return checkClaim(c.claim, c.gridHz, c.enfDetected, c.brief);
}

/** Each part in the report's own words, red only where the hum is not consistent with it. */
function ClaimWords({ parts, sep }: { parts: ClaimPart[]; sep: string }) {
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={p.part}>
          {i > 0 && sep}
          <span className={p.verdict === 'contradicts' ? 'alarm nowrap' : 'nowrap'}>
            {verdictPhrase(p.part, VERDICT_WORD[p.verdict])}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/**
 * "Break 7:00 in; 2 min missing (candidate)". The gap rests on a placement in the grid record, so
 * it carries the same qualifier as the start time.
 */
export function cutCell(c: CaseSummary): string {
  const b = c.brief;
  if (!b || b.editsStatus === 'not_assessed') return 'Cannot tell';
  if (!b.cutsSec.length) return 'No break found';
  const t = shiftTotals(b.shiftsSec);
  const parts = [
    b.cutsSec.length === 1 ? `Break ${fmtIn(b.cutsSec[0]!)}` : `${b.cutsSec.length} breaks`,
  ];
  if (t.missingJoints === 1) parts.push(`${fmtLength(t.missingSec)} missing`);
  else if (t.missingJoints > 1)
    parts.push(`${fmtLength(t.missingSec)} missing in ${t.missingJoints} gaps`);
  if (t.backJoints) parts.push(plural(t.backJoints, 'jump back', 'jumps back'));
  return keepUnits(`${parts.join('; ')}${parts.length > 1 ? ' (candidate)' : ''}`);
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

function startCell(c: CaseSummary): string | null {
  const at = c.brief?.recordingStartUtc;
  return at ? `${fmtDate(at)}, ${fmtTime(at)}` : null;
}

/**
 * What a case found, in one line and the same words everywhere it is listed: claim verdicts
 * first, red only on the part the hum contradicts, then grid, breaks and candidate start.
 */
export function CaseLine({ c }: { c: CaseSummary }) {
  const sep = ' · ';
  if (c.status === 'failed') return <>{failureText(c)}</>;
  if (c.status === 'queued') return <>In the queue</>;
  if (c.status === 'running') return <>Being analysed</>;
  const parts = claimParts(c);
  const start = startCell(c);
  const rest: ReactNode[] =
    c.enfDetected === false
      ? ['No mains hum detected']
      : [
          c.gridHz ? `${c.gridHz}\u00a0Hz` : null,
          cutCell(c),
          start ? `Candidate start ${keepUnits(start)}` : null,
        ].filter(Boolean);
  return (
    <>
      {parts.length > 0 && (
        <>
          <ClaimWords parts={parts} sep={sep} />
          {sep}
        </>
      )}
      {rest.map((x, i) => (
        <Fragment key={i}>
          {i > 0 && sep}
          {x}
        </Fragment>
      ))}
    </>
  );
}

/** The file a report is about, so reports with one title can be told apart. */
function fileOf(c: CaseSummary): string {
  const f = c.file;
  const name = f?.name ?? (c.sourceUrl ? c.sourceUrl.replace(/^https?:\/\//, '') : null);
  return [name, f?.durationSec ? fmtDuration(f.durationSec) : null].filter(Boolean).join(', ');
}

function Row({ c, onRemove }: { c: CaseSummary; onRemove: (c: CaseSummary) => void }) {
  const parts = claimParts(c);
  const running = c.status === 'queued' || c.status === 'running';
  const start = startCell(c);
  const file = fileOf(c);
  return (
    <tr className="register__row" data-slug={c.slug}>
      <th scope="row" data-label="" className="register__title">
        <Link to={`/cases/${c.slug}`}>{c.title}</Link>
        {file && <span className="register__file">{file}</span>}
        <span className="register__line">
          <CaseLine c={c} />
        </span>
      </th>
      {c.status === 'failed' ? (
        <td className="register__wide" colSpan={4}>
          {failureText(c)}
        </td>
      ) : running ? (
        <td className="register__wide muted" colSpan={4}>
          {c.status === 'queued' ? 'In the queue' : 'Being analysed'}
        </td>
      ) : (
        <>
          <td className="register__cell">
            {parts.length ? (
              <ClaimWords parts={parts} sep="; " />
            ) : (
              <span className="muted">{cap(c.claim ? NOT_YET : NOT_CLAIMED)}</span>
            )}
          </td>
          <td className="register__cell">
            {c.enfDetected === false ? (
              <span className="muted">No hum detected</span>
            ) : c.gridHz ? (
              `${c.gridHz}\u00a0Hz`
            ) : (
              <span className="muted">Cannot tell</span>
            )}
          </td>
          <td className="register__cell">
            {c.brief && c.brief.editsStatus !== 'not_assessed' ? (
              cutCell(c)
            ) : (
              <span className="muted">Cannot tell</span>
            )}
          </td>
          <td className="register__cell">
            {start ? (
              <>
                <span className="nowrap">{start}</span> <span className="muted">(candidate)</span>
              </>
            ) : (
              <span className="muted">Cannot tell</span>
            )}
          </td>
        </>
      )}
      <td className="register__cell nowrap muted">{fmtTime(c.createdAt)}</td>
      <td className="register__forget no-print">
        <button
          type="button"
          className="quietbtn"
          onClick={() => onRemove(c)}
          aria-label={`Remove ${c.title}, received ${fmtUtc(c.createdAt)}, from this list`}
        >
          Remove
        </button>
      </td>
    </tr>
  );
}

export function CasesPage() {
  useDocumentTitle('Cases');
  const slugs = useMySlugs();
  const list = useMyCases(slugs);
  const [removed, setRemoved] = useState<{ slug: string; title: string } | null>(null);
  const [said, setSaid] = useState('');
  const [focusTo, setFocusTo] = useState<string | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const items = (list.data?.items ?? []).filter(
    (c) => c.slug !== removed?.slug && slugs.includes(c.slug),
  );

  useEffect(() => {
    if (!focusTo) return;
    const el =
      focusTo === '#undo'
        ? undoRef.current
        : document.querySelector<HTMLElement>(`[data-slug="${focusTo}"] a`);
    if (el) {
      el.focus();
      setFocusTo(null);
    }
  }, [focusTo, list.data, removed]);

  const remove = (c: CaseSummary) => {
    const at = items.findIndex((x) => x.slug === c.slug);
    const next = items[at + 1] ?? items[at - 1];
    forgetCase(c.slug);
    setRemoved({ slug: c.slug, title: c.title });
    setSaid(`Removed “${c.title}” from this list. The report itself still exists.`);
    setFocusTo(next ? next.slug : '#undo');
  };
  const undo = () => {
    if (!removed) return;
    rememberCase(removed.slug);
    setSaid(`Restored “${removed.title}”.`);
    setFocusTo(removed.slug);
    setRemoved(null);
  };

  const groups = items.reduce<Array<{ day: string; cases: CaseSummary[] }>>((acc, c) => {
    const day = fmtDate(c.createdAt);
    const last = acc[acc.length - 1];
    if (last && last.day === day) last.cases.push(c);
    else acc.push({ day, cases: [c] });
    return acc;
  }, []);
  const oneDay = groups.length === 1;

  return (
    <div className="page page--wide">
      <h1 className="title" tabIndex={-1}>
        Cases
      </h1>
      <p className="page__intro">
        Reports created or opened in this browser, newest first
        {oneDay ? `, all received ${groups[0]!.day}` : ''}.
      </p>
      <p className="undo">
        <span role="status">{said}</span>{' '}
        {removed && (
          <button type="button" className="linkbtn" onClick={undo} ref={undoRef}>
            Undo
          </button>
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
            <table className="table register__table">
              <thead>
                <tr>
                  <th scope="col">Report</th>
                  <th scope="col">Claim</th>
                  <th scope="col">Grid</th>
                  <th scope="col">Breaks in the hum</th>
                  <th scope="col">Candidate start</th>
                  <th scope="col" className="nowrap">
                    Received
                  </th>
                  <th scope="col">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <Fragment key={g.day}>
                    {!oneDay && (
                      <tr className="register__day">
                        <th scope="colgroup" colSpan={7}>
                          Received {g.day}
                          <span className="muted">, {plural(g.cases.length, 'report')}</span>
                        </th>
                      </tr>
                    )}
                    {g.cases.map((c) => (
                      <Row key={c.slug} c={c} onRemove={remove} />
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="footnote">
            A candidate start, and any time missing at a break, is the best fit among the days of
            grid record searched for that case, which its report names. A match on another day is
            not ruled out.
          </p>
        </>
      ) : null}
    </div>
  );
}

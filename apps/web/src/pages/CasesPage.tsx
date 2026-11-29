import { type CaseSummary, checkClaim, type ClaimPart } from '@ear-witness/contracts';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { describeError } from '../api/client';
import { useMyCases } from '../api/queries';
import { NOT_CLAIMED, VERDICT_WORD, verdictPhrase, VISIBLE_STEPS } from '../lib/copy';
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

/** The claim check in the report's own words: "Place: consistent; Unedited: not consistent". */
function claimCell(c: CaseSummary): { text: string; against: boolean; parts: ClaimPart[] } {
  if (!c.claim) return { text: NOT_CLAIMED, against: false, parts: [] };
  if (c.status !== 'completed') return { text: 'not yet assessed', against: false, parts: [] };
  const parts = checkClaim(c.claim, c.gridHz, c.enfDetected, c.brief);
  return {
    text: parts.map((p) => verdictPhrase(p.part, VERDICT_WORD[p.verdict])).join('; '),
    against: parts.some((p) => p.verdict === 'contradicts'),
    parts,
  };
}

/** Each part in its own words, red only where the hum is not consistent with it. */
function ClaimWords({ parts }: { parts: ClaimPart[] }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={p.part} className={p.verdict === 'contradicts' ? 'alarm' : undefined}>
          {verdictPhrase(p.part, VERDICT_WORD[p.verdict])}
          {i < parts.length - 1 ? '; ' : ''}
        </span>
      ))}
    </>
  );
}

/** "break 7:00 in, 2 min 00 s missing" or "7 breaks; 8 min 00 s missing in 4 gaps; 3 jumps back". */
export function cutCell(c: CaseSummary): string {
  const b = c.brief;
  if (!b || b.editsStatus === 'not_assessed') return 'cannot tell';
  if (!b.cutsSec.length) return 'no break found';
  const t = shiftTotals(b.shiftsSec);
  const parts = [
    b.cutsSec.length === 1 ? `break ${fmtIn(b.cutsSec[0]!)}` : `${b.cutsSec.length} breaks`,
  ];
  if (t.missingJoints === 1) parts.push(`${fmtLength(t.missingSec)} missing`);
  else if (t.missingJoints > 1)
    parts.push(`${fmtLength(t.missingSec)} missing in ${t.missingJoints} gaps`);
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
  if (c.status === 'queued') return { text: 'in the queue', alarm: false };
  if (c.status === 'running') return { text: 'being analysed', alarm: false };
  if (c.enfDetected === false) return { text: 'no mains hum detected', alarm: false };
  const claim = claimCell(c);
  return {
    text: [c.gridHz ? `${c.gridHz} Hz` : null, cutCell(c)].filter(Boolean).join(', '),
    alarm: claim.against,
  };
}

function startCell(c: CaseSummary): string | null {
  const at = c.brief?.recordingStartUtc;
  return at ? `${fmtDate(at)}, ${fmtTime(at)}` : null;
}

/** The file a report is about, so reports with one title can be told apart. */
function fileOf(c: CaseSummary): string {
  const f = c.file;
  const name = f?.name ?? (c.sourceUrl ? c.sourceUrl.replace(/^https?:\/\//, '') : null);
  return [name, f?.durationSec ? fmtDuration(f.durationSec) : null].filter(Boolean).join(', ');
}

function Row({ c, onRemove }: { c: CaseSummary; onRemove: (c: CaseSummary) => void }) {
  const claim = claimCell(c);
  const running = c.status === 'queued' || c.status === 'running';
  const start = startCell(c);
  const file = fileOf(c);
  const said = running
    ? caseResult(c).text
    : c.status === 'failed'
      ? failureText(c)
      : [
          c.enfDetected === false ? 'no mains hum detected' : cutCell(c),
          c.gridHz ? `${c.gridHz} Hz` : null,
          start,
        ]
          .filter(Boolean)
          .join(' · ');
  const line = keepUnits(`${said.charAt(0).toUpperCase()}${said.slice(1)}`);
  return (
    <tr className="register__row">
      <th scope="row" data-label="" className="register__title">
        <Link to={`/cases/${c.slug}`}>{c.title}</Link>
        {file && <span className="register__file">{file}</span>}
        <span className="register__line">
          {c.claim && c.status === 'completed' && (
            <>
              <ClaimWords parts={claim.parts} />.{' '}
            </>
          )}
          {line}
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
            {claim.parts.length ? (
              <ClaimWords parts={claim.parts} />
            ) : (
              <span className="muted">{claim.text}</span>
            )}
          </td>
          <td className="register__cell nowrap">
            {c.enfDetected === false ? (
              <span className="muted">no hum detected</span>
            ) : c.gridHz ? (
              `${c.gridHz} Hz`
            ) : (
              <span className="muted">cannot tell</span>
            )}
          </td>
          <td className="register__cell">{keepUnits(cutCell(c))}</td>
          <td className="register__cell">
            {start ? (
              <>
                <span className="nowrap">{start}</span> <span className="muted">(candidate)</span>
              </>
            ) : (
              <span className="muted">cannot tell</span>
            )}
          </td>
        </>
      )}
      <td className="register__cell nowrap muted">{fmtTime(c.createdAt, false)}</td>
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
  const slugs = useMySlugs();
  const list = useMyCases(slugs);
  const [removed, setRemoved] = useState<{ slug: string; title: string } | null>(null);
  const items = (list.data?.items ?? []).filter((c) => c.slug !== removed?.slug);

  const remove = (c: CaseSummary) => {
    forgetCase(c.slug);
    setRemoved({ slug: c.slug, title: c.title });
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
  const oneDay = groups.length === 1;

  return (
    <div className="page page--wide">
      <h1 className="title">Cases</h1>
      <p className="page__intro">
        Reports created or opened in this browser, newest first
        {oneDay ? `, all received ${groups[0]!.day}` : ''}. Nothing is listed publicly: anyone with
        a report&rsquo;s link can open it, and nobody can browse for it.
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
            A candidate start is the best fit in the grid records this station holds. Only those
            days were searched, so a match on another day is not ruled out.
          </p>
        </>
      ) : null}
    </div>
  );
}

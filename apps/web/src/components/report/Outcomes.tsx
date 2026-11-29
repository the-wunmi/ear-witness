import { type CaseDetail, checkClaim, claimEntered } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { FAILURE, FAILURE_FALLBACK, NO_ENF, VISIBLE_STEPS } from '../../lib/copy';
import { fmtDb, fmtUtc } from '../../lib/format';
import { thresholdsOf } from '../../lib/strength';
import { FileLine, Provenance } from './Exhibit';
import { ClaimLine, Verdict } from './parts';
import { ReportFrame } from './ReportFrame';

/** State carried to the home page so a retry keeps what was typed. */
export interface RetryState {
  url?: string;
  title?: string;
  place?: string | null;
  unedited?: boolean;
  from?: string;
  to?: string;
}

function retryState(d: CaseDetail): RetryState {
  return {
    url: d.sourceUrl ?? undefined,
    title: d.title,
    place: d.claim?.place ?? null,
    unedited: d.claim?.unedited ?? false,
    from: d.claim?.time?.from,
    to: d.claim?.time?.to,
  };
}

/** No hum: the same frame as any report, with the outcome as the finding. */
export function NoHumReport({ d }: { d: CaseDetail }) {
  const a = d.analysis!;
  const reason = NO_ENF[a.enf.noEnfReason ?? 'no_hum'];
  const t = thresholdsOf(a);
  const claims = checkClaim(d.claim, d.gridHz, d.enfDetected, d.brief);
  return (
    <ReportFrame
      d={d}
      toc={[
        { id: 'findings', label: 'Findings' },
        { id: 'next', label: 'What to try' },
        { id: 'method', label: 'Method and provenance' },
      ]}
      lede={
        <p className="lede">
          {reason.h1}.{' '}
          {(a.enf.noEnfReason ?? 'no_hum') === 'no_hum' &&
            `At both mains frequencies the hum stays under the ${fmtDb(t.gridMinCombinedSnrDb)} detection threshold. `}
          Nothing about the grid, cuts or time can be read from it.
        </p>
      }
    >
      <ClaimLine d={d} />
      <FileLine d={d} />
      <section id="findings" className="outcome" aria-labelledby="outcome-h">
        <h2 id="outcome-h" className="outcome__h">
          {reason.h1}
        </h2>
        <p className="outcome__body">{reason.body}</p>
        {claimEntered(d.claim) && (
          <ul className="verdicts">
            {claims.map((p) => (
              <li key={p.part}>
                <Verdict p={p} />
              </li>
            ))}
          </ul>
        )}
        <p className="table-caption">
          Hum at either mains frequency, combined over its harmonics. A grid is called at{' '}
          {fmtDb(t.gridMinCombinedSnrDb)} above the noise; both families fall short.
        </p>
        <table className="table outcome__table">
          <thead>
            <tr>
              <th scope="col">Family</th>
              <th scope="col" className="num">
                Above noise
              </th>
            </tr>
          </thead>
          <tbody>
            {a.grid.candidates.map((c) => (
              <tr key={c.nominalHz}>
                <td className="num-text">{c.nominalHz} Hz</td>
                <td className="num">{fmtDb(c.combinedSnrDb)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small">
          Which grid, whether it was cut, and when: cannot tell without a hum trace.
        </p>
      </section>
      <section id="next" className="section" aria-labelledby="next-h">
        <h2 id="next-h" className="h2">
          What to try
        </h2>
        <ul className="limits">
          <li>
            <b>The original file.</b> A copy that was re-encoded, compressed for messaging or
            cleaned up for broadcast may have lost hum the original still has.
          </li>
          <li>
            <b>A longer stretch.</b> Mains frequency drifts slowly; a few minutes of audio gives far
            more to follow than a few seconds.
          </li>
          <li>
            <b>Other evidence.</b> No hum is common outdoors and on battery recorders. Absence of
            hum says nothing either way about whether the recording is genuine.
          </li>
        </ul>
      </section>
      <section id="method" className="section" aria-labelledby="method-h">
        <h2 id="method-h" className="h2">
          Method
        </h2>
        <Provenance d={d} a={a} series={null} />
        <dl className="method">
          <dt>Search</dt>
          <dd>
            Harmonics {a.params.harmonics.join(', ')} of 50 Hz and of 60 Hz, each peak measured
            against the noise beside it and combined per family.
          </dd>
          <dt>Files</dt>
          <dd>
            <a href={`/api/cases/${d.slug}/analysis.json`} download>
              Engine analysis (JSON)
            </a>
            , written {fmtUtc(d.updatedAt)}.
          </dd>
        </dl>
      </section>
    </ReportFrame>
  );
}

/** "HTTP 404" in a stored message, read as plain words. */
export function httpStatus(message: string): string | null {
  const m = /HTTP (\d{3})/.exec(message);
  if (!m) return null;
  const code = Number(m[1]);
  const words: Record<number, string> = {
    401: 'the file needs a login',
    403: 'access to the file is refused',
    404: 'the file does not exist',
    410: 'the file has been removed',
    429: 'too many requests were made',
  };
  return `The server said ${words[code] ?? (code >= 500 ? 'it had a problem' : 'it would not send the file')} (HTTP ${code}).`;
}

export function FailedReport({ d }: { d: CaseDetail }) {
  const code = d.error?.code ?? '';
  const why = FAILURE[code] ?? FAILURE_FALLBACK;
  const failedStep = d.steps.find((s) => s.status === 'failed')?.step ?? d.error?.step;
  const reached = VISIBLE_STEPS.filter(({ step }) =>
    d.steps.some((s) => s.step === step && s.status === 'succeeded'),
  ).map((s) => s.done);
  const failedWord =
    failedStep === 'fetch' && d.sourceType === 'url'
      ? 'Download'
      : (VISIBLE_STEPS.find((s) => s.step === failedStep)?.doing ?? 'Processing');
  const status = httpStatus(d.error?.message ?? '');
  return (
    <ReportFrame
      d={d}
      toc={[
        { id: 'findings', label: 'What happened' },
        { id: 'details', label: 'Technical details' },
      ]}
      actions={false}
    >
      <ClaimLine d={d} />
      <FileLine d={d} />
      <section id="findings" className="outcome" aria-labelledby="outcome-h">
        <h2 id="outcome-h" className="outcome__h">
          No report
        </h2>
        <p className="outcome__body">
          {why.what} {status} Nothing was concluded about the recording.
        </p>
        <p>{why.next}</p>
        {d.sourceUrl && (
          <p className="small">
            Link: <span className="mono">{d.sourceUrl}</span>
          </p>
        )}
        <p className="outcome__actions">
          <Link className="btn" to="/" state={retryState(d)}>
            {d.sourceType === 'url' ? 'Try another link' : 'Try another file'}
          </Link>
          <span className="small">
            {claimEntered(d.claim)
              ? 'Your title and claim stay filled in.'
              : 'Your title stays filled in.'}
          </span>
        </p>
      </section>
      <section id="details" className="section" aria-labelledby="details-h">
        <h2 id="details-h" className="h2">
          Technical details
        </h2>
        <dl className="method">
          <dt>Steps</dt>
          <dd>
            {[...reached.map((r) => `${r} ✓`), `${failedWord} failed`, 'later steps not run'].join(
              ', ',
            )}
            .
          </dd>
          <dt>Error</dt>
          <dd>
            <span className="mono">{code || 'unknown'}</span> at the {failedStep ?? 'unknown'} step
            {d.error?.message ? `: ${d.error.message}` : ''}. {fmtUtc(d.updatedAt)}.
          </dd>
        </dl>
      </section>
    </ReportFrame>
  );
}

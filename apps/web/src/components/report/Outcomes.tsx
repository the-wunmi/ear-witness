import { type CaseDetail, claimEntered } from '@ear-witness/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, describeError } from '../../api/client';
import { queryKeys } from '../../api/queries';
import {
  FAILURE,
  FAILURE_FALLBACK,
  failureNext,
  NO_ENF,
  NO_ENF_BOTH,
  VISIBLE_STEPS,
} from '../../lib/copy';
import { fmtDb, fmtUtc, keepUnits } from '../../lib/format';
import { rememberCase } from '../../lib/mine';
import { thresholdsOf } from '../../lib/strength';
import { FileLine, Provenance } from './Exhibit';
import { ClaimLedger } from './parts';
import { ReportFrame } from './ReportFrame';
import { relateRecord } from './HeardBefore';

/** State carried to the home page so a retry keeps what was typed. */
export interface RetryState {
  url?: string;
  title?: string;
  place?: string | null;
  unedited?: boolean;
  from?: string;
  to?: string;
  /** Open the form ready to choose a file rather than paste a link. */
  upload?: boolean;
}

function retryState(d: CaseDetail, keepUrl: boolean): RetryState {
  return {
    url: keepUrl ? (d.sourceUrl ?? undefined) : undefined,
    title: d.title,
    place: d.claim?.place ?? null,
    unedited: d.claim?.unedited ?? false,
    from: d.claim?.time?.from,
    to: d.claim?.time?.to,
    upload: !keepUrl,
  };
}

/** No hum: the same frame as any report, with the outcome as the finding. */
export function NoHumReport({ d }: { d: CaseDetail }) {
  const a = d.analysis!;
  const why = a.enf.noEnfReason ?? 'no_hum';
  const reason = NO_ENF[why];
  const t = thresholdsOf(a);
  const both =
    why === 'not_mains_like' &&
    a.grid.nominalHz === null &&
    a.grid.candidates.every((c) => c.combinedSnrDb >= t.gridMinCombinedSnrDb);
  const body = both ? NO_ENF_BOTH : reason.body;
  return (
    <ReportFrame
      d={d}
      toc={[
        { id: 'findings', label: 'Hum measured' },
        { id: 'next', label: 'What to try' },
        { id: 'method', label: 'Method and provenance' },
      ]}
      headline={`${reason.h1}.`}
      deck={keepUnits(
        why === 'no_hum'
          ? 'Ear Witness found no power-line hum loud enough to measure, so it cannot check the grid, look for breaks in the hum or time the recording. Many genuine recordings have no hum.'
          : a.grid.nominalHz !== null
            ? `Breaks in the hum and the time cannot be checked. There is enough hum to suggest a ${a.grid.nominalHz} Hz grid, with low confidence.`
            : 'The grid, breaks in the hum and the time cannot be checked from this recording.',
      )}
      ledger={<ClaimLedger d={d} />}
    >
      <FileLine d={d} />
      <section id="findings" className="division division--first" aria-labelledby="findings-h">
        <h2 id="findings-h" className="division__h">
          Hum measured
        </h2>
        <p className="outcome__body">{body}</p>
        <table className="table outcome__table">
          <caption className="sr-only">
            Hum at either mains frequency, against the level needed to measure it
          </caption>
          <thead>
            <tr>
              <th scope="col">Hum</th>
              <th scope="col" className="num">
                Above background noise
              </th>
              <th scope="col" className="num">
                Needed
              </th>
            </tr>
          </thead>
          <tbody>
            {a.grid.candidates.map((c) => (
              <tr key={c.nominalHz}>
                <td className="num-text">{c.nominalHz} Hz</td>
                <td className="num">{fmtDb(c.combinedSnrDb)}</td>
                <td className="num">{fmtDb(t.gridMinCombinedSnrDb)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section id="next" className="division" aria-labelledby="next-h">
        <h2 id="next-h" className="division__h">
          What to try
        </h2>
        <div className="prose">
          <p>
            If you have the original file, upload that instead. A copy that was re-encoded,
            compressed for messaging or cleaned up for broadcast may have lost hum the original
            still has. A longer recording also helps: mains frequency drifts slowly, so a few
            minutes give far more to follow than a few seconds.
          </p>
        </div>
      </section>
      <section id="method" className="division" aria-labelledby="method-h">
        <h2 id="method-h" className="division__h">
          Method and provenance
        </h2>
        <Provenance d={d} a={a} series={null} />
        <dl className="method">
          <dt>Search</dt>
          <dd>
            Multiples (harmonics) {a.params.harmonics.join(', ')} of 50 Hz and of 60 Hz, each peak
            measured against the noise beside it, then combined for each frequency.
          </dd>
          {relateRecord(d) && (
            <>
              <dt>Earlier recordings</dt>
              <dd>{relateRecord(d)}</dd>
            </>
          )}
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

/** A download that might work a second time: a timeout, rate limit or server error. */
function transient(d: CaseDetail, status: number | null): boolean {
  const code = d.error?.code ?? '';
  return (
    d.sourceType === 'url' &&
    (code === 'fetch_timeout' ||
      (code === 'fetch_failed' && (status === null || status === 429 || status >= 500)))
  );
}

export function FailedReport({ d }: { d: CaseDetail }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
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
  const statusText = httpStatus(d.error?.message ?? '');
  const statusCode = Number(/HTTP (\d{3})/.exec(d.error?.message ?? '')?.[1] ?? NaN);
  const again = transient(d, Number.isNaN(statusCode) ? null : statusCode);
  const retry = useMutation({
    mutationFn: () =>
      api.createFromUrl({
        url: d.sourceUrl ?? '',
        title: d.title,
        grid: d.gridRequested,
        timeHint: d.claim?.time ?? undefined,
        claimPlace: d.claim?.place ?? undefined,
        claimUnedited: d.claim?.unedited ?? false,
        notify: false,
      }),
    onSuccess: (created) => {
      rememberCase(created.slug);
      queryClient.setQueryData(queryKeys.case(created.slug), created);
      void navigate(`/cases/${created.slug}`);
    },
  });
  const kept = claimEntered(d.claim)
    ? 'Your title and claim stay filled in.'
    : 'Your title stays filled in.';
  return (
    <ReportFrame
      d={d}
      toc={[]}
      actions={false}
      headline={`No report. ${why.what}`}
      deck={`${statusText ? `${statusText} ` : ''}Nothing was concluded about the recording.`}
      ledger={<ClaimLedger d={d} />}
    >
      <FileLine d={d} />
      <section id="findings" className="outcome" aria-label="What to do next">
        <p>{failureNext(code, d.sourceUrl)}</p>
        {d.sourceUrl && (
          <p className="small">
            Link: <span className="mono">{d.sourceUrl}</span>
          </p>
        )}
        <div className="outcome__actions">
          {again && (
            <button
              type="button"
              className="btn"
              onClick={() => retry.mutate()}
              disabled={retry.isPending}
            >
              {retry.isPending ? 'Opening…' : 'Try again with the same link'}
            </button>
          )}
          {d.sourceType === 'url' ? (
            <>
              <Link
                className={again ? 'btn btn--quiet' : 'btn'}
                to="/"
                state={retryState(d, false)}
              >
                Upload the file instead
              </Link>
              <Link className="btn btn--quiet" to="/" state={retryState(d, true)}>
                Retry with another link
              </Link>
            </>
          ) : (
            <Link className="btn" to="/" state={retryState(d, false)}>
              Try another file
            </Link>
          )}
        </div>
        <p className="small">{kept}</p>
        {retry.isError && (
          <p className="error" role="alert">
            <b>Could not start again.</b> {describeError(retry.error)}
          </p>
        )}
        <details className="disclose" id="details">
          <summary>Technical details</summary>
          <dl className="method">
            <dt>Steps</dt>
            <dd>
              {[
                ...reached.map((r) => `${r} ✓`),
                `${failedWord} failed`,
                'later steps not run',
              ].join(', ')}
              .
            </dd>
            <dt>Error</dt>
            <dd>
              {statusText ??
                (d.error?.message ? `${d.error.message.replace(/\.$/, '')}.` : 'No message.')}{' '}
              Code <span className="mono">{code || 'unknown'}</span>; stopped at:{' '}
              {failedWord.toLowerCase()}. {fmtUtc(d.updatedAt)}.
            </dd>
          </dl>
        </details>
      </section>
    </ReportFrame>
  );
}

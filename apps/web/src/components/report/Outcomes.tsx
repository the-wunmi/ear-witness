import { type CaseDetail, checkClaim } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { FAILURE, FAILURE_FALLBACK, NO_ENF, VISIBLE_STEPS } from '../../lib/copy';
import { fmtBytes, fmtDateTime, fmtDb, fmtDuration, fmtUtc, shortSlug } from '../../lib/format';
import { thresholdsOf } from '../../lib/strength';
import { ClaimCheck } from './parts';

/** No hum: one block, about one screen. The outcome is the heading; the case title is context. */
export function NoHumReport({ d }: { d: CaseDetail }) {
  const a = d.analysis!;
  const reason = NO_ENF[a.enf.noEnfReason ?? 'no_hum'];
  const t = thresholdsOf(a);
  const m = d.media;
  return (
    <article className="page outcome-page">
      <div className="outcome">
        <p className="report__meta">
          Report <span className="mono">{shortSlug(d.slug)}</span> for {d.title}, received{' '}
          {fmtDateTime(d.createdAt)}
        </p>
        <h1 className="title">{reason.h1}</h1>
        <p className="lede" style={{ fontSize: 21, marginTop: 18 }}>
          {reason.body}
        </p>
        <ClaimCheck d={d} parts={checkClaim(d.claim, d.gridHz, d.enfDetected, d.brief)} />
        <table className="table" style={{ marginTop: 28, maxWidth: 460 }}>
          <caption>
            Hum at either mains frequency, combined over its harmonics. A grid needs{' '}
            {fmtDb(t.gridMinCombinedSnrDb)} above the noise; pure noise scores about 4 to 7 dB.
          </caption>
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
                <td>{c.nominalHz} Hz</td>
                <td className="num">{fmtDb(c.combinedSnrDb)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small" style={{ marginTop: 14 }}>
          Which grid: not established. Was it cut: not assessed. When: not assessed.
        </p>
      </div>
      <div className="outcome" style={{ paddingTop: 0 }}>
        <section className="section" aria-labelledby="method-h">
          <h2 id="method-h" className="h2">
            Method and provenance
          </h2>
          <dl className="method">
            <dt>Report</dt>
            <dd>
              <span className="mono">{d.slug}</span>
            </dd>
            {m && (
              <>
                <dt>Recording</dt>
                <dd>
                  {m.originalFilename ? (
                    <span className="mono">{m.originalFilename}</span>
                  ) : (
                    'From a link'
                  )}
                  , {fmtDuration(m.durationSec)}, {fmtBytes(m.sizeBytes)}
                </dd>
                <dt>SHA-256 of the file</dt>
                <dd>
                  <span className="mono">{m.sha256}</span>
                </dd>
              </>
            )}
            <dt>Engine</dt>
            <dd>
              {a.engineVersion}, analysed {fmtUtc(d.updatedAt)}.{' '}
              <a href={`/api/cases/${d.slug}/analysis.json`} download>
                Engine analysis (JSON)
              </a>
            </dd>
          </dl>
        </section>
        <p className="endmark">
          <span>
            End of report <span className="mono">{d.slug}</span>
          </span>
        </p>
      </div>
    </article>
  );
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
  return (
    <article className="page">
      <div className="outcome">
        <p className="report__meta">
          Case <span className="mono">{shortSlug(d.slug)}</span> for {d.title}, received{' '}
          {fmtDateTime(d.createdAt)}
        </p>
        <h1 className="title">No report</h1>
        <p className="lede" style={{ fontSize: 21, marginTop: 18 }}>
          {why.what} Nothing was concluded about the recording.
        </p>
        <p>{why.next}</p>
        {d.sourceUrl && (
          <p className="small">
            Link: <span className="mono">{d.sourceUrl}</span>
          </p>
        )}
        <p style={{ marginTop: 24 }}>
          <Link className="btn" to="/">
            Start a new case
          </Link>
        </p>
        <p className="small" style={{ marginTop: 28 }}>
          {[...reached.map((r) => `${r} ✓`), `${failedWord} failed`, 'later steps not run'].join(
            ', ',
          )}
          .
        </p>
        <details className="disclose">
          <summary>Technical details</summary>
          <p className="small">
            Error code <span className="mono">{code || 'unknown'}</span> at the{' '}
            {failedStep ?? 'unknown'} step, {fmtUtc(d.updatedAt)}.
          </p>
        </details>
      </div>
    </article>
  );
}

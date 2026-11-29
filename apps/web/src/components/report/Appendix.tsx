import type { AnalyzeResult, CaseDetail, ReferenceSeries } from '@ear-witness/contracts';
import { plateCaption, VISIBLE_STEPS } from '../../lib/copy';
import { fmtDb, fmtInt, fmtMilliHz, fmtMs, fmtNum, fmtUtc, plural } from '../../lib/format';
import { offsetsTried, searchedSpan, type Timing } from '../../lib/report';
import { methodRows, thresholdsOf } from '../../lib/strength';

export function Limits({ a, timing }: { a: AnalyzeResult | null; timing: Timing | null }) {
  const s = a?.match.searched[0];
  const items: Array<[string, string]> = [
    [
      'Where on the grid',
      'A grid spans many countries. The hum can rule out countries on the other frequency; it cannot place a recording within its own grid.',
    ],
    [
      'Why it was cut',
      'A cut can be an honest edit. It shows that material is missing, not that it was hidden.',
    ],
    [
      'The people',
      'Who is speaking, or whether they are telling the truth. The hum carries nothing about them.',
    ],
    [
      'Small cuts',
      'A cut that lands at a matching phase and frequency can be missed, so finding no break is weaker evidence than finding one.',
    ],
  ];
  if (s)
    items.push([
      'Other days',
      `Only ${searchedSpan(s)} of the ${s.area} record was searched. ${timing ? 'The time found is a candidate: a match on another day cannot be ruled out.' : 'A match outside it cannot be ruled out.'}`,
    ]);
  const unchecked: Array<[string, string]> = [
    [
      'Speed and clock drift',
      'A recorder whose clock runs fast or slow, or a copy played back at the wrong speed, shifts the whole trace. No speed correction was tried.',
    ],
    [
      'Where the hum came from',
      'Hum can enter through playback and re-recording, not only at the scene. A copy of a copy carries the hum of the last room it was played in.',
    ],
    [
      'Hum added or removed',
      'Hum can be filtered out or laid in on purpose. Nothing here tests for that.',
    ],
    [
      'The grid record itself',
      'The record is taken as published, gaps and timestamps included, and is not checked against a second source.',
    ],
    [
      'Shared grids',
      'Every place on one synchronous grid carries the same frequency at the same moment, so a match fits the whole grid, not one city.',
    ],
  ];
  return (
    <section id="limits" className="section" aria-labelledby="limits-h">
      <h2 id="limits-h" className="h2">
        What this cannot tell you
      </h2>
      <ul className="limits">
        {items.map(([k, v]) => (
          <li key={k}>
            <b>{k}.</b> {v}
          </li>
        ))}
      </ul>
      <h3 className="h3 limits__h">Checks not performed</h3>
      <ul className="limits">
        {unchecked.map(([k, v]) => (
          <li key={k}>
            <b>{k}.</b> {v}
          </li>
        ))}
      </ul>
    </section>
  );
}

function processingRecord(d: CaseDetail): string {
  const done = VISIBLE_STEPS.map(({ step, done: word }) => {
    const s = d.steps.find((x) => x.step === step);
    if (!s || s.status !== 'succeeded') return null;
    const took = s.durationMs !== null && s.durationMs >= 50 ? ` in ${fmtMs(s.durationMs)}` : '';
    return `${word.toLowerCase()}${took}`;
  }).filter(Boolean);
  if (!done.length) return '';
  const text = done.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export function Appendix({
  d,
  a,
  timing,
  series,
}: {
  d: CaseDetail;
  a: AnalyzeResult;
  timing: Timing | null;
  series: ReferenceSeries | null;
}) {
  const t = thresholdsOf(a);
  const s = a.match.searched[0];
  const plates = d.artifacts.filter((x) => x.mime === 'image/png');
  const evidence = d.artifacts.find((x) => x.kind === 'evidence_json');
  const tracked = a.enf.timesSec.length > 0;
  return (
    <>
      <Limits a={a} timing={timing} />
      <section id="method" className="section" aria-labelledby="method-h">
        <h2 id="method-h" className="h2">
          Method and provenance
        </h2>
        <dl className="method">
          <dt>Tracing</dt>
          <dd>
            Engine {a.engineVersion}. Short-time spectrum in {fmtNum(a.params.frameSec, 0)} s frames
            every {fmtNum(a.params.hopSec, 0)} s around harmonics{' '}
            {a.enf.harmonicsUsed.join(', ') || a.params.harmonics.join(', ')} of {a.grid.nominalHz}{' '}
            Hz, peaks interpolated between bins and combined at the fundamental. A frame counts when
            its hum is {fmtDb(t.frameSnrDb)} above the noise.
            {a.quality.frameErrorHz !== null &&
              ` Frame error, 1σ: ${fmtMilliHz(a.quality.frameErrorHz)}.`}
          </dd>
          {s && (
            <>
              <dt>Grid record</dt>
              <dd>
                {series ? (
                  <>
                    {series.title}, {series.area}, one reading every {fmtNum(series.periodSec, 0)}{' '}
                    s. Licence: {series.license}. Source:{' '}
                    <a href={series.url}>{new URL(series.url).hostname}</a>.
                  </>
                ) : (
                  <>
                    {s.source}, {s.area}.
                  </>
                )}{' '}
                Searched {fmtUtc(s.startUtc)} to {fmtUtc(s.endUtc)}, {fmtInt(offsetsTried(a))}{' '}
                alignments. Each placement scores r, the correlation of the two curves, and z, how
                far that r stands out from all the others tried.
              </dd>
            </>
          )}
          <dt id="method-strength">Strength</dt>
          <dd>
            <p className="method__lead">
              Strength is one scale for every finding: how far the measurement clears the
              engine&rsquo;s own threshold for reporting it at all.
            </p>
            <table className="table table--dense">
              <caption className="sr-only">How each strength word is computed</caption>
              <tbody>
                {methodRows(t).map((r) => (
                  <tr key={r.finding}>
                    <th scope="row">{r.finding}</th>
                    <td>{r.rule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </dd>
          <dt>Processing</dt>
          <dd>{processingRecord(d)}</dd>
          <dt>Files</dt>
          <dd>
            {evidence && (
              <>
                <a href={evidence.url} download={`ear-witness-${d.slug}-evidence.json`}>
                  Evidence card (JSON)
                </a>
                ,{' '}
              </>
            )}
            <a href={`/api/cases/${d.slug}/analysis.json`} download>
              engine analysis (JSON)
            </a>
          </dd>
        </dl>
        {plates.length > 0 && (
          <details className="disclose no-print">
            <summary>
              Raw engine output: {plural(plates.length, 'plot')} as drawn by the analyser, unstyled,
              x axis in seconds
            </summary>
            <div className="plates">
              {plates.map((p) => (
                <figure key={p.id}>
                  <img
                    src={p.url}
                    alt={plateCaption(p.kind, tracked, a.enf.detected)}
                    loading="lazy"
                    width={1200}
                    height={500}
                  />
                  <figcaption className="caption">
                    {plateCaption(p.kind, tracked, a.enf.detected)}
                  </figcaption>
                </figure>
              ))}
            </div>
          </details>
        )}
      </section>
    </>
  );
}

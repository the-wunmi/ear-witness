import type { AnalyzeResult, CaseDetail, ReferenceSeries } from '@ear-witness/contracts';
import { plateCaption, VISIBLE_STEPS } from '../../lib/copy';
import {
  fmtDb,
  fmtInt,
  fmtLength,
  fmtMilliHz,
  fmtMs,
  fmtNum,
  fmtUtc,
  plural,
} from '../../lib/format';
import { offsetsTried, searchedFull, type Timing } from '../../lib/report';
import { thresholdsOf } from '../../lib/strength';
import { Provenance } from './Exhibit';

type Limit = [string, string];

/**
 * The limits that bear on this report, built from what it contains: the search limit only when a
 * time was found, the drift limit only when a ± is shown, the record limit only when a record was
 * searched.
 */
function limitsOf(d: CaseDetail, a: AnalyzeResult, timing: Timing | null) {
  const cuts = a.edits.discontinuities.length;
  const scope = searchedFull(d, a);
  const here: Limit[] = [];
  if (timing && scope)
    here.push([
      'Other days',
      `${scope} The time is a best fit. Another day could fit as well or better.`,
    ]);
  here.push(
    cuts
      ? [
          'Why the hum breaks',
          'A break is not proof that anything was cut or hidden. §2 says what causes one.',
        ]
      : [
          'Small cuts',
          'A cut can be missed if it keeps the hum in step, or falls where the hum is too faint to read, so finding no break proves less than finding one.',
        ],
  );
  const general: Limit[] = [
    [
      'Where on the grid',
      'One grid can cover many countries. The hum can rule out a country whose grid runs at the other frequency, but it cannot say where on its own grid a recording was made.',
    ],
    [
      'The people',
      'The hum says nothing about who is speaking or whether they are telling the truth.',
    ],
    [
      'Other sources of hum',
      'Generators, inverters, backup power units and equipment built for the other frequency make hum too. A hum that does not fit a claimed place may come from such a source rather than the grid.',
    ],
    [
      'Compression and resampling',
      'Lossy codecs, noise suppression and resampling can weaken or smear the hum. Clear hum survives them; faint hum may not, and a re-encoded copy can lose hum the original had.',
    ],
    [
      'The thresholds',
      'Ear Witness sets its own thresholds. They have not been tested against real casework, so no error rate is claimed.',
    ],
  ];
  const unchecked: Limit[] = [
    ...(timing ? [driftLimit(a.input.durationSec)] : []),
    [
      'Where the hum came from',
      'Hum can enter through playback and re-recording, not only at the scene. A copy of a copy carries the hum of the last room it was played in.',
    ],
    [
      'Hum added or removed',
      'Hum can be filtered out or laid in on purpose. Ear Witness does not test for that.',
    ],
    ...(a.match.searched.length
      ? [
          [
            'The grid record itself',
            'The record is taken as published, gaps and timestamps included, and is not checked against a second source.',
          ] as Limit,
        ]
      : []),
  ];
  return { here, general, unchecked };
}

/** How far a 0.1% speed error moves the end of this recording, to put a size on drift. */
function driftLimit(durationSec: number): Limit {
  const off = durationSec * 0.001;
  return [
    'Speed and clock drift',
    `A recorder whose clock runs fast or slow, or a copy played back at the wrong speed, stretches the whole trace: 0.1% over ${fmtLength(durationSec)} is already ${off < 0.1 ? 'under 0.1' : fmtNum(off, 1)}\u00a0s. No speed correction was tried, so the ± figures allow only for the grid record’s step size, not for speed errors.`,
  ];
}

function LimitList({ items }: { items: Limit[] }) {
  return (
    <dl className="limits">
      {items.map(([k, v]) => (
        <div key={k} className="limits__item">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Limits({
  d,
  a,
  timing,
}: {
  d: CaseDetail;
  a: AnalyzeResult;
  timing: Timing | null;
}) {
  const { here, general, unchecked } = limitsOf(d, a, timing);
  return (
    <section id="limits" className="division" aria-labelledby="limits-h">
      <h2 id="limits-h" className="division__h">
        Limits
      </h2>
      <h3 className="h3 limits__h">For this recording</h3>
      <LimitList items={here} />
      <h3 className="h3 limits__h">In general</h3>
      <LimitList items={general} />
      <h3 className="h3 limits__h">Checks not performed</h3>
      <LimitList items={unchecked} />
    </section>
  );
}

/** The steps as run. A time check that had no record to search says so rather than "timed". */
function processingRecord(d: CaseDetail, a: AnalyzeResult): string {
  const done = VISIBLE_STEPS.map(({ step, done: word }) => {
    const s = d.steps.find((x) => x.step === step);
    if (!s || s.status !== 'succeeded') return null;
    if (step === 'match' && a.match.status !== 'matched' && a.match.status !== 'inconclusive')
      return a.match.reason === 'no_reference_for_grid'
        ? `timing skipped (no ${a.grid.nominalHz ?? 'mains'}\u00a0Hz grid record held)`
        : 'timing skipped';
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
      <Limits d={d} a={a} timing={timing} />
      <section id="method" className="division" aria-labelledby="method-h">
        <h2 id="method-h" className="division__h">
          Method and provenance
        </h2>
        <Provenance d={d} a={a} series={series} />
        <dl className="method">
          <dt>Tracing</dt>
          <dd>
            A short-time spectrum in {fmtNum(a.params.frameSec, 0)}&nbsp;s windows every{' '}
            {fmtNum(a.params.hopSec, 0)} s around harmonics{' '}
            {a.enf.harmonicsUsed.join(', ') || a.params.harmonics.join(', ')} of {a.grid.nominalHz}{' '}
            Hz. A reading counts when its hum is {fmtDb(t.frameSnrDb)} above the noise beside it.
            {a.quality.frameErrorHz !== null &&
              ` Estimated error of one reading (from the hum’s strength, not measured), one standard deviation: ${fmtMilliHz(a.quality.frameErrorHz)}.`}{' '}
            Because each one-second reading comes from a window {fmtNum(a.params.frameSec, 0)} s
            long, neighbouring readings share most of their audio and are not independent.
            Correlations between such curves run higher than independent samples would give, so r
            and z rank start times; they are not probabilities.
          </dd>
          {s && (
            <>
              <dt>Time search</dt>
              <dd>
                {searchedFull(d, a)} {fmtUtc(s.startUtc)} to {fmtUtc(s.endUtc)}:{' '}
                {fmtInt(offsetsTried(a))} start times
                {s.periodSec
                  ? `, one every ${fmtNum(s.periodSec, 0)}\u00a0s, the record’s step size`
                  : ''}
                . Each start time gets two numbers: r, the plain correlation of the two curves, and
                z, which ranks it. z comes from a second correlation, taken after slow drifts longer
                than a minute are removed, and says how far that score stands above all the other
                start times tried. The record is averaged over the same{' '}
                {fmtNum(a.params.frameSec, 0)} s as each reading before it is compared.
              </dd>
            </>
          )}
          <dt id="method-bars">Thresholds</dt>
          <dd>
            Each reading and the threshold it had to clear are listed under the findings, with the
            values this analysis used. <a href="/method#bars">Method</a> explains how each threshold
            is set.
          </dd>
          <dt>Practice</dt>
          <dd>
            The approach is the electric network frequency (ENF) criterion first set out for
            forensic use by C. Grigoras, &ldquo;Digital audio recording analysis: the Electric
            Network Frequency (ENF) Criterion&rdquo;,{' '}
            <i>International Journal of Speech, Language and the Law</i> 12(1), 2005. For recognised
            practice in audio authentication, see the ENFSI Forensic Speech and Audio Analysis
            Working Group&rsquo;s best practice manual for digital audio authenticity analysis. Ear
            Witness is not accredited against either.
          </dd>
          <dt>Processing</dt>
          <dd>{processingRecord(d, a)}</dd>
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
              Engine analysis (JSON)
            </a>
          </dd>
        </dl>
        {plates.length > 0 && (
          <details className="disclose no-print">
            <summary>
              Raw engine output: {plural(plates.length, 'plot')} as the analyser drew them,
              unstyled, x axis in seconds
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

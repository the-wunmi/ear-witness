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
      `${scope} The time found is a candidate: a match on another day cannot be ruled out.`,
    ]);
  here.push(
    cuts
      ? [
          'Why the hum breaks',
          'A break can be an honest edit, a pause and resume, or a dropout. It shows that the recording is not one continuous capture, not that anything was hidden.',
        ]
      : [
          'Small cuts',
          'A cut that lands at a matching phase and frequency can be missed, so finding no break is weaker evidence than finding one.',
        ],
  );
  const general: Limit[] = [
    [
      'Where on the grid',
      'A grid spans many countries. Hum on one frequency is not consistent with a grid on the other as its source, but it cannot place a recording within its own grid.',
    ],
    [
      'The people',
      'Who is speaking, or whether they are telling the truth. The hum carries nothing about them.',
    ],
    [
      'Other sources of hum',
      'Generators, inverters, UPS units and equipment built for the other frequency make hum too. A hum that contradicts a claimed place may come from such a source rather than the grid.',
    ],
    [
      'Compression and resampling',
      'Lossy codecs, noise suppression and resampling can weaken or smear the hum. A clean trace survives them; a faint one may not, and a re-encoded copy can lose hum the original had.',
    ],
    [
      'The bars',
      'Each bar is the engine’s own and has not been validated against casework, so no error rate is claimed.',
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
      'Hum can be filtered out or laid in on purpose. Nothing here tests for that.',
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
    `A recorder whose clock runs fast or slow, or a copy played back at the wrong speed, stretches the whole trace: 0.1% over ${fmtLength(durationSec)} is already ${off < 0.1 ? 'under 0.1' : fmtNum(off, 1)}\u00a0s. No speed correction was tried, so each ± covers the grid record’s resolution only.`,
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
      <Limits d={d} a={a} timing={timing} />
      <section id="method" className="division" aria-labelledby="method-h">
        <h2 id="method-h" className="division__h">
          Method and provenance
        </h2>
        <Provenance d={d} a={a} series={series} />
        <dl className="method">
          <dt>Tracing</dt>
          <dd>
            A short-time spectrum in {fmtNum(a.params.frameSec, 0)}&nbsp;s frames every{' '}
            {fmtNum(a.params.hopSec, 0)} s around harmonics{' '}
            {a.enf.harmonicsUsed.join(', ') || a.params.harmonics.join(', ')} of {a.grid.nominalHz}{' '}
            Hz. A frame counts when its hum is {fmtDb(t.frameSnrDb)} above the noise beside it.
            {a.quality.frameErrorHz !== null &&
              ` Frame error, one standard deviation: ${fmtMilliHz(a.quality.frameErrorHz)}.`}{' '}
            Because each one-second reading comes from a frame {fmtNum(a.params.frameSec, 0)} s
            long, neighbouring readings share most of their audio and are not independent.
            Correlations between such curves run higher than independent samples would give, so r
            and z are used to rank placements, not as probabilities.
          </dd>
          {s && (
            <>
              <dt>Time search</dt>
              <dd>
                {searchedFull(d, a)} {fmtUtc(s.startUtc)} to {fmtUtc(s.endUtc)},{' '}
                {fmtInt(offsetsTried(a))} alignments, at the record&rsquo;s{' '}
                {s.periodSec ? `${fmtNum(s.periodSec, 0)}\u00a0s` : ''} resolution. Each placement
                scores r, the correlation of the two curves, and z, how far that r stands out from
                all the others tried. The record is averaged over the same{' '}
                {fmtNum(a.params.frameSec, 0)} s as each reading before it is compared.
              </dd>
            </>
          )}
          <dt id="method-bars">Bars</dt>
          <dd>
            Each reading and the bar it had to pass are listed under the findings, from the values
            this analysis used. <a href="/method#bars">Method</a> explains how each bar is set.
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
              Engine analysis (JSON)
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

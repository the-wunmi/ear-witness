import type { AnalyzeResult, CaseDetail, ReferenceSeries } from '@ear-witness/contracts';
import { useReferences } from '../../api/queries';
import {
  fmtBytes,
  fmtDate,
  fmtDb,
  fmtDuration,
  fmtInt,
  fmtNum,
  fmtUtc,
  keepUnits,
} from '../../lib/format';
import { thresholdsOf } from '../../lib/strength';
import { dateline } from './ReportFrame';

function host(url: string | null): string | null {
  try {
    return new URL(url ?? '').hostname;
  } catch {
    return null;
  }
}

/** "fc609f…8c77": enough to tell two files apart at a glance; the full hash is in Method. */
function shortHash(h: string): string {
  return `${h.slice(0, 6)}…${h.slice(-4)}`;
}

function fileName(d: CaseDetail): string {
  const from = d.sourceType === 'url' ? host(d.sourceUrl) : null;
  return (
    d.media?.originalFilename ??
    d.received?.filename ??
    (from ? `the file at ${from}` : 'the uploaded file')
  );
}

/** One line under the lede: which file, its fingerprint and when it was received. */
export function FileLine({ d }: { d: CaseDetail }) {
  const m = d.media;
  const sha = m?.sha256 ?? d.received?.sha256 ?? null;
  const facts = [
    m ? fmtDuration(m.durationSec) : null,
    fmtBytes(m?.sizeBytes ?? d.received?.sizeBytes ?? null),
  ].filter((x) => x && x !== '—');
  return (
    <p className="fileline">
      <span>
        Report <span className="mono">{d.slug}</span>
      </span>
      <span>
        {!m && !d.received && d.sourceUrl ? (
          <>
            Link to <span className="fileline__name">{host(d.sourceUrl) ?? d.sourceUrl}</span>
          </>
        ) : (
          <>
            File <span className="fileline__name">{fileName(d)}</span>
          </>
        )}
        {facts.length > 0 && <>, {keepUnits(facts.join(', '))}</>}
      </span>
      {sha && (
        <span>
          SHA-256{' '}
          <a className="mono" href="#provenance" title={sha}>
            {shortHash(sha)}
          </a>
        </span>
      )}
      <span>{keepUnits(dateline(d))}</span>
    </p>
  );
}

/** "100%", or "over 99% (1 of 713 too faint)": never rounds a faint second away. */
function readable(a: AnalyzeResult): string {
  const total = a.enf.timesSec.length;
  const faint = a.enf.freqHz.filter((v) => v === null).length;
  if (!total || !faint) return '100%';
  const share = (total - faint) / total;
  return share > 0.99
    ? `over 99% (${faint} of ${fmtInt(total)} too faint)`
    : `${Math.floor(share * 100)}%`;
}

/** Format names as ffprobe gives them, without the repeats ("flac / flac" is "flac"). */
function formatOf(f: string | null): string | null {
  if (!f) return null;
  const parts = [...new Set(f.split(' / '))];
  return parts.join(' / ');
}

/** What was examined and against what: identity, custody, reference and engine settings. */
export function Provenance({
  d,
  a,
  series,
}: {
  d: CaseDetail;
  a: AnalyzeResult | null;
  series: ReferenceSeries | null;
}) {
  const refs = useReferences();
  const m = d.media;
  const st = a?.enf.stats ?? null;
  const t = thresholdsOf(a);
  const searched = a?.match.searched[0] ?? null;
  const held = searched ? refs.data?.sources.find((s) => s.source === searched.source) : undefined;
  const fetched = d.steps.find((x) => x.step === 'fetch')?.finishedAt ?? null;
  const via =
    m?.fetchedVia === 'apify'
      ? 'Downloaded by a media extractor from a post at'
      : 'Downloaded from';
  return (
    <dl className="exhibit" id="provenance" aria-label="Provenance">
      <dt>File</dt>
      <dd>
        {keepUnits(
          [
            fileName(d),
            m ? fmtDuration(m.durationSec) : null,
            fmtBytes(m?.sizeBytes ?? d.received?.sizeBytes ?? null),
          ]
            .filter((x) => x && x !== '—')
            .join(', '),
        )}
        {m && (
          <span className="exhibit__day">
            {keepUnits(
              [
                formatOf(m.format) ? `Container and codec: ${formatOf(m.format)}` : null,
                m.originalSampleRate
                  ? `native sample rate ${fmtInt(m.originalSampleRate)} Hz`
                  : null,
                `analysis rate ${fmtInt(m.analysisSampleRate)} Hz, mono`,
              ]
                .filter(Boolean)
                .join('; '),
            )}
            .
          </span>
        )}
        <span className="exhibit__note">
          Bit depth, channel count, encoder tags and embedded timestamps are not read by this
          version.
        </span>
      </dd>
      <dt>Source</dt>
      <dd>
        {d.sourceType === 'url' ? (
          <>
            {via} <span className="mono">{d.sourceUrl}</span>
            {fetched ? `, ${fmtUtc(fetched)}` : ''}. HTTP response headers are not kept.
          </>
        ) : (
          'Uploaded on this site. Ear Witness has no accounts, so the uploader is not identified.'
        )}
      </dd>
      {(m || d.received) && (
        <>
          <dt>SHA-256</dt>
          <dd>
            <span className="mono">{m?.sha256 ?? d.received?.sha256}</span>
            <span className="exhibit__note">
              Of the bytes as received. The analysed audio is decoded from these bytes and resampled
              to mono{m ? ` at ${fmtInt(m.analysisSampleRate)} Hz` : ''}, with no lossy step in
              between.
            </span>
          </dd>
        </>
      )}
      <dt>Received</dt>
      <dd>{fmtUtc(d.createdAt)}</dd>
      {d.status === 'completed' && (
        <>
          <dt>Finished</dt>
          <dd>{fmtUtc(d.updatedAt)}</dd>
        </>
      )}
      {a && a.grid.nominalHz !== null && (
        <>
          <dt>Hum</dt>
          <dd>
            {keepUnits(
              `Harmonics ${(a.enf.harmonicsUsed.length ? a.enf.harmonicsUsed : a.params.harmonics).join(', ')} of ${a.grid.nominalHz} Hz`,
            )}
            {st &&
              keepUnits(
                `; median reading ${fmtDb(st.medianSnrDb)} above background noise (a reading counts from ${fmtDb(t.frameSnrDb)}); ${readable(a)} of seconds readable`,
              )}
            .
          </dd>
        </>
      )}
      {searched && (
        <>
          <dt>Grid record</dt>
          <dd>
            {series?.title ?? held?.title ?? `${searched.area} grid record`}
            {series?.days.map((day) => (
              <span key={day.date} className="exhibit__day">
                Day file {fmtDate(`${day.date}T00:00:00Z`)}, SHA-256{' '}
                <span className="mono">{day.sha256}</span>
              </span>
            ))}
            {held?.lastSyncAt && (
              <span className="exhibit__day">
                Stored by Ear Witness; last checked against the publisher&rsquo;s copy{' '}
                {fmtUtc(held.lastSyncAt)}.
              </span>
            )}
          </dd>
        </>
      )}
      {a && (
        <>
          <dt>Engine</dt>
          <dd>
            Ear Witness hum engine {a.engineVersion}. Hann window of {fmtNum(a.params.frameSec, 0)}{' '}
            s every {fmtNum(a.params.hopSec, 0)} s, zero-padded to bins of at most 0.01 Hz; each
            peak placed between bins on a log-parabola; harmonics combined at the fundamental. Grid
            frequency:{' '}
            {a.params.gridRequested === 'auto'
              ? 'detected from the hum'
              : `set by hand to ${a.params.gridRequested} Hz`}
            .
          </dd>
        </>
      )}
    </dl>
  );
}

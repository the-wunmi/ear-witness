import type { AnalyzeResult, CaseDetail, ReferenceSeries } from '@ear-witness/contracts';
import { fmtBytes, fmtDate, fmtDb, fmtDuration, fmtInt, fmtNum, keepUnits } from '../../lib/format';

function host(url: string | null): string | null {
  try {
    return new URL(url ?? '').hostname;
  } catch {
    return null;
  }
}

/** What was examined and against what, before any finding: identity, reference and quality. */
export function Exhibit({
  d,
  a,
  series,
}: {
  d: CaseDetail;
  a: AnalyzeResult | null;
  series: ReferenceSeries | null;
}) {
  const m = d.media;
  const st = a?.enf.stats ?? null;
  const from = d.sourceType === 'url' ? host(d.sourceUrl) : null;
  const file = m
    ? [
        m.originalFilename ?? (from ? `fetched from ${from}` : 'uploaded file'),
        m.format && new Set(m.format.split(' / ')).size === 1 ? m.format.split(' / ')[0] : m.format,
        fmtDuration(m.durationSec),
        fmtBytes(m.sizeBytes),
        m.originalSampleRate ? `${fmtInt(m.originalSampleRate)} Hz` : null,
      ]
        .filter(Boolean)
        .join(', ')
    : from
      ? `Link to ${from}`
      : 'Uploaded file';
  const searched = a?.match.searched[0] ?? null;
  return (
    <dl className="exhibit" aria-label="Exhibit">
      <dt>File</dt>
      <dd>
        {keepUnits(file)}
        {m && <>; analysed as mono at {fmtInt(m.analysisSampleRate)}&nbsp;Hz</>}
      </dd>
      {m && (
        <>
          <dt>SHA-256</dt>
          <dd className="mono">{m.sha256}</dd>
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
                `; median signal ${fmtDb(st.medianSnrDb)} above noise; ${fmtNum(st.validFrameRatio * 100, 0)}% of seconds readable`,
              )}
          </dd>
        </>
      )}
      {searched && (
        <>
          <dt>Grid record</dt>
          <dd>
            {series ? series.title : `${searched.source}, ${searched.area}`}
            {series?.days.map((day) => (
              <span key={day.date} className="exhibit__day">
                {fmtDate(`${day.date}T00:00:00Z`)}, SHA-256{' '}
                <span className="mono">{day.sha256}</span>
              </span>
            ))}
          </dd>
        </>
      )}
      {a && (
        <>
          <dt>Engine</dt>
          <dd>Ear Witness hum engine {a.engineVersion}</dd>
        </>
      )}
    </dl>
  );
}

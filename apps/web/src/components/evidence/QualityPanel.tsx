import type { Media, Quality } from '@ear-witness/contracts';
import { Panel, Readouts } from '../bits';
import { QUALITY_LABELS } from '../../lib/copy';
import { fmtBytes, fmtDb, fmtDuration, fmtMilliHz, fmtPct } from '../../lib/format';

export function QualityPanel({ quality, media }: { quality: Quality; media: Media | null }) {
  return (
    <Panel id="quality" label="05 · Instrument" title="Signal quality and source">
      <div className={`meter meter--${quality.rating}`}>
        <span className="meter__label">Hum quality</span>
        <span className="meter__track" aria-hidden="true">
          <span className="meter__fill" style={{ width: `${Math.round(quality.score * 100)}%` }} />
        </span>
        <span className="meter__val">
          {QUALITY_LABELS[quality.rating]} · {fmtPct(quality.score)}
        </span>
      </div>
      <Readouts
        items={[
          { label: 'Median SNR', value: fmtDb(quality.medianSnrDb) },
          { label: 'Readable frames', value: fmtPct(quality.validFrameRatio) },
          { label: 'Frame error (1σ)', value: fmtMilliHz(quality.frameErrorHz) },
          { label: 'Analysed length', value: fmtDuration(quality.durationSec) },
          ...(media
            ? [
                { label: 'Container / codec', value: media.format ?? '—' },
                {
                  label: 'Sample rate',
                  value: `${media.originalSampleRate ? `${media.originalSampleRate.toLocaleString('en-US')} Hz → ` : ''}${media.analysisSampleRate.toLocaleString('en-US')} Hz`,
                },
                { label: 'File size', value: fmtBytes(media.sizeBytes) },
                { label: 'Obtained via', value: media.fetchedVia },
              ]
            : []),
        ]}
      />
      {media && (
        <p className="hash">
          <span>SHA-256</span> <code>{media.sha256}</code>
        </p>
      )}
      {quality.warnings.length > 0 && (
        <ul className="warnings" aria-label="Engine warnings">
          {quality.warnings.map((w) => (
            <li key={w.code}>
              <code>{w.code}</code> {w.message}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

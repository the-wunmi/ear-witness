import type { AnalyzeResult } from '@ear-witness/contracts';
import { useMemo } from 'react';
import { Panel, Readouts } from '../bits';
import { TraceChart, type ChartMarker, type ChartSeries } from '../TraceChart';
import { DISCONTINUITY_LABELS } from '../../lib/copy';
import { fmtClock, fmtDb, fmtHz, fmtMilliHz, fmtPct } from '../../lib/format';

export function EnfSection({ analysis }: { analysis: AnalyzeResult }) {
  const { enf, quality, edits } = analysis;
  const series = useMemo<ChartSeries[]>(
    () => [
      { key: 'enf', label: 'ENF', values: enf.freqHz, tone: 'signal', band: quality.frameErrorHz },
    ],
    [enf.freqHz, quality.frameErrorHz],
  );
  const markers = useMemo<ChartMarker[]>(
    () =>
      edits.discontinuities.map((d, i) => ({
        id: `d${i}`,
        x: d.timeSec,
        label: `${DISCONTINUITY_LABELS[d.kind]} at ${fmtClock(d.timeSec, true)}, confidence ${fmtPct(d.confidence)}`,
      })),
    [edits.discontinuities],
  );
  const s = enf.stats;
  return (
    <Panel id="enf" label="Trace" title="Mains frequency over the recording">
      <TraceChart
        title="Electrical network frequency"
        description={`Estimated mains frequency from ${enf.timesSec.length} frames of ${enf.frameSec} s every ${enf.hopSec} s, using harmonics ${enf.harmonicsUsed.join(', ')}. Breaks in the line are frames too noisy to read. ${edits.discontinuities.length} probable edit markers.`}
        x={enf.timesSec}
        series={series}
        markers={markers}
        formatX={(t) => fmtClock(t)}
        formatY={(v) => fmtHz(v, 4)}
        yUnit="Hz"
        minYSpan={0.02}
        readout={(i) => {
          const snr = enf.snrDb[i];
          return snr === undefined ? null : (
            <span className="readout--muted">SNR {fmtDb(snr)}</span>
          );
        }}
      />
      {s && (
        <Readouts
          items={[
            { label: 'Mean', value: fmtHz(s.meanHz, 4) },
            { label: 'Spread (σ)', value: fmtMilliHz(s.stdHz) },
            { label: 'Range', value: `${fmtHz(s.minHz, 3)} – ${fmtHz(s.maxHz, 3)}` },
            { label: 'Median SNR', value: fmtDb(s.medianSnrDb) },
            { label: 'Readable frames', value: fmtPct(s.validFrameRatio) },
            {
              label: 'Frame error (1σ)',
              value: fmtMilliHz(quality.frameErrorHz),
              hint: 'Estimated error bar of a single frame frequency estimate',
            },
          ]}
        />
      )}
    </Panel>
  );
}

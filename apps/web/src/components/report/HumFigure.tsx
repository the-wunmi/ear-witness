import type { AnalyzeResult } from '@ear-witness/contracts';
import { useElementWidth } from '../../hooks/useElementWidth';
import {
  bandPath,
  clockTicks,
  linePath,
  linearScale,
  nearestIndex,
  niceTicks,
} from '../../lib/chart';
import { fmtClock, fmtDb, fmtDegrees, fmtHz, fmtMilliHz, fmtNum } from '../../lib/format';
import { Ruling, Scrubber, XAxis, YAxis } from './charts';

export interface CutMark {
  timeSec: number;
  label: string;
}

interface Props {
  a: AnalyzeResult;
  cuts: CutMark[];
  cursor: number | null;
  onCursor: (t: number | null) => void;
  /** Level a frame's hum must reach to count, for the idle readout. */
  frameSnrDb: number;
}

export function HumFigure({ a, cuts, cursor, onCursor, frameSnrDb }: Props) {
  const [ref, width] = useElementWidth<HTMLDivElement>(900);
  const enf = a.enf;
  const sigma = a.quality.frameErrorHz ?? 0;
  const narrow = width < 560;

  const m = { left: narrow ? 46 : 60, right: narrow ? 4 : 16, top: 30 };
  const plotH = narrow ? 210 : 270;
  const height = m.top + plotH + 50;
  const x1 = width - m.right;
  const duration = a.input.durationSec;

  const ys = enf.freqHz.filter((v): v is number => v !== null);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const st = enf.stats;
  const idle = (
    <>
      {ys.length.toLocaleString('en-GB')} readings, {fmtHz(lo, 3)} to {fmtHz(hi, 3)}
      {st
        ? `; median per-frame signal ${fmtDb(st.medianSnrDb)} above noise, a frame counting from ${fmtDb(frameSnrDb)}`
        : ''}
    </>
  );
  if (width <= 0) {
    return (
      <div ref={ref}>
        <p className="readout">{idle}</p>
        <div style={{ height }} />
      </div>
    );
  }

  const sx = linearScale(0, duration, m.left, x1);
  const pad = Math.max(0.01, (hi - lo) * 0.12);
  const yTicks = niceTicks(lo - pad, hi + pad, narrow ? 4 : 5);
  const y0 = Math.min(lo - pad, yTicks[0] ?? lo);
  const y1 = Math.max(hi + pad, yTicks[yTicks.length - 1] ?? hi);
  const sy = linearScale(y0, y1, m.top + plotH, m.top);
  const xTicks = clockTicks(0, duration, x1 - m.left);
  const paths = {
    line: linePath(enf.timesSec, enf.freqHz, sx, sy),
    band: sigma > 0 ? bandPath(enf.timesSec, enf.freqHz, sigma, sx, sy) : '',
  };

  const i = cursor === null ? -1 : nearestIndex(enf.timesSec, cursor);
  const at = i >= 0 ? enf.timesSec[i]! : null;
  const f = i >= 0 ? (enf.freqHz[i] ?? null) : null;
  const snr = i >= 0 ? (enf.snrDb[i] ?? null) : null;
  const readout =
    at === null ? null : (
      <>
        At <b>{fmtClock(at)}</b>: {f === null ? 'no reliable reading' : fmtHz(f, 3)}
        {snr !== null && `; this frame's signal ${fmtDb(snr)} above noise`}
      </>
    );
  const valueText =
    at === null
      ? 'No position chosen'
      : `${fmtClock(at)}, ${f === null ? 'no reliable reading' : fmtHz(f, 3)}`;
  const clip = `hum-clip-${a.engineVersion.replace(/\W/g, '')}`;

  return (
    <div ref={ref}>
      <Scrubber
        label="Position in the recording"
        min={0}
        max={Math.floor(duration)}
        step={1}
        bigStep={60}
        value={cursor}
        onChange={onCursor}
        valueText={valueText}
        readout={readout}
        idle={idle}
        pxToValue={(px) => ((px - m.left) / (x1 - m.left)) * duration}
      >
        <svg className="chart" width={width} height={height} aria-hidden="true">
          <defs>
            <clipPath id={clip}>
              <rect x={m.left} y={m.top} width={Math.max(0, x1 - m.left)} height={plotH} />
            </clipPath>
          </defs>
          <Ruling
            xTicks={xTicks}
            yTicks={yTicks}
            sx={sx}
            sy={sy}
            x0={m.left}
            x1={x1}
            y0={m.top}
            y1={m.top + plotH}
          />
          <YAxis
            ticks={yTicks}
            sy={sy}
            x0={m.left}
            x1={x1}
            format={(v) => fmtNum(v, 2)}
            unit="Hz"
          />
          <line className="baseline" x1={m.left} x2={x1} y1={m.top + plotH} y2={m.top + plotH} />
          {paths.band && <path className="band" d={paths.band} clipPath={`url(#${clip})`} />}
          <path className="rec" d={paths.line} clipPath={`url(#${clip})`} />
          {cuts.map((c, k) => {
            const x = sx(c.timeSec);
            const flip = x > x1 - 190;
            return (
              <g key={c.timeSec}>
                <line className="cut" x1={x} x2={x} y1={m.top} y2={m.top + plotH} />
                {cuts.length <= 3 && (
                  <text
                    className="label-alarm"
                    x={x + (flip ? -6 : 6)}
                    y={m.top + 14 + k * 16}
                    textAnchor={flip ? 'end' : 'start'}
                  >
                    {c.label}
                  </text>
                )}
              </g>
            );
          })}
          {at !== null && (
            <g>
              <line className="cursor" x1={sx(at)} x2={sx(at)} y1={m.top} y2={m.top + plotH} />
              {f !== null && <circle className="cursor-dot" cx={sx(at)} cy={sy(f)} r={3.5} />}
            </g>
          )}
          <XAxis
            ticks={xTicks}
            sx={sx}
            y={m.top + plotH}
            format={(v) => fmtClock(v)}
            title="time into the recording (m:ss)"
            x0={m.left}
            x1={x1}
          />
        </svg>
      </Scrubber>
    </div>
  );
}

export function cutLabel(timeSec: number, phaseRad: number | null, stepHz: number | null): string {
  if (phaseRad !== null) return `${fmtClock(timeSec)} cut, phase jumps ${fmtDegrees(phaseRad)}`;
  if (stepHz !== null) return `${fmtClock(timeSec)} cut, steps ${fmtMilliHz(stepHz, 0, true)}`;
  return `${fmtClock(timeSec)} gap in the hum`;
}

/** Half-width of the ±1σ band in pixels on a chart of the given height; below 1 px it cannot be seen. */
export function sigmaVisible(a: AnalyzeResult): boolean {
  const ys = a.enf.freqHz.filter((v): v is number => v !== null);
  if (!ys.length || !a.quality.frameErrorHz) return false;
  const span = Math.max(...ys) - Math.min(...ys) + 0.02;
  return (a.quality.frameErrorHz / span) * 200 >= 1;
}

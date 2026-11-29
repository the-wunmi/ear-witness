import type { AnalyzeResult, HumBand } from '@ear-witness/contracts';
import { useMemo } from 'react';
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
import { Scrubber, XAxis, YAxis } from './charts';

const PAPER: [number, number, number] = [0xf4, 0xf1, 0xea];
const INK: [number, number, number] = [0x1a, 0x1a, 0x18];

/** The hum band as an image on paper: ink where the column's power peaks, paper where it is 16 dB down. */
function bandImage(band: HumBand | null | undefined): string | null {
  if (!band || typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = band.cols;
  canvas.height = band.rows;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }
  if (!ctx) return null;
  const bytes = Uint8Array.from(atob(band.data), (c) => c.charCodeAt(0));
  const img = ctx.createImageData(band.cols, band.rows);
  for (let r = 0; r < band.rows; r++) {
    for (let c = 0; c < band.cols; c++) {
      // Only the top ~7 dB of each column is inked, so the ridge reads as a line, not a glow.
      const v = (bytes[r * band.cols + c] ?? 0) / 255;
      const t = Math.min(1, Math.max(0, (v - 0.56) / 0.44)) ** 1.6;
      const o = ((band.rows - 1 - r) * band.cols + c) * 4;
      img.data[o] = PAPER[0] + (INK[0] - PAPER[0]) * t;
      img.data[o + 1] = PAPER[1] + (INK[1] - PAPER[1]) * t;
      img.data[o + 2] = PAPER[2] + (INK[2] - PAPER[2]) * t;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

export interface CutMark {
  timeSec: number;
  label: string;
}

interface Props {
  a: AnalyzeResult;
  cuts: CutMark[];
  cursor: number | null;
  onCursor: (t: number | null) => void;
}

export function HumFigure({ a, cuts, cursor, onCursor }: Props) {
  const [ref, width] = useElementWidth<HTMLDivElement>(900);
  const enf = a.enf;
  const sigma = a.quality.frameErrorHz ?? 0;
  const band = a.humBand ?? null;
  const image = useMemo(() => bandImage(band), [band]);
  const narrow = width < 560;

  const m = { left: narrow ? 52 : 60, right: narrow ? 10 : 16, top: 24 };
  const stripH = band ? (narrow ? 56 : 72) : 0;
  const stripGap = band ? 14 : 0;
  const plotH = narrow ? 200 : 250;
  const traceTop = m.top + stripH + stripGap;
  const height = traceTop + plotH + 48;
  const x1 = width - m.right;
  const duration = a.input.durationSec;

  const sx = linearScale(0, duration, m.left, x1);
  const ys = enf.freqHz.filter((v): v is number => v !== null);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const pad = Math.max(0.01, (hi - lo) * 0.12);
  const yTicks = niceTicks(lo - pad, hi + pad, narrow ? 4 : 5);
  const y0 = Math.min(lo - pad, yTicks[0] ?? lo);
  const y1 = Math.max(hi + pad, yTicks[yTicks.length - 1] ?? hi);
  const sy = linearScale(y0, y1, traceTop + plotH, traceTop);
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
        {snr !== null && `, signal ${fmtDb(snr)} above noise`}
      </>
    );
  const valueText =
    at === null
      ? 'No position chosen'
      : `${fmtClock(at)}, ${f === null ? 'no reliable reading' : fmtHz(f, 3)}`;

  const bandLabels = band
    ? [band.centerHz + band.halfWidthHz, band.centerHz, band.centerHz - band.halfWidthHz]
    : [];
  const stripY = linearScale(
    band ? band.centerHz - band.halfWidthHz : 0,
    band ? band.centerHz + band.halfWidthHz : 1,
    m.top + stripH,
    m.top,
  );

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
        hint={
          narrow
            ? 'Tap the chart to read a value.'
            : 'Point at the chart, or focus it and use the arrow keys, to read a value.'
        }
        pxToValue={(px) => ((px - m.left) / (x1 - m.left)) * duration}
      >
        <svg className="chart" width={width} height={height} aria-hidden="true">
          {band && (
            <g>
              {image && (
                <image
                  href={image}
                  x={sx(band.t0Sec - band.stepSec / 2)}
                  y={m.top}
                  width={
                    sx(band.t0Sec + (band.cols - 0.5) * band.stepSec) -
                    sx(band.t0Sec - band.stepSec / 2)
                  }
                  height={stripH}
                  preserveAspectRatio="none"
                />
              )}
              <rect
                x={m.left}
                y={m.top}
                width={x1 - m.left}
                height={stripH}
                fill="none"
                stroke="#c9c2b2"
              />
              {bandLabels.map((v) => (
                <text key={v} x={m.left - 8} y={stripY(v) + 4} textAnchor="end">
                  {fmtNum(v, 1)}
                </text>
              ))}
              <text className="axis-title" x={m.left} y={m.top - 8}>
                {band.harmonic > 1
                  ? `Hum band, read at the ${ordinal(band.harmonic)} harmonic and scaled to ${band.centerHz} Hz`
                  : 'Hum band'}
              </text>
            </g>
          )}
          <YAxis
            ticks={yTicks}
            sy={sy}
            x0={m.left}
            x1={x1}
            format={(v) => fmtNum(v, 2)}
            title="Hz"
          />
          <line
            className="baseline"
            x1={m.left}
            x2={x1}
            y1={traceTop + plotH}
            y2={traceTop + plotH}
          />
          {paths.band && <path className="band" d={paths.band} />}
          <path className="rec" d={paths.line} />
          {cuts.map((c, k) => (
            <g key={c.timeSec}>
              <line
                className="cut"
                x1={sx(c.timeSec)}
                x2={sx(c.timeSec)}
                y1={m.top}
                y2={traceTop + plotH}
              />
              <text
                className="label-alarm"
                x={sx(c.timeSec) + (sx(c.timeSec) > x1 - 170 ? -6 : 6)}
                y={traceTop + 14 + k * 16}
                textAnchor={sx(c.timeSec) > x1 - 170 ? 'end' : 'start'}
              >
                {c.label}
              </text>
            </g>
          ))}
          {at !== null && (
            <g>
              <line className="cursor" x1={sx(at)} x2={sx(at)} y1={m.top} y2={traceTop + plotH} />
              {f !== null && <circle cx={sx(at)} cy={sy(f)} r={3.5} fill="#1f3f73" />}
            </g>
          )}
          <XAxis
            ticks={xTicks}
            sx={sx}
            y={traceTop + plotH}
            format={(v) => fmtClock(v)}
            title="time into the recording (m:ss)"
            x1={x1}
          />
        </svg>
      </Scrubber>
    </div>
  );
}

function ordinal(k: number): string {
  return k === 2 ? '2nd' : k === 3 ? '3rd' : `${k}th`;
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

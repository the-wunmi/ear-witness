import type { AnalyzeResult } from '@ear-witness/contracts';
import type { ReactNode } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth';
import {
  bandPath,
  clockTicks,
  linePath,
  linearScale,
  nearestIndex,
  niceTicks,
} from '../../lib/chart';
import { fmtClock, fmtDb, fmtDegrees, fmtHz, fmtIn, fmtMilliHz, fmtNum } from '../../lib/format';
import { Cursor, Ruling, Scrubber, XAxis, YAxis } from './charts';

export interface CutMark {
  timeSec: number;
  label: string;
}

/** What Fig. 1 draws: the trace, its frame error and the breaks. */
export interface HumTrace {
  timesSec: number[];
  freqHz: Array<number | null>;
  /** Per-frame level above noise; frames under `frameSnrDb` are marked as unreadable. */
  snrDb?: Array<number | null>;
  durationSec: number;
  sigmaHz: number;
  cuts: CutMark[];
  frameSnrDb?: number;
}

export function traceOf(a: AnalyzeResult, cuts: CutMark[], frameSnrDb: number): HumTrace {
  return {
    timesSec: a.enf.timesSec,
    freqHz: a.enf.freqHz,
    snrDb: a.enf.snrDb,
    durationSec: a.input.durationSec,
    sigmaHz: a.quality.frameErrorHz ?? 0,
    cuts,
    frameSnrDb,
  };
}

/** Stretches of seconds with no usable reading, as [from, to] in recording time. */
function unreadable(tr: HumTrace): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  tr.timesSec.forEach((t, i) => {
    const f = tr.freqHz[i];
    const snr = tr.snrDb?.[i];
    const bad =
      f === null ||
      f === undefined ||
      (tr.frameSnrDb !== undefined && snr !== null && snr !== undefined && snr < tr.frameSnrDb);
    if (!bad) return;
    const last = out[out.length - 1];
    if (last && t - last[1] <= 1.01) last[1] = t;
    else out.push([t, t]);
  });
  return out;
}

/**
 * Fig. 1. The same drawing serves the report, where the reader can step through it, and the home
 * page example, where it is still.
 */
export function HumPlot({
  trace,
  cursor = null,
  onCursor,
  summary,
  label,
}: {
  trace: HumTrace;
  cursor?: number | null;
  onCursor?: (t: number | null) => void;
  summary?: ReactNode;
  /** Text alternative when the figure is not interactive. */
  label?: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(900);
  const narrow = width < 560;
  const m = { left: narrow ? 46 : 60, right: narrow ? 4 : 16, top: 30 };
  const plotH = narrow ? 210 : 270;
  const height = m.top + plotH + 50;
  const x1 = width - m.right;
  const duration = trace.durationSec;

  const ys = trace.freqHz.filter((v): v is number => v !== null);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);

  if (width <= 0) {
    return (
      <div ref={ref}>
        {summary && <p className="readout">{summary}</p>}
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
  const bottom = m.top + plotH;
  const xTicks = clockTicks(0, duration, x1 - m.left);
  const line = linePath(trace.timesSec, trace.freqHz, sx, sy);
  const band =
    trace.sigmaHz > 0 ? bandPath(trace.timesSec, trace.freqHz, trace.sigmaHz, sx, sy) : '';
  const gaps = unreadable(trace);
  const clip = `hum-clip-${Math.round(duration)}-${trace.timesSec.length}`;

  const i = cursor === null ? -1 : nearestIndex(trace.timesSec, cursor);
  const at = i >= 0 ? trace.timesSec[i]! : null;
  const f = i >= 0 ? (trace.freqHz[i] ?? null) : null;
  const snr = i >= 0 ? (trace.snrDb?.[i] ?? null) : null;

  const svg = (
    <svg
      className="chart"
      width={width}
      height={height}
      {...(onCursor ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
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
        y1={bottom}
      />
      <YAxis ticks={yTicks} sy={sy} x0={m.left} x1={x1} format={(v) => fmtNum(v, 2)} unit="Hz" />
      <line className="baseline" x1={m.left} x2={x1} y1={bottom} y2={bottom} />
      {band && <path className="band" d={band} clipPath={`url(#${clip})`} />}
      <path className="rec" d={line} clipPath={`url(#${clip})`} />
      {gaps.map(([a, b]) => (
        <rect
          key={a}
          className="unread"
          x={sx(a) - 0.5}
          y={bottom - 5}
          width={Math.max(1, sx(b) - sx(a) + 1)}
          height={5}
        />
      ))}
      {trace.cuts.map((c, k) => {
        const x = sx(c.timeSec);
        const fits = (t: string) => t.length * 6.4 + 8;
        const room = (t: string) => x + fits(t) <= x1 || x - fits(t) >= m.left;
        const text = room(c.label) ? c.label : c.label.split(',')[0]!;
        const flip = x + fits(text) > x1;
        return (
          <g key={c.timeSec}>
            <line className="cut" x1={x} x2={x} y1={m.top} y2={bottom} />
            {trace.cuts.length <= 3 && (
              <text
                className="label-alarm"
                x={x + (flip ? -6 : 6)}
                y={m.top + 14 + k * 16}
                textAnchor={flip ? 'end' : 'start'}
              >
                {text}
              </text>
            )}
          </g>
        );
      })}
      {at !== null && (
        <Cursor
          x={sx(at)}
          x0={m.left}
          x1={x1}
          y0={m.top}
          y1={bottom}
          dotY={f === null ? null : sy(f)}
          lines={[
            fmtIn(at),
            f === null ? 'no reading' : fmtHz(f, 3),
            ...(snr !== null ? [`${fmtDb(snr)} above noise`] : []),
          ]}
        />
      )}
      <XAxis
        ticks={xTicks}
        sx={sx}
        y={bottom}
        format={(v) => fmtClock(v)}
        title="time into the recording, minutes:seconds"
        x0={m.left}
        x1={x1}
      />
    </svg>
  );

  if (!onCursor)
    return (
      <div ref={ref}>
        {summary && <p className="readout">{summary}</p>}
        {svg}
      </div>
    );

  const valueText =
    at === null
      ? 'No position chosen'
      : `${fmtClock(at)}, ${f === null ? 'no reliable reading' : fmtHz(f, 3)}`;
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
        summary={summary}
        pxToValue={(px) => ((px - m.left) / (x1 - m.left)) * duration}
      >
        {svg}
      </Scrubber>
    </div>
  );
}

interface Props {
  a: AnalyzeResult;
  cuts: CutMark[];
  cursor: number | null;
  onCursor: (t: number | null) => void;
  frameSnrDb: number;
}

export function HumFigure({ a, cuts, cursor, onCursor, frameSnrDb }: Props) {
  const ys = a.enf.freqHz.filter((v): v is number => v !== null);
  const st = a.enf.stats;
  const summary = (
    <>
      {ys.length.toLocaleString('en-GB')} readings, {fmtHz(Math.min(...ys), 3)} to{' '}
      {fmtHz(Math.max(...ys), 3)}
      {st
        ? `; median ${fmtDb(st.medianSnrDb)} above noise, counting from ${fmtDb(frameSnrDb)}`
        : ''}
      .
    </>
  );
  return (
    <HumPlot
      trace={traceOf(a, cuts, frameSnrDb)}
      cursor={cursor}
      onCursor={onCursor}
      summary={summary}
    />
  );
}

export function cutLabel(timeSec: number, phaseRad: number | null, stepHz: number | null): string {
  if (phaseRad !== null) return `break ${fmtIn(timeSec)}, phase jumps ${fmtDegrees(phaseRad)}`;
  if (stepHz !== null) return `break ${fmtIn(timeSec)}, steps ${fmtMilliHz(stepHz, 0, true)}`;
  return `gap in the hum ${fmtIn(timeSec)}`;
}

/** Whether the ±1σ band is at least a pixel wide on a plot of the trace's usual height. */
export function sigmaVisible(a: AnalyzeResult): boolean {
  const ys = a.enf.freqHz.filter((v): v is number => v !== null);
  if (!ys.length || !a.quality.frameErrorHz) return false;
  const span = Math.max(...ys) - Math.min(...ys) + 0.02;
  return (a.quality.frameErrorHz / span) * 200 >= 1;
}

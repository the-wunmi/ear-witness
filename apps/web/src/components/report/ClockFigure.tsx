import type { AnalyzeResult, ReferenceSeries } from '@ear-witness/contracts';
import { useElementWidth } from '../../hooks/useElementWidth';
import {
  clockTicks,
  linePath,
  linearScale,
  nearestIndex,
  niceTicks,
  smooth,
} from '../../lib/chart';
import {
  fmtClock,
  fmtHz,
  fmtLength,
  fmtMilliHz,
  fmtNum,
  fmtTime,
  fmtTimeBare,
} from '../../lib/format';
import type { Placement } from '../../lib/report';
import { Cursor, Ruling, Scrubber, XAxis, YAxis } from './charts';

export interface Stretch {
  label: string;
  /** For narrow charts. */
  short: string;
  p: Placement;
}

interface Props {
  a: AnalyzeResult;
  stretches: Stretch[];
  series: ReferenceSeries;
  /** Cursor in UTC epoch seconds. */
  cursor: number | null;
  onCursor: (t: number | null) => void;
}

interface Point {
  /** UTC epoch seconds. */
  u: number;
  /** Recording time, seconds. */
  t: number;
  f: number | null;
  ref: number | null;
}

/** The recording's pieces placed on the grid record's own clock, with the record drawn throughout. */
export function ClockFigure({ a, stretches, series, cursor, onCursor }: Props) {
  const [ref, width] = useElementWidth<HTMLDivElement>(900);
  const narrow = width < 560;
  const period = series.periodSec;
  const refStart = Date.parse(series.startUtc) / 1000;
  const frames = Math.max(1, Math.round(a.enf.frameSec / period));
  // The recording's readings each average one analysis frame, so the record is averaged the same way.
  const refValues = smooth(series.values, frames);
  const refXs = refValues.map((_, i) => refStart + (i + 0.5) * period);
  const refAt = (u: number): number | null => {
    const k = (u - refStart) / period - 0.5;
    const i = Math.floor(k);
    const v0 = refValues[i];
    const v1 = refValues[i + 1];
    if (v0 === null || v0 === undefined || v1 === null || v1 === undefined) return null;
    return v0 + (v1 - v0) * (k - i);
  };

  const half = a.enf.frameSec / 2;
  const pieces = stretches.map((s) => {
    const base = Date.parse(s.p.startUtc) / 1000 - s.p.startSec;
    const pts: Point[] = [];
    a.enf.timesSec.forEach((t, i) => {
      if (t - half < s.p.startSec - 1e-6 || t + half > s.p.endSec + 1e-6) return;
      const u = base + t;
      const f = a.enf.freqHz[i] ?? null;
      pts.push({ u, t, f, ref: refAt(u) });
    });
    return {
      ...s,
      base,
      startU: base + s.p.startSec,
      endU: base + s.p.endSec,
      pts,
    };
  });
  const all = pieces.flatMap((p) => p.pts);

  const u0 = refStart;
  const u1 = refStart + series.values.length * period;
  const m = { left: narrow ? 46 : 60, right: narrow ? 4 : 16, top: narrow ? 70 : 44 };
  const plotH = narrow ? 190 : 240;
  const residGap = narrow ? 92 : 66;
  const residH = narrow ? 60 : 72;
  const residTop = m.top + plotH + residGap;
  const bracketsTop = residTop + residH + 24;
  const height = bracketsTop + 36;
  const x1 = width - m.right;
  if (width <= 0) {
    return (
      <div ref={ref}>
        <div style={{ height }} />
      </div>
    );
  }
  const sx = linearScale(u0, u1, m.left, x1);

  const ys = [...all.map((p) => p.f), ...refValues].filter((v): v is number => v !== null);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const pad = Math.max(0.008, (hi - lo) * 0.1);
  const yTicks = niceTicks(lo - pad, hi + pad, narrow ? 4 : 5);
  const sy = linearScale(
    Math.min(lo - pad, yTicks[0] ?? lo),
    Math.max(hi + pad, yTicks[yTicks.length - 1] ?? hi),
    m.top + plotH,
    m.top,
  );

  const resid = all.map((p) => (p.f !== null && p.ref !== null ? p.f - p.ref : null));
  const absR = resid
    .filter((v): v is number => v !== null)
    .map(Math.abs)
    .sort((x, y) => x - y);
  const rMax = Math.max(0.004, absR[Math.floor(absR.length * 0.98)] ?? 0.004);
  const rLim = Math.ceil(rMax * 1000) / 1000;
  const rVals = resid.filter((v): v is number => v !== null);
  const rms = rVals.length ? Math.sqrt(rVals.reduce((n, v) => n + v * v, 0) / rVals.length) : null;
  const sr = linearScale(-rLim, rLim, residTop + residH, residTop);

  const gaps = pieces
    .slice(1)
    .map((p, i) => {
      const prev = pieces[i]!;
      return { from: prev.endU, to: p.startU, shift: p.startU - prev.endU };
    })
    .filter((g, i, all) => all.findIndex((h) => Math.abs(h.from - g.from) < 2) === i);
  /** Pieces that land on the same grid stretch share one bracket: "1, 3, 5, 7". */
  const brackets = pieces.reduce<Array<{ startU: number; endU: number; names: number[] }>>(
    (acc, p, k) => {
      const same = acc.find((b) => {
        const overlap = Math.min(b.endU, p.endU) - Math.max(b.startU, p.startU);
        return overlap > 0.5 * Math.min(b.endU - b.startU, p.endU - p.startU);
      });
      if (same) {
        same.names.push(k + 1);
        same.startU = Math.min(same.startU, p.startU);
        same.endU = Math.max(same.endU, p.endU);
      } else acc.push({ startU: p.startU, endU: p.endU, names: [k + 1] });
      return acc;
    },
    [],
  );

  const xTicks = clockTicks(u0, u1, x1 - m.left);

  const cursorPt = (() => {
    if (cursor === null) return null;
    let best: Point | null = null;
    for (const p of all) if (!best || Math.abs(p.u - cursor) < Math.abs(best.u - cursor)) best = p;
    if (best && Math.abs(best.u - cursor) <= 1.5) return best;
    const k = nearestIndex(refXs, cursor);
    return { u: refXs[k] ?? cursor, t: Number.NaN, f: null, ref: refValues[k] ?? null };
  })();

  const iso = (u: number) => new Date(u * 1000).toISOString();
  const cursorLines =
    cursorPt === null
      ? []
      : Number.isNaN(cursorPt.t)
        ? [fmtTime(iso(cursorPt.u)), 'unaccounted for', `grid record ${fmtHz(cursorPt.ref, 3)}`]
        : [
            fmtTime(iso(cursorPt.u)),
            `recording ${fmtHz(cursorPt.f, 3)} at ${fmtClock(cursorPt.t)}`,
            `grid record ${fmtHz(cursorPt.ref, 3)}`,
            ...(cursorPt.f !== null && cursorPt.ref !== null
              ? [`difference ${fmtMilliHz(cursorPt.f - cursorPt.ref, 1, true)}`]
              : []),
          ];
  const lastPiece = pieces.reduce<(typeof pieces)[number] | null>(
    (w, p) => (!w || p.endU > w.endU ? p : w),
    null,
  );
  const lastPt = lastPiece?.pts.filter((q) => q.f !== null).at(-1) ?? null;
  const lastRef = [...refValues].reverse().find((v) => v !== null) ?? null;
  const valueText =
    cursorPt === null
      ? 'No position chosen'
      : Number.isNaN(cursorPt.t)
        ? `${fmtTime(iso(cursorPt.u))}, unaccounted for`
        : `${fmtTime(iso(cursorPt.u))}, ${fmtClock(cursorPt.t)} into the recording, ${fmtHz(cursorPt.f, 3)}`;

  return (
    <div ref={ref}>
      <Scrubber
        label="Time on the grid record"
        min={Math.ceil(u0)}
        max={Math.floor(u1)}
        step={1}
        bigStep={60}
        value={cursor}
        onChange={onCursor}
        valueText={valueText}
        pxToValue={(px) => u0 + ((px - m.left) / (x1 - m.left)) * (u1 - u0)}
      >
        <svg className="chart" width={width} height={height} aria-hidden="true">
          {gaps.map((g) =>
            g.shift > 0 ? (
              <g key={g.from}>
                <rect
                  className="missing"
                  x={sx(g.from)}
                  y={m.top}
                  width={Math.max(1, sx(g.to) - sx(g.from))}
                  height={plotH}
                />
                <text
                  className="label-strong"
                  x={(sx(g.from) + sx(g.to)) / 2}
                  y={m.top - 22}
                  textAnchor="middle"
                >
                  {fmtLength(g.shift)} unaccounted for
                </text>
                <text x={(sx(g.from) + sx(g.to)) / 2} y={m.top - 7} textAnchor="middle">
                  {fmtTimeBare(iso(g.from))} to {fmtTimeBare(iso(g.to))}
                </text>
              </g>
            ) : null,
          )}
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
          {pieces.map((p) => (
            <path
              key={p.label}
              className="rec rec--under"
              d={linePath(
                p.pts.map((q) => q.u),
                p.pts.map((q) => q.f),
                sx,
                sy,
              )}
            />
          ))}
          <path className="ref" d={linePath(refXs, refValues, sx, sy)} />
          {narrow && (
            <g className="legend">
              <line className="ref" x1={m.left} x2={m.left + 18} y1={10} y2={10} />
              <text className="label-ref" x={m.left + 24} y={14}>
                {series.area} record
              </text>
              <line className="rec" x1={m.left} x2={m.left + 18} y1={28} y2={28} />
              <text className="label-rec" x={m.left + 24} y={32}>
                recording
              </text>
            </g>
          )}
          {!narrow && lastPt && lastPt.f !== null && (
            <text
              className="label-rec"
              x={Math.min(sx(lastPt.u) + 6, x1 - 2)}
              y={sy(lastPt.f) - 10}
              textAnchor={sx(lastPt.u) + 70 > x1 ? 'end' : 'start'}
            >
              recording
            </text>
          )}
          {lastRef !== null && !narrow && (
            <text className="label-ref" x={x1 - 2} y={sy(lastRef) + 18} textAnchor="end">
              {series.area} record
            </text>
          )}
          <XAxis
            ticks={xTicks}
            sx={sx}
            y={m.top + plotH}
            format={(v) => fmtTimeBare(iso(v), false)}
            title={`UTC, ${fmtDayLabel(series.startUtc)}`}
            x0={m.left}
            x1={x1}
          />

          <line className="gridline" x1={m.left} x2={x1} y1={sr(rLim)} y2={sr(rLim)} />
          <line className="gridline" x1={m.left} x2={x1} y1={sr(-rLim)} y2={sr(-rLim)} />
          <text x={m.left - 8} y={sr(rLim) + 4} textAnchor="end">
            +{fmtNum(rLim * 1000, 0)}
          </text>
          <text x={m.left - 8} y={sr(0) + 4} textAnchor="end">
            0
          </text>
          <text x={m.left - 8} y={sr(-rLim) + 4} textAnchor="end">
            {fmtNum(-rLim * 1000, 0)}
          </text>
          {rms !== null && (
            <rect
              className="band band--resid"
              x={m.left}
              y={sr(Math.min(rms, rLim))}
              width={Math.max(0, x1 - m.left)}
              height={Math.max(0, sr(-Math.min(rms, rLim)) - sr(Math.min(rms, rLim)))}
            />
          )}
          {narrow ? (
            <text className="axis-title" x={m.left} y={residTop - 24}>
              <tspan x={m.left}>recording minus grid record, mHz</tspan>
              {rms !== null && (
                <tspan x={m.left} dy={15}>
                  {`shading: typical spread, ${fmtMilliHz(rms)}`}
                </tspan>
              )}
            </text>
          ) : (
            <text className="axis-title" x={m.left} y={residTop - 8}>
              recording minus grid record, mHz (thousandths of a hertz)
              {rms !== null ? `; shading shows the typical spread, ${fmtMilliHz(rms)}` : ''}
            </text>
          )}
          {pieces.map((p) => (
            <path
              key={p.label}
              className="resid"
              d={linePath(
                p.pts.map((q) => q.u),
                p.pts.map((q) => (q.f !== null && q.ref !== null ? q.f - q.ref : null)),
                sx,
                sr,
              )}
            />
          ))}
          <line className="baseline" x1={m.left} x2={x1} y1={sr(0)} y2={sr(0)} />

          {brackets.map((b) => {
            const y = bracketsTop;
            const name =
              pieces.length === 1
                ? narrow
                  ? pieces[0]!.short
                  : pieces[0]!.label
                : `${b.names.length > 1 ? 'parts' : 'part'} ${b.names.join(', ')}`;
            const wide = sx(b.endU) - sx(b.startU);
            const label =
              name.length * 6.2 <= wide + 24 || pieces.length === 1 ? name : b.names.join(', ');
            return (
              <g key={b.startU}>
                <line className="baseline" x1={sx(b.startU)} x2={sx(b.endU)} y1={y} y2={y} />
                <line
                  className="baseline"
                  x1={sx(b.startU)}
                  x2={sx(b.startU)}
                  y1={y - 4}
                  y2={y + 4}
                />
                <line className="baseline" x1={sx(b.endU)} x2={sx(b.endU)} y1={y - 4} y2={y + 4} />
                <text
                  className="label-strong"
                  x={
                    pieces.length === 1
                      ? sx(b.startU) + 6
                      : Math.min(x1, Math.max(m.left, (sx(b.startU) + sx(b.endU)) / 2))
                  }
                  y={y + 17}
                  textAnchor={pieces.length === 1 ? 'start' : 'middle'}
                >
                  {label}
                </text>
              </g>
            );
          })}
          {cursorPt && (
            <Cursor
              x={sx(cursorPt.u)}
              x0={m.left}
              x1={x1}
              y0={m.top}
              y1={residTop + residH}
              lines={cursorLines}
            />
          )}
        </svg>
      </Scrubber>
    </div>
  );
}

function fmtDayLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Mean absolute difference between recording and record over the placed pieces, in Hz. */
export function meanDifference(
  a: AnalyzeResult,
  stretches: Stretch[],
  series: ReferenceSeries,
): number | null {
  const period = series.periodSec;
  const refStart = Date.parse(series.startUtc) / 1000;
  const vals = smooth(series.values, Math.max(1, Math.round(a.enf.frameSec / period)));
  const half = a.enf.frameSec / 2;
  let sum = 0;
  let n = 0;
  for (const s of stretches) {
    const base = Date.parse(s.p.startUtc) / 1000 - s.p.startSec;
    a.enf.timesSec.forEach((t, i) => {
      if (t - half < s.p.startSec - 1e-6 || t + half > s.p.endSec + 1e-6) return;
      const f = a.enf.freqHz[i];
      const k = (base + t - refStart) / period - 0.5;
      const j = Math.floor(k);
      const v0 = vals[j];
      const v1 = vals[j + 1];
      if (f === null || f === undefined || v0 == null || v1 == null) return;
      sum += Math.abs(f - (v0 + (v1 - v0) * (k - j)));
      n++;
    });
  }
  return n ? sum / n : null;
}

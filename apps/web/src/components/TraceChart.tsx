import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import {
  bandPath,
  linePath,
  linearScale,
  nearestIndex,
  niceTicks,
  tickDigits,
  yDomain,
} from '../lib/chart';
import { useElementWidth } from '../hooks/useElementWidth';

export interface ChartSeries {
  key: string;
  label: string;
  values: readonly (number | null)[];
  tone: 'signal' | 'reference';
  /** Half-width of an error band drawn around this series (same unit as values). */
  band?: number | null;
}

export interface ChartMarker {
  id: string;
  x: number;
  label: string;
}

interface Props {
  title: string;
  description: string;
  x: readonly number[];
  series: readonly ChartSeries[];
  markers?: readonly ChartMarker[];
  formatX: (x: number) => string;
  formatY: (y: number) => string;
  yUnit: string;
  /** Narrowest y-span shown, so a flat trace is not magnified into noise. */
  minYSpan: number;
  readout?: (index: number) => ReactNode;
  height?: number;
}

const M = { top: 18, right: 14, bottom: 30, left: 66 };

export function TraceChart({
  title,
  description,
  x,
  series,
  markers = [],
  formatX,
  formatY,
  yUnit,
  minYSpan,
  readout,
  height = 280,
}: Props) {
  const [wrapRef, width] = useElementWidth<HTMLDivElement>(760);
  const svgRef = useRef<SVGSVGElement>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const descId = useId();
  const readoutId = useId();

  const innerW = Math.max(120, width - M.left - M.right);
  const innerH = height - M.top - M.bottom;

  const geom = useMemo(() => {
    const x0 = x[0] ?? 0;
    const x1 = x[x.length - 1] ?? 1;
    const maxBand = Math.max(0, ...series.map((s) => s.band ?? 0));
    const [y0, y1] = yDomain(
      series.map((s) => s.values),
      maxBand,
      minYSpan,
    );
    const sx = linearScale(x0, x1, M.left, M.left + innerW);
    const sy = linearScale(y0, y1, M.top + innerH, M.top);
    const yTicks = niceTicks(y0, y1, 5);
    const xTicks = niceTicks(x0, x1, Math.max(2, Math.floor(innerW / 110)));
    return { x0, x1, y0, y1, sx, sy, yTicks, xTicks, yDigits: tickDigits(yTicks) };
  }, [x, series, minYSpan, innerW, innerH]);

  const paths = useMemo(
    () =>
      series.map((s) => ({
        ...s,
        line: linePath(x, s.values, geom.sx, geom.sy),
        bandD: s.band ? bandPath(x, s.values, s.band, geom.sx, geom.sy) : '',
      })),
    [series, x, geom],
  );

  const onPointerMove = useCallback(
    (e: PointerEvent<SVGSVGElement>) => {
      const svg = svgRef.current;
      if (!svg || x.length === 0) return;
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * width;
      const dataX = geom.x0 + ((px - M.left) / innerW) * (geom.x1 - geom.x0);
      setCursor(nearestIndex(x, dataX));
    },
    [x, width, geom, innerW],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<SVGSVGElement>) => {
      if (x.length === 0) return;
      const step = e.shiftKey ? 10 : 1;
      const cur = cursor ?? 0;
      let next: number | null = cursor;
      if (e.key === 'ArrowRight') next = Math.min(x.length - 1, cur + (cursor === null ? 0 : step));
      else if (e.key === 'ArrowLeft') next = Math.max(0, cur - (cursor === null ? 0 : step));
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = x.length - 1;
      else if (e.key === 'Escape') next = null;
      else return;
      e.preventDefault();
      setCursor(next);
    },
    [x.length, cursor],
  );

  const cursorX = cursor !== null && x[cursor] !== undefined ? x[cursor] : null;

  return (
    <figure className="chart">
      <figcaption className="chart__head">
        <span className="chart__title">{title}</span>
        <span className="chart__legend" aria-hidden="true">
          {series.map((s) => (
            <span key={s.key} className={`legend legend--${s.tone}`}>
              {s.label}
            </span>
          ))}
          {series.some((s) => s.band) && (
            <span className="legend legend--band">±1σ frame error</span>
          )}
          {markers.length > 0 && <span className="legend legend--marker">Probable edit</span>}
        </span>
      </figcaption>
      <p id={descId} className="sr-only">
        {description} Use the left and right arrow keys to step through values; hold Shift to move
        ten at a time.
      </p>
      <div className="chart__readout" id={readoutId} aria-live="polite">
        {cursorX !== null && cursor !== null ? (
          <>
            <span>t {formatX(cursorX)}</span>
            {series.map((s) => {
              const v = s.values[cursor];
              return (
                <span key={s.key} className={`readout--${s.tone}`}>
                  {s.label} {v === null || v === undefined ? 'no reading' : formatY(v)}
                </span>
              );
            })}
            {readout?.(cursor)}
          </>
        ) : (
          <span className="chart__hint">Hover or focus the plot to read values</span>
        )}
      </div>
      <div ref={wrapRef} className="chart__wrap">
        <svg
          ref={svgRef}
          role="img"
          aria-label={title}
          aria-describedby={`${descId} ${readoutId}`}
          tabIndex={0}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setCursor(null)}
          onKeyDown={onKeyDown}
          onBlur={() => setCursor(null)}
          className="chart__svg"
        >
          <g className="chart__grid">
            {geom.yTicks.map((t) => (
              <g key={`y${t}`}>
                <line x1={M.left} x2={M.left + innerW} y1={geom.sy(t)} y2={geom.sy(t)} />
                <text x={M.left - 8} y={geom.sy(t)} dy="0.32em" textAnchor="end">
                  {t.toFixed(geom.yDigits)}
                </text>
              </g>
            ))}
            {geom.xTicks.map((t) => (
              <g key={`x${t}`}>
                <line x1={geom.sx(t)} x2={geom.sx(t)} y1={M.top} y2={M.top + innerH} />
                <text x={geom.sx(t)} y={M.top + innerH + 18} textAnchor="middle">
                  {formatX(t)}
                </text>
              </g>
            ))}
            <text className="chart__unit" x={10} y={M.top - 6}>
              {yUnit}
            </text>
          </g>
          {paths.map((p) =>
            p.bandD ? <path key={`${p.key}-band`} d={p.bandD} className="chart__band" /> : null,
          )}
          {paths.map((p) => (
            <path key={p.key} d={p.line} className={`chart__line chart__line--${p.tone}`} />
          ))}
          {markers.map((m) => (
            <g key={m.id} className="chart__marker">
              <line x1={geom.sx(m.x)} x2={geom.sx(m.x)} y1={M.top} y2={M.top + innerH} />
              <path
                d={`M${geom.sx(m.x) - 5},${M.top - 2}L${geom.sx(m.x) + 5},${M.top - 2}L${geom.sx(m.x)},${M.top + 6}Z`}
              />
              <title>{m.label}</title>
            </g>
          ))}
          {cursorX !== null && cursor !== null && (
            <g className="chart__cursor">
              <line x1={geom.sx(cursorX)} x2={geom.sx(cursorX)} y1={M.top} y2={M.top + innerH} />
              {series.map((s) => {
                const v = s.values[cursor];
                return v === null || v === undefined ? null : (
                  <circle
                    key={s.key}
                    cx={geom.sx(cursorX)}
                    cy={geom.sy(v)}
                    r={3.5}
                    className={`dot--${s.tone}`}
                  />
                );
              })}
            </g>
          )}
        </svg>
      </div>
    </figure>
  );
}

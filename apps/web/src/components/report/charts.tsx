import { useId, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { Scale } from '../../lib/chart';

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export function XAxis({
  ticks,
  sx,
  y,
  format,
  title,
  top = false,
  x0 = 0,
  x1,
}: {
  ticks: number[];
  sx: Scale;
  y: number;
  format: (v: number) => string;
  title?: string;
  top?: boolean;
  x0?: number;
  x1: number;
}) {
  const dir = top ? -1 : 1;
  return (
    <g>
      {ticks.map((t) => {
        const x = sx(t);
        const label = format(t);
        const half = label.length * 3.4;
        const anchor = x + half > x1 ? 'end' : x - half < x0 ? 'start' : 'middle';
        return (
          <g key={t} transform={`translate(${x},${y})`}>
            <line className="tick" y2={5 * dir} />
            <text y={top ? -9 : 18} textAnchor={anchor}>
              {label}
            </text>
          </g>
        );
      })}
      {title && (
        <text className="axis-title" x={x1} y={top ? y - 26 : y + 38} textAnchor="end">
          {title}
        </text>
      )}
    </g>
  );
}

export function YAxis({
  ticks,
  sy,
  x0,
  x1,
  format,
  unit,
}: {
  ticks: number[];
  sy: Scale;
  x0: number;
  x1: number;
  format: (v: number) => string;
  /** Set on the top tick only: "50.10 Hz". */
  unit?: string;
}) {
  return (
    <g>
      {ticks.map((t, i) => (
        <g key={t}>
          <line className="gridline" x1={x0} x2={x1} y1={sy(t)} y2={sy(t)} />
          <text x={x0 - 8} y={sy(t) + 4} textAnchor="end">
            {format(t)}
          </text>
          {unit && i === ticks.length - 1 && (
            <text x={x0 - 8} y={sy(t) - 12} textAnchor="end" className="axis-title">
              {unit}
            </text>
          )}
        </g>
      ))}
    </g>
  );
}

/**
 * A figure the reader can step through: a slider over the x domain, driven by pointer, touch and
 * keys (arrows one step, Page Up/Down a big step, Home/End the ends). The value at the cursor is
 * drawn in the plot, beside the cursor, so nothing outside it moves when the reader points.
 */
export function Scrubber({
  label,
  min,
  max,
  step,
  bigStep,
  value,
  onChange,
  valueText,
  pxToValue,
  onCommit,
  children,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  bigStep: number;
  value: number | null;
  onChange: (v: number | null) => void;
  valueText: string;
  pxToValue: (px: number) => number;
  /** Called only when the reader picks a point: a key, a click or a drag, never a hover. */
  onCommit?: (v: number) => void;
  children: ReactNode;
}) {
  const help = useId();
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const onKey = (e: KeyboardEvent) => {
    const at = value ?? min;
    const moves: Record<string, number> = {
      ArrowRight: at + step,
      ArrowUp: at + step,
      ArrowLeft: at - step,
      ArrowDown: at - step,
      PageUp: at + bigStep,
      PageDown: at - bigStep,
      Home: min,
      End: max,
    };
    const next = moves[e.key];
    if (next === undefined) return;
    e.preventDefault();
    onChange(clamp(next));
    onCommit?.(clamp(next));
  };
  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const v = clamp(pxToValue(e.clientX - r.left));
    onChange(v);
    if (e.type === 'pointerdown' || e.buttons > 0) onCommit?.(v);
  };
  return (
    <div className="plot">
      <span id={help} className="sr-only">
        Arrow keys move one second, Page Up and Page Down one minute, Home and End to the ends.
      </span>
      <div
        className="plot__area"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-describedby={help}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value ?? min}
        aria-valuetext={valueText}
        onKeyDown={onKey}
        onFocus={() => {
          if (value === null) onChange(min);
        }}
        onPointerDown={fromPointer}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' || e.buttons > 0) fromPointer(e);
        }}
      >
        {children}
      </div>
    </div>
  );
}

/**
 * The cursor: a hairline through the plot with a handle at the top, which carries the focus ring,
 * and the value at that point set beside it, flipping sides near the right edge.
 */
export function Cursor({
  x,
  y0,
  y1,
  x0,
  x1,
  lines,
  dotY,
}: {
  x: number;
  y0: number;
  y1: number;
  x0: number;
  x1: number;
  lines: string[];
  dotY?: number | null;
}) {
  const w = Math.max(...lines.map((l) => l.length)) * 6.3 + 14;
  const h = lines.length * 15 + 8;
  const flip = x + 10 + w > x1;
  const bx = Math.max(x0, flip ? x - 10 - w : x + 10);
  const by = y0 + 8;
  return (
    <g className="cursor-g">
      <line className="cursor" x1={x} x2={x} y1={y0} y2={y1} />
      <rect className="handle" x={x - 4} y={y0 - 9} width={8} height={9} />
      {dotY !== null && dotY !== undefined && (
        <circle className="cursor-dot" cx={x} cy={dotY} r={3.5} />
      )}
      <rect className="cursor-label" x={bx} y={by} width={w} height={h} />
      {lines.map((l, i) => (
        <text
          key={l}
          x={bx + 7}
          y={by + 17 + i * 15}
          className={i === 0 ? 'label-strong' : undefined}
        >
          {l}
        </text>
      ))}
    </g>
  );
}

/** Values between consecutive ticks, `parts` divisions per interval. */
function between(ticks: number[], parts: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < ticks.length - 1; i++) {
    const a = ticks[i]!;
    const step = (ticks[i + 1]! - a) / parts;
    for (let k = 1; k < parts; k++) out.push(a + k * step);
  }
  return out;
}

/**
 * Chart-recorder paper under a plot: fine rules between the ticks, heavier rules on them, and a
 * time-marker edge along the top, so every figure reads off the same strip.
 */
export function Ruling({
  xTicks,
  yTicks,
  sx,
  sy,
  x0,
  x1,
  y0,
  y1,
}: {
  xTicks: number[];
  yTicks: number[];
  sx: Scale;
  sy: Scale;
  x0: number;
  x1: number;
  /** Top and bottom of the plot, in pixels. */
  y0: number;
  y1: number;
}) {
  const inX = (x: number) => x > x0 + 0.5 && x < x1 - 0.5;
  const inY = (y: number) => y > y0 + 0.5 && y < y1 - 0.5;
  const minorX = between(xTicks, 4).map(sx).filter(inX);
  const majorX = xTicks.map(sx).filter(inX);
  const minorY = between(yTicks, 2).map(sy).filter(inY);
  return (
    <g aria-hidden="true">
      {minorY.map((y) => (
        <line key={`y${y}`} className="rule-minor" x1={x0} x2={x1} y1={y} y2={y} />
      ))}
      {minorX.map((x) => (
        <line key={`x${x}`} className="rule-minor" x1={x} x2={x} y1={y0} y2={y1} />
      ))}
      {majorX.map((x) => (
        <line key={`X${x}`} className="gridline" x1={x} x2={x} y1={y0} y2={y1} />
      ))}
      <line className="rule-edge" x1={x0} x2={x1} y1={y0} y2={y0} />
      {[...minorX, ...majorX].map((x) => (
        <line key={`m${x}`} className="rule-edge" x1={x} x2={x} y1={y0} y2={y0 + 3} />
      ))}
    </g>
  );
}

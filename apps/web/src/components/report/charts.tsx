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
 * keys (arrows one step, Page Up/Down a big step, Home/End the ends). The readout line above it
 * always holds something, so nothing moves when the reader starts pointing.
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
  readout,
  idle,
  pxToValue,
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
  readout: ReactNode;
  /** Shown while no position is chosen. */
  idle: ReactNode;
  pxToValue: (px: number) => number;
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
  };
  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onChange(clamp(pxToValue(e.clientX - r.left)));
  };
  return (
    <div className="plot">
      <p className="readout" aria-hidden="true">
        {value === null ? <span className="readout__idle">{idle}</span> : readout}
      </p>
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

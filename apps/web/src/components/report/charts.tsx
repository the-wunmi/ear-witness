import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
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
  x1,
}: {
  ticks: number[];
  sx: Scale;
  y: number;
  format: (v: number) => string;
  title?: string;
  top?: boolean;
  x1: number;
}) {
  const dir = top ? -1 : 1;
  return (
    <g>
      {ticks.map((t) => (
        <g key={t} transform={`translate(${sx(t)},${y})`}>
          <line className="tick" y2={5 * dir} />
          <text y={top ? -9 : 18} textAnchor="middle">
            {format(t)}
          </text>
        </g>
      ))}
      {title && (
        <text className="axis-title" x={x1} y={top ? y - 26 : y + 36} textAnchor="end">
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
  title,
}: {
  ticks: number[];
  sy: Scale;
  x0: number;
  x1: number;
  format: (v: number) => string;
  title?: string;
}) {
  return (
    <g>
      {ticks.map((t) => (
        <g key={t}>
          <line className="gridline" x1={x0} x2={x1} y1={sy(t)} y2={sy(t)} />
          <text x={x0 - 8} y={sy(t) + 4} textAnchor="end">
            {format(t)}
          </text>
        </g>
      ))}
      {title && (
        <text
          className="axis-title"
          x={x0 - 8}
          y={sy(ticks[ticks.length - 1] ?? 0) - 14}
          textAnchor="end"
        >
          {title}
        </text>
      )}
    </g>
  );
}

/**
 * A figure the reader can step through: a slider over the x domain, driven by pointer, touch and
 * keys (arrows one step, Page Up/Down a big step, Home/End the ends). The readout sits above it.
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
  hint,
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
  hint: string;
  pxToValue: (px: number) => number;
  children: ReactNode;
}) {
  const [focused, setFocused] = useState(false);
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
        {value === null ? <span className="readout__hint">{hint}</span> : readout}
        {focused && (
          <span className="readout__hint readout__keys">
            {' '}
            (arrow keys 1 s, Page Up and Page Down 1 min, Home and End)
          </span>
        )}
      </p>
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value ?? min}
        aria-valuetext={valueText}
        onKeyDown={onKey}
        onFocus={() => {
          setFocused(true);
          if (value === null) onChange(min);
        }}
        onBlur={() => setFocused(false)}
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

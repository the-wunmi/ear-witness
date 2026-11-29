export type Scale = (v: number) => number;

export function linearScale(d0: number, d1: number, r0: number, r1: number): Scale {
  const span = d1 - d0 || 1;
  return (v) => r0 + ((v - d0) / span) * (r1 - r0);
}

/** "Nice" tick values covering [min, max], roughly `count` of them. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [min];
  const raw = (max - min) / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  const start = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 1e-9; v += step) ticks.push(Number(v.toFixed(12)));
  return ticks;
}

/** Decimal places needed to tell adjacent ticks apart. */
export function tickDigits(ticks: number[]): number {
  if (ticks.length < 2) return 3;
  const step = Math.abs((ticks[1] ?? 0) - (ticks[0] ?? 0));
  return Math.min(6, Math.max(0, -Math.floor(Math.log10(step || 1))));
}

/** SVG path through the points; null values break the line instead of interpolating across gaps. */
export function linePath(
  xs: readonly number[],
  ys: readonly (number | null)[],
  sx: Scale,
  sy: Scale,
): string {
  let d = '';
  let pen = false;
  const n = Math.min(xs.length, ys.length);
  for (let i = 0; i < n; i++) {
    const y = ys[i];
    const x = xs[i];
    if (y === null || y === undefined || x === undefined || !Number.isFinite(y)) {
      pen = false;
      continue;
    }
    d += `${pen ? 'L' : 'M'}${sx(x).toFixed(2)},${sy(y).toFixed(2)}`;
    pen = true;
  }
  return d;
}

/** Closed polygons of y ± halfWidth for each contiguous run of non-null values. */
export function bandPath(
  xs: readonly number[],
  ys: readonly (number | null)[],
  halfWidth: number,
  sx: Scale,
  sy: Scale,
): string {
  const runs: number[][] = [];
  let cur: number[] = [];
  const n = Math.min(xs.length, ys.length);
  for (let i = 0; i < n; i++) {
    const y = ys[i];
    if (y === null || y === undefined || !Number.isFinite(y)) {
      if (cur.length) runs.push(cur);
      cur = [];
    } else cur.push(i);
  }
  if (cur.length) runs.push(cur);
  return runs
    .map((run) => {
      const top = run.map(
        (i) => `${sx(xs[i] ?? 0).toFixed(2)},${sy((ys[i] ?? 0) + halfWidth).toFixed(2)}`,
      );
      const bottom = run
        .slice()
        .reverse()
        .map((i) => `${sx(xs[i] ?? 0).toFixed(2)},${sy((ys[i] ?? 0) - halfWidth).toFixed(2)}`);
      return `M${top.join('L')}L${bottom.join('L')}Z`;
    })
    .join('');
}

/** Index of the element of sorted `xs` closest to `x`. */
export function nearestIndex(xs: readonly number[], x: number): number {
  if (xs.length === 0) return -1;
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] ?? 0) < x) lo = mid;
    else hi = mid;
  }
  return Math.abs((xs[lo] ?? 0) - x) <= Math.abs((xs[hi] ?? 0) - x) ? lo : hi;
}

/** y-domain over all finite values, padded, never narrower than `minSpan`. */
export function yDomain(
  series: readonly (readonly (number | null)[])[],
  pad: number,
  minSpan: number,
): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series)
    for (const v of s)
      if (v !== null && Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
  if (!Number.isFinite(lo)) return [0, 1];
  lo -= pad;
  hi += pad;
  const span = hi - lo;
  if (span < minSpan) {
    const mid = (hi + lo) / 2;
    return [mid - minSpan / 2, mid + minSpan / 2];
  }
  return [lo - span * 0.08, hi + span * 0.08];
}

const CLOCK_STEPS = [10, 15, 30, 60, 120, 240, 300, 600, 900, 1200, 1800, 3600, 7200];

/**
 * Tick positions (s) at whole multiples of a clock step, so ticks land on round minutes. The step
 * is the smallest that keeps labels about `minGapPx` apart, then shrunk if fewer than 4 fit.
 */
export function clockTicks(min: number, max: number, widthPx: number, minGapPx = 84): number[] {
  if (!(max > min)) return [min];
  const span = max - min;
  const maxCount = Math.max(2, Math.floor(widthPx / minGapPx));
  const at = (step: number) => {
    const out: number[] = [];
    for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + 1e-9; v += step) out.push(v + 0);
    return out;
  };
  let i = CLOCK_STEPS.findIndex((s) => span / s <= maxCount);
  if (i < 0) i = CLOCK_STEPS.length - 1;
  while (i > 0 && at(CLOCK_STEPS[i]!).length < 4) i--;
  return at(CLOCK_STEPS[i]!);
}

/** Moving average over `width` samples that skips nulls; null where the window holds none. */
export function smooth(values: readonly (number | null)[], width: number): (number | null)[] {
  const half = Math.floor(width / 2);
  return values.map((_, i) => {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      const v = values[j];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        sum += v;
        n++;
      }
    }
    return n ? sum / n : null;
  });
}

import type { AnalyzeResult } from '@ear-witness/contracts';
import { useElementWidth } from '../../hooks/useElementWidth';
import { clockTicks, linePath, linearScale, niceTicks } from '../../lib/chart';
import { fmtClock, fmtNum, fmtTimeBare } from '../../lib/format';
import type { Placement } from '../../lib/report';
import { Ruling, XAxis, YAxis } from './charts';

/**
 * The whole recording laid on its single best alignment. Across a cut one alignment cannot be
 * right, so the part after the first cut is hatched and the chart is offered for comparison only.
 */
export function OverlayFigure({
  a,
  whole,
  cutSec,
  label,
}: {
  a: AnalyzeResult;
  whole: Placement;
  cutSec: number | null;
  label: string;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>(900);
  const ov = a.match.overlay;
  if (!ov) return null;
  if (width <= 0) return <div ref={ref} style={{ minHeight: 314 }} />;
  const narrow = width < 560;
  const m = { left: narrow ? 52 : 60, right: narrow ? 10 : 16, top: 46 };
  const plotH = narrow ? 180 : 220;
  const height = m.top + plotH + 48;
  const x1 = width - m.right;
  const dur = a.input.durationSec;
  const sx = linearScale(0, dur, m.left, x1);
  const ys = [...ov.enfHz, ...ov.refHz].filter((v): v is number => v !== null);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const pad = Math.max(0.008, (hi - lo) * 0.1);
  const yTicks = niceTicks(lo - pad, hi + pad, 4);
  const sy = linearScale(
    Math.min(lo - pad, yTicks[0] ?? lo),
    Math.max(hi + pad, yTicks[yTicks.length - 1] ?? hi),
    m.top + plotH,
    m.top,
  );
  const ticks = clockTicks(0, dur, x1 - m.left);
  const startMs = Date.parse(whole.startUtc);

  return (
    <div ref={ref}>
      <svg className="chart" width={width} height={height} role="img" aria-label={label}>
        <defs>
          <pattern
            id="nofit-hatch"
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line className="hatch" x1="0" y1="0" x2="0" y2="6" />
          </pattern>
        </defs>
        <Ruling
          xTicks={ticks}
          yTicks={yTicks}
          sx={sx}
          sy={sy}
          x0={m.left}
          x1={x1}
          y0={m.top}
          y1={m.top + plotH}
        />
        {cutSec !== null && (
          <rect
            fill="url(#nofit-hatch)"
            x={sx(cutSec)}
            y={m.top}
            width={Math.max(0, x1 - sx(cutSec))}
            height={plotH}
          />
        )}
        <YAxis ticks={yTicks} sy={sy} x0={m.left} x1={x1} format={(v) => fmtNum(v, 2)} unit="Hz" />
        <line className="baseline" x1={m.left} x2={x1} y1={m.top + plotH} y2={m.top + plotH} />
        <path className="ref" d={linePath(ov.offsetsSec, ov.refHz, sx, sy)} />
        <path className="rec" d={linePath(ov.offsetsSec, ov.enfHz, sx, sy)} />
        {cutSec !== null && (
          <>
            <line className="cut" x1={sx(cutSec)} x2={sx(cutSec)} y1={m.top} y2={m.top + plotH} />
            <text className="label-alarm" x={sx(cutSec) + 6} y={m.top + plotH - 10}>
              after the break this start time no longer fits
            </text>
          </>
        )}
        <XAxis
          ticks={ticks}
          sx={sx}
          y={m.top}
          top
          format={(v) => fmtTimeBare(new Date(startMs + v * 1000).toISOString(), false)}
          x0={m.left}
          x1={x1}
        />
        <text className="axis-title" x={x1} y={m.top - 28} textAnchor="end">
          UTC on this match
        </text>
        <XAxis
          ticks={ticks}
          sx={sx}
          y={m.top + plotH}
          format={(v) => fmtClock(v)}
          title="time into the recording, minutes:seconds"
          x0={m.left}
          x1={x1}
        />
      </svg>
    </div>
  );
}

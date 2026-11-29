import { useElementWidth } from '../../hooks/useElementWidth';
import { clockTicks, linePath, linearScale, niceTicks } from '../../lib/chart';
import example from '../../lib/example.json';
import { fmtClock, fmtDegrees, fmtNum } from '../../lib/format';
import { Ruling, XAxis, YAxis } from './charts';

/**
 * Fig. 1 as a report draws it, from the engine's output on the bundled synthetic test recording,
 * so a first-time reader sees what comes back before sending anything.
 */
export function ExampleFigure() {
  const [ref, width] = useElementWidth<HTMLDivElement>(520);
  const h = 210;
  const m = { left: 44, right: 4, top: 26, bottom: 40 };
  const cut = example.cuts[0]!;
  const label = `${fmtClock(cut.timeSec)} cut, phase jumps ${fmtDegrees(cut.phaseJumpRad ?? 0)}`;
  if (width <= 0) return <div ref={ref} style={{ height: h }} />;
  const x1 = width - m.right;
  const y1 = h - m.bottom;
  const sx = linearScale(0, example.durationSec, m.left, x1);
  const ys = example.freqHz.filter((v): v is number => v !== null);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  const pad = (hi - lo) * 0.12;
  const ticks = niceTicks(lo - pad, hi + pad, 3);
  const sy = linearScale(
    Math.min(lo - pad, ticks[0] ?? lo),
    Math.max(hi + pad, ticks[ticks.length - 1] ?? hi),
    y1,
    m.top,
  );
  const x = sx(cut.timeSec);
  return (
    <div ref={ref}>
      <svg
        className="chart"
        width={width}
        height={h}
        role="img"
        aria-label={`Hum frequency through a 12-minute test recording, with a break at ${label}.`}
      >
        <Ruling
          xTicks={clockTicks(0, example.durationSec, x1 - m.left)}
          yTicks={ticks}
          sx={sx}
          sy={sy}
          x0={m.left}
          x1={x1}
          y0={m.top}
          y1={y1}
        />
        <YAxis ticks={ticks} sy={sy} x0={m.left} x1={x1} format={(v) => fmtNum(v, 2)} unit="Hz" />
        <line className="baseline" x1={m.left} x2={x1} y1={y1} y2={y1} />
        <path className="rec" d={linePath(example.timesSec, example.freqHz, sx, sy)} />
        <line className="cut" x1={x} x2={x} y1={m.top} y2={y1} />
        <text
          className="label-alarm"
          x={x > x1 - 190 ? x - 6 : x + 6}
          y={m.top + 12}
          textAnchor={x > x1 - 190 ? 'end' : 'start'}
        >
          {label}
        </text>
        <XAxis
          ticks={clockTicks(0, example.durationSec, x1 - m.left)}
          sx={sx}
          y={y1}
          format={(v) => fmtClock(v)}
          x0={m.left}
          x1={x1}
        />
      </svg>
    </div>
  );
}

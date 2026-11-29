import example from '../../lib/example.json';
import { fmtClock, fmtDegrees } from '../../lib/format';
import { cutLabel, HumPlot } from './HumFigure';

/**
 * Fig. 1 drawn by the report's own component from the engine's output on the bundled synthetic
 * test recording, so a first-time reader sees what a report shows before sending anything.
 */
export function ExampleFigure() {
  const cut = example.cuts[0]!;
  return (
    <HumPlot
      trace={{
        timesSec: example.timesSec,
        freqHz: example.freqHz,
        durationSec: example.durationSec,
        sigmaHz: 0,
        cuts: [
          { timeSec: cut.timeSec, label: cutLabel(cut.timeSec, cut.phaseJumpRad ?? null, null) },
        ],
      }}
      label={`Hum frequency through a 12-minute test recording; the hum breaks at ${fmtClock(cut.timeSec)}, where it jumps ${fmtDegrees(cut.phaseJumpRad ?? 0)} out of step.`}
    />
  );
}

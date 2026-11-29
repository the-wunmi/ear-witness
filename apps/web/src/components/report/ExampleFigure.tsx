import example from '../../lib/example.json';
import { fmtDegrees, fmtIn } from '../../lib/format';
import { cutLabel, HumPlot } from './HumFigure';

/**
 * Fig. 1 drawn by the report's own component from the engine's output on the bundled synthetic
 * test recording, so a first-time reader sees what comes back before sending anything.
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
      label={`Hum frequency through a 12-minute test recording; the hum breaks ${fmtIn(cut.timeSec)}, where its phase jumps ${fmtDegrees(cut.phaseJumpRad ?? 0)}.`}
    />
  );
}

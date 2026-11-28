import type { Edits } from '@ear-witness/contracts';
import { Panel } from '../bits';
import { DISCONTINUITY_LABELS, EDITS_STATUS } from '../../lib/copy';
import { fmtClock, fmtMilliHz, fmtNum, fmtPct } from '../../lib/format';

function magnitude(d: Edits['discontinuities'][number]): string {
  if (d.kind === 'frequency_jump') return fmtMilliHz(d.magnitudeHz);
  if (d.kind === 'phase_jump')
    return d.phaseJumpRad === null ? '—' : `${fmtNum((d.phaseJumpRad * 180) / Math.PI, 0)}°`;
  return d.gapSec === null ? '—' : `${fmtNum(d.gapSec, 1)} s`;
}

export function EditsSection({ edits }: { edits: Edits }) {
  return (
    <Panel
      id="edits"
      label="Edits"
      title={EDITS_STATUS[edits.status]}
      className={edits.status === 'suspected_edits' ? 'panel--alert' : ''}
    >
      {edits.status === 'not_assessed' && (
        <p className="prose">
          Edit detection follows the hum trace from moment to moment, so it needs a readable trace.
          Without one, this recording can be neither flagged nor cleared.
        </p>
      )}
      {edits.status === 'no_edits_found' && (
        <p className="prose">
          The hum trace runs continuously with no jumps beyond its own noise. That is consistent
          with an unedited recording, but it is absence of evidence: a careful edit at a quiet
          moment, or one that re-recorded the hum, can leave no mark.
        </p>
      )}
      {edits.status === 'suspected_edits' && (
        <p className="prose">
          Mains frequency changes smoothly. An abrupt step in frequency or phase, or a hole in
          otherwise steady hum, is what a cut or splice tends to leave behind. Each marker is shown
          on the trace above. Check them against the picture and sound: some can come from gain
          changes or interference.
        </p>
      )}
      {edits.discontinuities.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Probable edit points</caption>
            <thead>
              <tr>
                <th scope="col">At</th>
                <th scope="col">Kind</th>
                <th scope="col">Size</th>
                <th scope="col">Robust z</th>
                <th scope="col">Confidence</th>
              </tr>
            </thead>
            <tbody>
              {edits.discontinuities.map((d, i) => (
                <tr key={i}>
                  <td className="mono">{fmtClock(d.timeSec, true)}</td>
                  <td>{DISCONTINUITY_LABELS[d.kind]}</td>
                  <td className="mono">{magnitude(d)}</td>
                  <td className="mono">{fmtNum(d.zScore, 1)}</td>
                  <td className="mono">{fmtPct(d.confidence)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {edits.segments.length > 1 && (
        <div className="segments" aria-label="Continuous segments between edit points">
          {edits.segments.map((s, i) => (
            <span key={i} className="segment">
              {fmtClock(s.startSec)}–{fmtClock(s.endSec)}
              {s.meanHz !== null && <em>{s.meanHz.toFixed(3)} Hz</em>}
            </span>
          ))}
        </div>
      )}
    </Panel>
  );
}

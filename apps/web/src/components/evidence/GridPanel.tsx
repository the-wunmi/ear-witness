import type { GridResult } from '@ear-witness/contracts';
import { Panel } from '../bits';
import { GRID_REGIONS } from '../../lib/copy';
import { fmtDb, fmtPct } from '../../lib/format';

function SnrBars({ grid }: { grid: GridResult }) {
  const all = grid.candidates.flatMap((c) => c.harmonics.map((h) => h.snrDb));
  const max = Math.max(12, ...all);
  return (
    <div className="snr">
      {grid.candidates.map((c) => {
        const chosen = grid.nominalHz === c.nominalHz;
        return (
          <div key={c.nominalHz} className={`snr__grid ${chosen ? 'snr__grid--chosen' : ''}`}>
            <p className="snr__label">
              {c.nominalHz} Hz family <span>{fmtDb(c.combinedSnrDb)} combined</span>
            </p>
            <ul
              className="snr__bars"
              aria-label={`Hum strength at ${c.nominalHz} Hz and its harmonics`}
            >
              {c.harmonics.map((h) => (
                <li key={h.harmonic}>
                  <span className="snr__freq">{Math.round(h.freqHz)} Hz</span>
                  <span className="snr__track" aria-hidden="true">
                    <span
                      className="snr__fill"
                      style={{ width: `${Math.max(0, Math.min(100, (h.snrDb / max) * 100))}%` }}
                    />
                  </span>
                  <span className="snr__val">{fmtDb(h.snrDb)}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

export function GridPanel({ grid }: { grid: GridResult }) {
  const hz = grid.nominalHz;
  return (
    <Panel id="grid" label="Grid" title="Which power grid">
      <div className="gridbadge">
        <div className={`gridbadge__value ${hz === null ? 'gridbadge__value--none' : ''}`}>
          {hz === null ? 'Undetermined' : `${hz} Hz`}
        </div>
        <div className="gridbadge__meta">
          {hz === null ? (
            <p>Neither grid's hum clears the decision threshold, so no grid is claimed.</p>
          ) : (
            <>
              <p className="gridbadge__conf">
                Confidence <strong>{fmtPct(grid.confidence)}</strong>
                {grid.requested !== 'auto' && <span className="tag">grid forced by request</span>}
              </p>
              <p>{GRID_REGIONS[hz]}</p>
              {grid.dominantHarmonic !== null && (
                <p className="muted">
                  Strongest at harmonic {grid.dominantHarmonic} ({hz * grid.dominantHarmonic} Hz).
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <SnrBars grid={grid} />
    </Panel>
  );
}

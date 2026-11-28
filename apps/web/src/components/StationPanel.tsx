import type { GridHz, ReferenceSource } from '@ear-witness/contracts';
import { useReferences } from '../api/queries';
import { fmtBytes, fmtRelative, fmtUtc, fmtUtcDate } from '../lib/format';

const STATUS_TEXT: Record<ReferenceSource['status'], string> = {
  never: 'not yet synced',
  syncing: 'syncing now',
  ok: 'in sync',
  error: 'last sync failed',
};

function SourceRow({ s }: { s: ReferenceSource }) {
  return (
    <li className={`source source--${s.status}`}>
      <div className="source__head">
        <span className="source__name">{s.title}</span>
        <span className="source__status">
          <span className="status__lamp" aria-hidden="true" />
          {STATUS_TEXT[s.status]}
        </span>
      </div>
      <p className="source__area">
        {s.area} · <code>{s.source}</code>
      </p>
      <p className="source__cov">
        {s.coverageStartUtc && s.coverageEndUtc ? (
          <>
            {fmtUtcDate(s.coverageStartUtc)} → {fmtUtcDate(s.coverageEndUtc)}
            <span className="muted">
              {' '}
              · {s.days} {s.days === 1 ? 'day' : 'days'} · {fmtBytes(s.bytes)}
            </span>
          </>
        ) : (
          <span className="muted">No data on disk yet</span>
        )}
      </p>
      {s.lastSyncAt && <p className="source__sync muted">Last sync {fmtRelative(s.lastSyncAt)}</p>}
      {s.status === 'error' && s.lastError && <p className="source__err">{s.lastError}</p>}
    </li>
  );
}

export function StationPanel() {
  const q = useReferences();
  const grids: GridHz[] = [50, 60];
  return (
    <section className="station panel" aria-labelledby="station-h">
      <header className="panel__head">
        <div>
          <p className="panel__label">Reference station</p>
          <h2 className="panel__title" id="station-h">
            Grid archives on this machine
          </h2>
        </div>
      </header>
      <p className="prose muted">
        Time matching compares a recording against public per-second grid frequency logs kept on
        this station's disk. Operators publish them days to weeks after the fact, so very recent
        recordings cannot be timed yet.
      </p>
      {q.isPending && <p className="muted">Reading station status…</p>}
      {q.isError && <p className="intake__error">Station status is unavailable right now.</p>}
      {q.data &&
        grids.map((hz) => {
          const sources = q.data.sources.filter((s) => s.nominalHz === hz);
          return (
            <div key={hz} className="station__grid">
              <p className="station__hz">{hz} Hz</p>
              {sources.length > 0 ? (
                <ul className="station__list">
                  {sources.map((s) => (
                    <SourceRow key={s.source} s={s} />
                  ))}
                </ul>
              ) : (
                <p className="muted station__none">
                  No {hz} Hz archive on this station. {hz} Hz recordings still get a grid result and
                  edit check, but cannot be placed in time.
                </p>
              )}
            </div>
          );
        })}
      {q.data?.nextSyncAt && (
        <p className="station__next muted">Next scheduled sync {fmtUtc(q.data.nextSyncAt)}</p>
      )}
    </section>
  );
}

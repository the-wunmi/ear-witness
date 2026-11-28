import { useEffect } from 'react';
import { Link } from 'react-router';
import { describeError } from '../api/client';
import { useCaseList } from '../api/queries';
import { Spinner, StatusPill } from '../components/bits';
import { fmtRelative, fmtUtc } from '../lib/format';

export function CasesPage() {
  const q = useCaseList();
  useEffect(() => {
    document.title = 'Cases · Ear Witness';
  }, []);
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="page page--cases">
      <header className="pagehead">
        <p className="panel__label">Case register</p>
        <h1 className="pagehead__title">Cases</h1>
        <p className="prose muted">Newest first. Anyone with a case link can view that case.</p>
      </header>

      {q.isPending && <Spinner label="Loading cases" />}
      {q.isError && (
        <p className="intake__error" role="alert">
          {describeError(q.error)}
        </p>
      )}
      {q.isSuccess && items.length === 0 && (
        <div className="empty">
          <p>No cases have been opened on this station yet.</p>
          <Link className="btn btn--primary" to="/">
            Open the first case
          </Link>
        </div>
      )}

      {items.length > 0 && (
        <ol className="register">
          {items.map((c) => (
            <li key={c.slug}>
              <Link to={`/cases/${c.slug}`} className="register__row">
                <span
                  className={`register__grid ${c.gridHz === null ? 'register__grid--none' : ''}`}
                >
                  {c.gridHz
                    ? `${c.gridHz}`
                    : c.enfDetected === false
                      ? 'no'
                      : c.status === 'failed'
                        ? '—'
                        : '··'}
                  <small>{c.gridHz ? 'Hz' : c.enfDetected === false ? 'ENF' : ''}</small>
                </span>
                <span className="register__main">
                  <span className="register__title">{c.title}</span>
                  <span className="register__headline">
                    {c.headline ??
                      (c.status === 'failed'
                        ? 'Analysis stopped before a result'
                        : 'Analysis in progress')}
                  </span>
                </span>
                <span className="register__meta">
                  <StatusPill status={c.status} />
                  <time dateTime={c.createdAt} title={fmtUtc(c.createdAt)}>
                    {fmtRelative(c.createdAt)}
                  </time>
                  <span className="muted">{c.sourceType === 'url' ? 'link' : 'upload'}</span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}

      {q.hasNextPage && (
        <button
          type="button"
          className="btn btn--ghost register__more"
          onClick={() => void q.fetchNextPage()}
          disabled={q.isFetchingNextPage}
        >
          {q.isFetchingNextPage ? 'Loading…' : 'Load older cases'}
        </button>
      )}
    </div>
  );
}

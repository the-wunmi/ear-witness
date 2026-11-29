import type { CaseDetail } from '@ear-witness/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { fmtDateTime, fmtUtc } from '../../lib/format';

export interface TocEntry {
  id: string;
  label: string;
  no?: number;
}

function finishedAt(d: CaseDetail): string | null {
  return d.status === 'completed' || d.status === 'failed' ? d.updatedAt : null;
}

/** "received and finished 29 Nov 2026, 01:48 UTC" when both fall in the same minute. */
export function dateline(d: CaseDetail): string {
  const got = fmtDateTime(d.createdAt);
  const done = finishedAt(d);
  if (!done || d.status !== 'completed') return `received ${got}`;
  const end = fmtDateTime(done);
  return end === got ? `received and finished ${got}` : `received ${got}, finished ${end}`;
}

/** The section nearest the top of the viewport, for the index. */
function useCurrent(ids: string[]): string | null {
  const [current, setCurrent] = useState<string | null>(ids[0] ?? null);
  const key = ids.join(',');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = key.split(',').find((id) => seen.get(id));
        if (first) setCurrent(first);
      },
      { rootMargin: '-10% 0px -60% 0px' },
    );
    for (const id of key.split(',')) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [key]);
  return current;
}

function Toc({ toc, current }: { toc: TocEntry[]; current: string | null }) {
  return (
    <ol className="toc">
      {toc.map((e) => (
        <li key={e.id}>
          <a href={`#${e.id}`} aria-current={e.id === current ? 'location' : undefined}>
            <span className="toc__no">{e.no ?? ''}</span>
            {e.label}
          </a>
        </li>
      ))}
    </ol>
  );
}

export function ReportFrame({
  d,
  toc,
  actions = true,
  children,
}: {
  d: CaseDetail;
  toc: TocEntry[];
  /** Copy, JSON and print, once there is a finished report to share. */
  actions?: boolean;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const done = finishedAt(d);
  const current = useCurrent(toc.map((e) => e.id));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const tools = actions && (
    <div className="actions no-print">
      <button type="button" className="linkbtn" onClick={() => void copy()}>
        {copied ? 'Link copied' : 'Copy link to this report'}
      </button>
      <span className="sr-only" role="status">
        {copied ? 'Link copied' : ''}
      </span>
      {d.analysis && (
        <a href={`/api/cases/${d.slug}/analysis.json`} download>
          Download analysis (JSON)
        </a>
      )}
      <button type="button" className="linkbtn" onClick={() => window.print()}>
        Print or save as PDF
      </button>
    </div>
  );
  return (
    <article className="report">
      <aside className="report__index" aria-label="In this report">
        <div className="report__index-inner">
          <nav aria-label="Sections">
            <Toc toc={toc} current={current} />
          </nav>
          {tools}
        </div>
      </aside>
      <div className="report__body">
        <p className="print-only print-head">
          Ear Witness report {d.slug}
          {done ? `, written ${fmtUtc(done)}` : ''}
        </p>
        <header className="report__head">
          <p className="report__meta">
            Report <span className="mono">{d.slug}</span>, {dateline(d)}
          </p>
          <h1 className="title">{d.title}</h1>
        </header>
        <details className="toc-inline no-print">
          <summary>Contents</summary>
          <nav aria-label="Sections">
            <Toc toc={toc} current={null} />
          </nav>
          {tools}
        </details>
        {children}
        {d.status === 'completed' && (
          <p className="endmark">
            <span>
              End of report <span className="mono">{d.slug}</span>
            </span>
            <span>
              {d.analysis ? `Engine ${d.analysis.engineVersion}, ` : ''}written{' '}
              {fmtUtc(d.updatedAt)}
            </span>
          </p>
        )}
      </div>
    </article>
  );
}

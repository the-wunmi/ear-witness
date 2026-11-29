import type { CaseDetail } from '@ear-witness/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { fmtDate, fmtTime, fmtUtc, sameUtcDay } from '../../lib/format';

export interface TocEntry {
  id: string;
  label: string;
  no?: number;
}

/** The four questions every report answers, in the order of its findings and sections. */
export const QUESTIONS: ReadonlyArray<TocEntry & { no: number }> = [
  { id: 'grid', no: 1, label: 'Which grid?' },
  { id: 'cut', no: 2, label: 'Was it cut?' },
  { id: 'missing', no: 3, label: 'What is missing?' },
  { id: 'when', no: 4, label: 'When was it recorded?' },
];

export function reportToc(complete: boolean): TocEntry[] {
  return [
    { id: 'findings', label: 'Findings' },
    ...QUESTIONS,
    ...(complete
      ? [
          { id: 'limits', label: 'Limits' },
          { id: 'method', label: 'Method and provenance' },
        ]
      : []),
  ];
}

function finishedAt(d: CaseDetail): string | null {
  return d.status === 'completed' || d.status === 'failed' ? d.updatedAt : null;
}

/** "received 29 Nov 2026, 01:48:10 UTC; finished 01:49:02 UTC". */
export function dateline(d: CaseDetail): string {
  const got = `received ${fmtUtc(d.createdAt)}`;
  const done = finishedAt(d);
  if (!done) return got;
  const word = d.status === 'completed' ? 'finished' : 'stopped';
  return sameUtcDay(d.createdAt, done)
    ? `${got}; ${word} ${fmtTime(done)}`
    : `${got}; ${word} ${fmtDate(done)}, ${fmtTime(done)}`;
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

type Copy = 'idle' | 'copied' | 'failed';

export function ReportFrame({
  d,
  toc,
  actions = true,
  lede,
  children,
}: {
  d: CaseDetail;
  toc: TocEntry[];
  /** Copy, JSON and print, once there is a finished report to share. */
  actions?: boolean;
  /** The verdict in one or two plain sentences, under the title. */
  lede?: ReactNode;
  children: ReactNode;
}) {
  const [copy, setCopy] = useState<Copy>('idle');
  const done = finishedAt(d);
  const current = useCurrent(toc.map((e) => e.id));
  const href = typeof window === 'undefined' ? '' : window.location.href;
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(href);
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  };
  const tools = actions && (
    <div className="actions no-print">
      <button type="button" className="linkbtn" onClick={() => void onCopy()}>
        {copy === 'copied' ? 'Link copied' : 'Copy link to this report'}
      </button>
      <span className="sr-only" role="status">
        {copy === 'copied' ? 'Link copied' : copy === 'failed' ? 'Copy this link by hand' : ''}
      </span>
      {copy === 'failed' && (
        <label className="copybox">
          <span>The browser would not copy. Copy this link:</span>
          <input
            className="input mono"
            readOnly
            value={href}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      )}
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
            Report <span className="mono">{d.slug}</span>
            <span className="report__meta-sep" aria-hidden="true">
              {' '}
              ·{' '}
            </span>
            <span className="sr-only">, </span>
            title as given by the submitter
          </p>
          <h1 className="title">{d.title}</h1>
          {lede}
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

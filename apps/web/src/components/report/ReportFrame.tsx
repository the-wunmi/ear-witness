import type { CaseDetail } from '@ear-witness/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { useConfig } from '../../api/queries';
import { fmtDate, fmtTime, fmtUtc, sameUtcDay } from '../../lib/format';

export interface TocEntry {
  id: string;
  label: string;
  no?: number;
}

/** The four questions every report answers, in the order of its findings and sections. */
export const QUESTIONS: ReadonlyArray<TocEntry & { no: number }> = [
  { id: 'grid', no: 1, label: 'Which grid?' },
  { id: 'cut', no: 2, label: 'Does the hum break?' },
  { id: 'missing', no: 3, label: 'What is missing?' },
  { id: 'when', no: 4, label: 'When was it recorded?' },
];

/** The index of a report; the numbered sections appear once there is a hum trace to fill them. */
export function reportToc(complete: boolean, analysed = true): TocEntry[] {
  return [
    { id: 'findings', label: 'Findings' },
    ...(analysed ? [{ id: 'evidence', label: 'Evidence' }, ...QUESTIONS] : []),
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
  headline,
  deck,
  ledger,
  children,
}: {
  d: CaseDetail;
  toc: TocEntry[];
  /** Copy, JSON and print, once there is a finished report to share. */
  actions?: boolean;
  /** The report's own verdict: the largest type on the page. */
  headline: ReactNode;
  /** The rest of the verdict, in a sentence or two. */
  deck?: ReactNode;
  /** The claim and each part's verdict. */
  ledger?: ReactNode;
  children: ReactNode;
}) {
  const [copy, setCopy] = useState<Copy>('idle');
  const config = useConfig();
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
  const tools = (where: string) =>
    actions && (
      <div className={`actions no-print actions--${where}`}>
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
  const engine = d.analysis ? `, hum engine ${d.analysis.engineVersion}` : '';
  const app = config.data ? ` ${config.data.version}` : '';
  return (
    <article className={toc.length ? 'report' : 'report report--plain'}>
      {toc.length > 0 && (
        <aside className="report__index" aria-label="In this report">
          <div className="report__index-inner">
            <nav aria-label="Sections">
              <Toc toc={toc} current={current} />
            </nav>
            {tools('side')}
          </div>
        </aside>
      )}
      <div className="report__body">
        <p className="print-only print-head">
          Ear Witness report <span className="mono">{d.slug}</span>
          {done ? `, generated ${fmtUtc(done)}` : ''}. Automated analysis, not reviewed by an
          examiner.
        </p>
        <header className="report__head">
          <p className="report__submitted">
            Submitted as <q>{d.title}</q>
          </p>
          <h1 className="headline">{headline}</h1>
          {deck && <p className="deck">{deck}</p>}
          {ledger}
        </header>
        {toc.length > 0 && (
          <details className="toc-inline no-print">
            <summary>Contents</summary>
            <nav aria-label="Sections">
              <Toc toc={toc} current={null} />
            </nav>
          </details>
        )}
        {children}
        {d.status === 'completed' && (
          <footer className="endmark">
            <span>
              End of report <span className="mono">{d.slug}</span>
            </span>
            <span>
              Generated {fmtUtc(d.updatedAt)} by Ear Witness{app}
              {engine}.
            </span>
            <span>Automated analysis, not reviewed by an examiner.</span>
          </footer>
        )}
        {tools('end')}
      </div>
    </article>
  );
}

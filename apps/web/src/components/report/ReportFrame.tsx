import type { CaseDetail } from '@ear-witness/contracts';
import { useState, type ReactNode } from 'react';
import { fmtBytes, fmtDateTime, fmtDuration, fmtUtc, keepUnits, shortSlug } from '../../lib/format';

export interface TocEntry {
  id: string;
  label: string;
  no?: number;
}

/** Where the recording came from, in one sentence. */
export function sourceLine(d: CaseDetail): string {
  const m = d.media;
  if (d.sourceType === 'url') {
    const host = (() => {
      try {
        return new URL(d.sourceUrl ?? '').hostname;
      } catch {
        return null;
      }
    })();
    return m
      ? `Fetched from ${host ?? 'a link'}, ${fmtDuration(m.durationSec)} long, ${fmtBytes(m.sizeBytes)}.`
      : `Link to ${host ?? 'a recording'}.`;
  }
  const name = m?.originalFilename ?? null;
  return m && m.durationSec > 0
    ? `Uploaded file${name ? ` ${name}` : ''}, ${fmtDuration(m.durationSec)} long, ${fmtBytes(m.sizeBytes)}.`
    : `Uploaded file${name ? ` ${name}` : ''}.`;
}

function finishedAt(d: CaseDetail): string | null {
  return d.status === 'completed' || d.status === 'failed' ? d.updatedAt : null;
}

export function ReportFrame({
  d,
  toc,
  children,
}: {
  d: CaseDetail;
  toc: TocEntry[] | null;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const done = finishedAt(d);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <article className="report">
      <aside className="report__index" aria-label="In this report">
        {toc && (
          <div className="report__index-inner">
            <nav aria-label="Sections">
              <ol className="toc">
                {toc.map((e) => (
                  <li key={e.id}>
                    <a href={`#${e.id}`}>
                      <span className="toc__no">{e.no ?? ''}</span>
                      {e.label}
                    </a>
                  </li>
                ))}
              </ol>
            </nav>
            <div className="actions no-print">
              <button type="button" className="linkbtn" onClick={() => void copy()}>
                {copied ? 'Link copied' : 'Copy link to this report'}
              </button>
              <span className="sr-only" role="status">
                {copied ? 'Link copied' : ''}
              </span>
              <a href={`/api/cases/${d.slug}/analysis.json`} download>
                Download analysis (JSON)
              </a>
              <button type="button" className="linkbtn" onClick={() => window.print()}>
                Print or save as PDF
              </button>
            </div>
          </div>
        )}
      </aside>
      <div className="report__body">
        <p className="print-only print-head">
          Ear Witness report {d.slug}
          {done ? `, analysed ${fmtUtc(done)}` : ''}
        </p>
        <header className="report__head">
          <p className="report__meta">
            Report <span className="mono">{shortSlug(d.slug)}</span>, received{' '}
            {fmtDateTime(d.createdAt)}
            {done && d.status === 'completed' ? `, finished ${fmtDateTime(done)}` : ''}
          </p>
          <h1 className="title">{d.title}</h1>
          <p className="report__source">{keepUnits(sourceLine(d))}</p>
        </header>
        {toc && (
          <nav className="toc-inline" aria-label="In this report">
            <span className="small">In this report:</span>{' '}
            {toc.map((e) => (
              <a key={e.id} href={`#${e.id}`}>
                {e.label}
              </a>
            ))}
          </nav>
        )}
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

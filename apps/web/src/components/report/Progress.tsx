import { type CaseDetail, claimEntered, type ClaimPart } from '@ear-witness/contracts';
import { useEffect, useState } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth';
import { VISIBLE_STEPS } from '../../lib/copy';
import { fmtClock } from '../../lib/format';
import { FileLine } from './Exhibit';
import { ClaimLedger } from './parts';
import { Findings, pendingRow } from './Findings';
import { Ruling } from './charts';
import { QUESTIONS, ReportFrame, reportToc } from './ReportFrame';

function useElapsed(fromIso: string, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  return Math.max(0, (now - Date.parse(fromIso)) / 1000);
}

type StepState = 'done' | 'now' | 'todo' | 'failed';

function stepStates(d: CaseDetail): Array<{ label: string; state: StepState }> {
  return VISIBLE_STEPS.map(({ step, doing, done }) => {
    const s = d.steps.find((x) => x.step === step);
    const st = s?.status ?? 'pending';
    if (st === 'succeeded' || st === 'skipped') return { label: done, state: 'done' };
    if (st === 'running') return { label: doing, state: 'now' };
    if (st === 'failed') return { label: `${doing} failed`, state: 'failed' };
    return { label: doing, state: 'todo' };
  });
}

const keyOf = (m: string) => m.slice(0, m.indexOf(':'));

/** Messages announced once each, politely, as the report fills in. Focus never moves. */
function useAnnouncements(d: CaseDetail): string {
  const a = d.analysis;
  const next: string[] = [];
  if (d.status !== 'queued') next.push('start:Analysis started.');
  if (a && a.grid.nominalHz !== null) next.push(`grid:Grid found: ${a.grid.nominalHz} Hz.`);
  if (
    a &&
    a.enf.detected === false &&
    d.steps.some((s) => s.step === 'analyze' && s.status === 'succeeded')
  )
    next.push('nohum:No mains hum found.');
  if (a && a.enf.detected) {
    const n = a.edits.discontinuities.length;
    next.push(
      `cut:Break check finished: ${n === 0 ? 'no break found' : n === 1 ? `one break, at ${fmtClock(a.edits.discontinuities[0]!.timeSec)}` : `${n} breaks`}.`,
    );
  }
  if (d.steps.some((s) => s.step === 'match' && s.status === 'succeeded'))
    next.push('match:Time check finished.');
  if (d.status === 'completed') next.push('done:Report finished.');
  if (d.status === 'failed') next.push('failed:The case stopped before a report could be written.');
  const signature = next.join('|');
  // What was already true when the page opened is on screen; only later news is announced.
  const [state, setState] = useState(() => ({ signature, seen: next.map(keyOf), message: '' }));
  if (state.signature !== signature) {
    const fresh = next.filter((m) => !state.seen.includes(keyOf(m)));
    setState({
      signature,
      seen: [...state.seen, ...fresh.map(keyOf)],
      message: fresh.length
        ? fresh.map((m) => m.slice(m.indexOf(':') + 1)).join(' ')
        : state.message,
    });
  }
  return state.message;
}

export function Announcer({ d }: { d: CaseDetail }) {
  const message = useAnnouncements(d);
  return (
    <p className="sr-only" aria-live="polite" role="status">
      {message}
    </p>
  );
}

export function StepStrip({ d }: { d: CaseDetail }) {
  const running = d.status === 'queued' || d.status === 'running';
  const elapsed = useElapsed(d.createdAt, running);
  const steps = stepStates(d);
  const nowAt = steps.findIndex((s) => s.state === 'now' || s.state === 'failed');
  const now = steps[nowAt];
  const clock = running && (
    <span className="steps__clock">
      {d.status === 'queued' ? 'waited' : 'elapsed'} {fmtClock(elapsed)}
    </span>
  );
  if (d.status === 'queued')
    return (
      <p className="steps steps--line">
        <span className="steps__now">In the queue.</span> Analysis starts when an analyser is free.{' '}
        {clock}
      </p>
    );
  return (
    <>
      <ol className="steps steps--full" aria-label="Progress">
        {steps.map((s) => (
          <li key={s.label} data-state={s.state}>
            {s.label}
            {s.state === 'done' && <span aria-hidden="true"> ✓</span>}
            {s.state === 'now' && <span aria-hidden="true">…</span>}
            <span className="sr-only">
              {s.state === 'done'
                ? ', done'
                : s.state === 'now'
                  ? ', in progress'
                  : s.state === 'failed'
                    ? ''
                    : ', to do'}
            </span>
          </li>
        ))}
        {running && <li className="steps__end">{clock}</li>}
      </ol>
      <p className="steps steps--line" aria-hidden="true">
        {now ? (
          <>
            {nowAt + 1} of {steps.length} · <span className="steps__now">{now.label}…</span>
          </>
        ) : (
          'Finishing'
        )}{' '}
        · {clock}
      </p>
    </>
  );
}

/** Fig. 1's frame, ruled and empty, at the height the trace will take. */
function EmptyPlot() {
  const [ref, width] = useElementWidth<HTMLDivElement>(900);
  const narrow = width < 560;
  const m = { left: narrow ? 46 : 60, right: narrow ? 4 : 16, top: 30 };
  const plotH = narrow ? 210 : 270;
  const height = m.top + plotH + 50;
  const x1 = width - m.right;
  const ticks = [0, 1, 2, 3, 4, 5, 6];
  return (
    <div ref={ref}>
      <p className="readout" aria-hidden="true" />
      {width > 0 ? (
        <svg className="chart" width={width} height={height} aria-hidden="true">
          <Ruling
            xTicks={ticks}
            yTicks={[0, 1, 2, 3, 4]}
            sx={(v) => m.left + (v / 6) * (x1 - m.left)}
            sy={(v) => m.top + plotH - (v / 4) * plotH}
            x0={m.left}
            x1={x1}
            y0={m.top}
            y1={m.top + plotH}
          />
          <line className="baseline" x1={m.left} x2={x1} y1={m.top + plotH} y2={m.top + plotH} />
          <text
            className="chart__empty"
            x={(m.left + x1) / 2}
            y={m.top + plotH / 2}
            textAnchor="middle"
            dominantBaseline="middle"
          >
            Drawn here once the hum is traced
          </text>
        </svg>
      ) : (
        <div style={{ height }} />
      )}
    </div>
  );
}

/** A case still running, before there is a hum trace to show. Heights are reserved so nothing jumps. */
export function Progress({ d, inline = false }: { d: CaseDetail; inline?: boolean }) {
  const body = (
    <div className="progress-strip">
      <StepStrip d={d} />
      <p className="small">
        This page updates on its own. You can close it and come back later with the same link.
      </p>
    </div>
  );
  if (inline) return body;
  const entered = claimEntered(d.claim);
  const claimOf = (id: string) => {
    if (!entered) return undefined;
    const part: ClaimPart['part'] | null =
      id === 'grid' ? 'place' : id === 'cut' ? 'unedited' : id === 'when' ? 'time' : null;
    if (!part) return undefined;
    const asked =
      part === 'place'
        ? !!d.claim?.place
        : part === 'unedited'
          ? !!d.claim?.unedited
          : !!d.claim?.time;
    return asked ? { pending: part } : { notClaimed: part };
  };
  return (
    <ReportFrame
      d={d}
      toc={reportToc(false)}
      actions={false}
      headline={d.status === 'queued' ? 'Waiting in the queue.' : 'Being analysed.'}
      ledger={<ClaimLedger d={d} />}
    >
      {body}
      <FileLine d={d} />
      <figure className="figure figure--lead">
        <EmptyPlot />
        <figcaption className="caption">
          <b>Fig. 1.</b> The hum&rsquo;s frequency through the recording.
        </figcaption>
      </figure>
      <section id="findings" className="division division--first" aria-labelledby="findings-h">
        <h2 id="findings-h" className="division__h">
          Findings
        </h2>
        <Findings
          caption="Findings, still being worked out"
          numbers={new Map()}
          withClaim={entered}
          rows={QUESTIONS.map((q) => pendingRow(q.id, q.label, claimOf(q.id)))}
        />
      </section>
    </ReportFrame>
  );
}

import type { CaseDetail } from '@ear-witness/contracts';
import { useEffect, useState } from 'react';
import { VISIBLE_STEPS } from '../../lib/copy';
import { fmtClock } from '../../lib/format';
import { ClaimCheck } from './parts';
import { ReportFrame } from './ReportFrame';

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
      `cut:Cut check finished: ${n === 0 ? 'no break found' : n === 1 ? `one cut at ${fmtClock(a.edits.discontinuities[0]!.timeSec)}` : `${n} cuts`}.`,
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
  return (
    <ol className="steps" aria-label="Progress">
      {d.status === 'queued' ? (
        <li data-state="now">Waiting for an analyser</li>
      ) : (
        steps.map((s) => (
          <li key={s.label} data-state={s.state}>
            {s.label}
            {s.state === 'done' && <span aria-hidden="true"> ✓</span>}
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
        ))
      )}
      {running && (
        <li className="steps__clock" aria-hidden="true">
          {fmtClock(elapsed)}
        </li>
      )}
    </ol>
  );
}

const PENDING_ROWS = ['Which grid?', 'Was it cut?', 'When was it recorded?'];

/** A case still running, before there is a hum trace to show. Heights are reserved so nothing jumps. */
export function Progress({ d, inline = false }: { d: CaseDetail; inline?: boolean }) {
  const body = (
    <>
      <StepStrip d={d} />
      <p className="small" style={{ marginTop: 8 }}>
        This page fills in by itself. You can leave and come back: the link is the report.
      </p>
    </>
  );
  if (inline) return body;
  return (
    <ReportFrame d={d} toc={null}>
      {body}
      <ClaimCheck d={d} parts={null} />
      <table className="table findings stack" style={{ marginTop: 30 }}>
        <caption className="sr-only">Findings, still being worked out</caption>
        <thead>
          <tr>
            <th scope="col">Question</th>
            <th scope="col">Finding</th>
            <th scope="col">Basis</th>
            <th scope="col">Strength</th>
          </tr>
        </thead>
        <tbody>
          {PENDING_ROWS.map((q) => (
            <tr key={q} className="is-pending">
              <td className="findings__q">{q}</td>
              <td>
                <span className="findings__value dots">···</span>
              </td>
              <td className="findings__basis" data-label="Basis">
                not yet measured
              </td>
              <td data-label="Strength" />
            </tr>
          ))}
        </tbody>
      </table>
      <div className="reserve" aria-hidden="true">
        Fig. 1 appears here once the hum is traced.
      </div>
    </ReportFrame>
  );
}

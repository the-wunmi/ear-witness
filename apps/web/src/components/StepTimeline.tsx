import type { CaseStep } from '@ear-witness/contracts';
import { PIPELINE_STEPS } from '@ear-witness/contracts';
import { STEP_LABELS } from '../lib/copy';
import { fmtMs } from '../lib/format';
import type { LiveMode } from '../hooks/useCaseStream';

const STATUS_WORD: Record<CaseStep['status'], string> = {
  pending: 'waiting',
  running: 'running',
  succeeded: 'done',
  failed: 'failed',
  skipped: 'skipped',
};

const LIVE_TEXT: Record<LiveMode, string> = {
  connecting: 'Connecting to live updates',
  stream: 'Live',
  polling: 'Live (polling every 2 s)',
  idle: 'Finished',
};

export function StepTimeline({ steps, mode }: { steps: CaseStep[]; mode: LiveMode }) {
  const byName = new Map(steps.map((s) => [s.step, s]));
  const running = steps.find((s) => s.status === 'running');
  return (
    <section className="timeline panel" aria-labelledby="timeline-h">
      <header className="panel__head">
        <div>
          <p className="panel__label">Chain of processing</p>
          <h2 className="panel__title" id="timeline-h">
            Timeline
          </h2>
        </div>
        <span className={`live live--${mode}`}>
          <span className="live__dot" aria-hidden="true" />
          {LIVE_TEXT[mode]}
        </span>
      </header>
      <p className="sr-only" aria-live="polite">
        {running ? `${STEP_LABELS[running.step].title} step running` : ''}
      </p>
      <ol className="timeline__list">
        {PIPELINE_STEPS.map((name, i) => {
          const s = byName.get(name);
          const status = s?.status ?? 'pending';
          return (
            <li key={name} className={`tstep tstep--${status}`}>
              <span className="tstep__idx" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <div className="tstep__body">
                <p className="tstep__title">
                  {STEP_LABELS[name].title}
                  <span className="tstep__state">{STATUS_WORD[status]}</span>
                  {s?.durationMs !== null && s?.durationMs !== undefined && (
                    <span className="tstep__time">{fmtMs(s.durationMs)}</span>
                  )}
                </p>
                <p className="tstep__detail">{s?.error ?? s?.detail ?? STEP_LABELS[name].blurb}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

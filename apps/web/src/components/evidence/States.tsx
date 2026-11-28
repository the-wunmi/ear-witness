import type { CaseError, CaseStep, NoEnfReason } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { FAILURE_CODES, NO_ENF_REASONS, STEP_LABELS } from '../../lib/copy';

export function NoEnfPanel({ reason }: { reason: NoEnfReason | null }) {
  const copy = NO_ENF_REASONS[reason ?? 'no_hum'];
  return (
    <section className="noenf" aria-labelledby="noenf-h">
      <svg className="noenf__flat" viewBox="0 0 400 40" aria-hidden="true">
        <path d="M0 20 L400 20" />
      </svg>
      <p className="panel__label">Result · No ENF detected</p>
      <h2 id="noenf-h" className="noenf__title">
        {copy.title}
      </h2>
      <p className="prose">{copy.body}</p>
      <p className="prose muted">
        Ear Witness reports this instead of guessing. Without a hum trace there is nothing to check
        for edits or to place in time, so those sections are marked as not assessed.
      </p>
    </section>
  );
}

export function FailurePanel({ error, steps }: { error: CaseError | null; steps: CaseStep[] }) {
  const failedStep = error?.step ?? steps.find((s) => s.status === 'failed')?.step;
  const explanation = error ? FAILURE_CODES[error.code] : undefined;
  return (
    <section className="failure" aria-labelledby="failure-h" role="alert">
      <p className="panel__label">
        Case stopped{failedStep ? ` at ${STEP_LABELS[failedStep].title.toLowerCase()}` : ''}
      </p>
      <h2 id="failure-h" className="failure__title">
        {explanation?.title ?? 'The analysis could not finish'}
      </h2>
      {explanation && <p className="prose">{explanation.body}</p>}
      {error && (
        <p className="failure__detail">
          <code>{error.code}</code> {error.message}
        </p>
      )}
      <p className="prose muted">
        Nothing was concluded about the recording. You can <Link to="/">open a new case</Link> with
        a different link or upload the file directly.
      </p>
    </section>
  );
}

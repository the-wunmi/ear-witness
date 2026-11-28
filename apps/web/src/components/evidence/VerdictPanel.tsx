import type { Verdict } from '@ear-witness/contracts';
import { ConfidenceChip } from '../bits';

const TOPIC_LABEL = {
  grid: 'Grid',
  edits: 'Edits',
  time: 'Time',
  quality: 'Signal quality',
} as const;

export function VerdictPanel({ verdict }: { verdict: Verdict }) {
  return (
    <section className="verdict" aria-labelledby="verdict-h">
      <p className="panel__label">Verdict</p>
      <h2 id="verdict-h" className="verdict__headline">
        {verdict.headline}
      </h2>
      <p className="verdict__summary">{verdict.summary}</p>
      <ul className="findings">
        {verdict.findings.map((f, i) => (
          <li key={`${f.topic}-${i}`} className="finding">
            <div className="finding__head">
              <span className="finding__topic">{TOPIC_LABEL[f.topic]}</span>
              <ConfidenceChip level={f.confidence} />
            </div>
            <p>{f.statement}</p>
          </li>
        ))}
      </ul>
      {verdict.caveats.length > 0 && (
        <div className="caveats">
          <p className="caveats__title">What this cannot tell you</p>
          <ul>
            {verdict.caveats.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="verdict__source">
        {verdict.source === 'llm'
          ? `Worded by ${verdict.model ?? 'a language model'} from the measurements below. Confidence levels are computed from the numbers and cannot be raised by the model.`
          : 'Worded by a fixed template from the measurements below.'}
      </p>
    </section>
  );
}

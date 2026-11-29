import type { CaseDetail, RelatedCase } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { fmtClock, fmtDate, fmtNum, keepUnits, plural } from '../../lib/format';

function Stretch({ r }: { r: RelatedCase }) {
  return (
    <p>
      {keepUnits(`The hum from ${fmtClock(r.startSec)} to ${fmtClock(r.endSec)} matches `)}
      <Link to={`/cases/${r.slug}`}>{r.title}</Link>
      {keepUnits(
        `, a report received ${fmtDate(r.createdAt)}, from ${fmtClock(r.startSec + r.offsetSec)} to ${fmtClock(r.endSec + r.offsetSec)} (${plural(r.windows, 'two-minute window')} agree; r ${fmtNum(r.similarity, 2)}).`,
      )}
    </p>
  );
}

/** Earlier reports on this station whose hum shares a stretch with this one. */
export function HeardBefore({ related }: { related: RelatedCase[] }) {
  return (
    <section id="heard-before" className="division" aria-labelledby="heard-before-h">
      <h2 id="heard-before-h" className="division__h">
        Heard before
      </h2>
      <div className="prose">
        {related.map((r) => (
          <Stretch key={`${r.slug}-${r.offsetSec}`} r={r} />
        ))}
        <p className="muted">
          Shared hum means both recordings picked up the same grid at the same moment, or that one
          contains the other: a re-upload, a re-cut, or a second recording made at the same time
          anywhere on that grid. It does not show which came first, that either is a copy, or that
          they show the same scene.
        </p>
      </div>
    </section>
  );
}

/** One line for Method and provenance: whether the comparison with earlier recordings ran. */
export function relateRecord(d: CaseDetail): string | null {
  const step = d.steps.find((s) => s.step === 'relate');
  if (!step) return null;
  switch (step.status) {
    case 'succeeded':
      return d.related?.length
        ? 'The hum was compared with earlier recordings on this station through a Pinecone index of two-minute hum shapes, and shared hum was found (see Heard before).'
        : 'The hum was compared with earlier recordings on this station through a Pinecone index of two-minute hum shapes; none shares it.';
    case 'skipped':
      return step.detail ? `${step.detail}.` : 'Not compared with earlier recordings.';
    case 'failed':
      return 'The comparison with earlier recordings could not run this time; the rest of the report is unaffected.';
    default:
      return null;
  }
}

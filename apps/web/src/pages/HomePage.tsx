import type { ReferencesResponse } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { useConfig, useReferences } from '../api/queries';
import { IntakeForm } from '../components/IntakeForm';
import { ExampleFigure } from '../components/report/ExampleFigure';
import { fmtDate } from '../lib/format';
import { GRID_PUBLISHERS } from '../lib/sources';

/** "15 Oct 2026" or "3 days, 1 Oct 2026 to 3 Oct 2026". */
export function daysHeld(s: ReferencesResponse['sources'][number]): string | null {
  if (s.days === 0 || !s.coverageStartUtc || !s.coverageEndUtc) return null;
  const last = new Date(Date.parse(s.coverageEndUtc) - 1000).toISOString();
  return s.days === 1
    ? fmtDate(s.coverageStartUtc)
    : `${s.days} days, ${fmtDate(s.coverageStartUtc)} to ${fmtDate(last)}`;
}

/** One sentence on which grid records this copy of Ear Witness can time against. */
function Sources({ refs }: { refs: ReferencesResponse | undefined }) {
  if (!refs) return <p className="sources">&nbsp;</p>;
  const held = refs.sources.filter((s) => s.days > 0);
  if (!held.length)
    return (
      <p className="sources">
        No grid record is installed yet, so recordings get the grid and cut checks but no time.{' '}
        <Link to="/method">Method and sources</Link>
      </p>
    );
  return (
    <p className="sources">
      Timing uses{' '}
      {held
        .map((s) => {
          const pub = GRID_PUBLISHERS[s.source];
          return `the ${s.area} record published by ${pub?.publisher ?? s.title}, held here for ${daysHeld(s)}`;
        })
        .join(' and ')}
      . Operators publish{' '}
      {held.length === 1 && GRID_PUBLISHERS[held[0]!.source]
        ? GRID_PUBLISHERS[held[0]!.source]!.lag
        : 'weeks after the month ends'}
      , so recent recordings cannot be timed yet, and there is no open per-second record for
      60&nbsp;Hz grids. <Link to="/method">Method and sources</Link>
    </p>
  );
}

export function HomePage() {
  const config = useConfig();
  const refs = useReferences();
  return (
    <div className="home">
      <div className="home__intake">
        <h1 className="home__lede">
          Mains hum in a recording tells which grid it was made on, where it was cut, and when.
        </h1>
        <IntakeForm config={config.data} />
      </div>
      <aside className="home__example" aria-labelledby="example-h">
        <h2 id="example-h" className="home__example-h">
          What comes back
        </h2>
        <ExampleFigure />
        <p className="caption">
          <b>Example.</b> A 12-minute synthetic test recording with two minutes removed at 7:00. The
          hum&rsquo;s frequency wanders as the grid does; at the join its phase jumps, and the
          report marks the cut, measures what is missing against the grid record and gives a
          candidate time, each with the number it rests on.
        </p>
        <Sources refs={refs.data} />
      </aside>
    </div>
  );
}

import type { CaseSummary, ReferencesResponse } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { useConfig, useExampleCase, useMyCases, useReferences } from '../api/queries';
import { IntakeForm } from '../components/IntakeForm';
import { ExampleFigure } from '../components/report/ExampleFigure';
import { Excerpt } from '../components/report/Report';
import { useMySlugs } from '../lib/mine';
import { keepUnits } from '../lib/format';
import { daysHeld, GRID_PUBLISHERS } from '../lib/sources';
import { caseResult } from './CasesPage';

/** One line on which grid records this station can time against. */
function Sources({ refs }: { refs: ReferencesResponse | undefined }) {
  if (!refs) return <p className="sources">&nbsp;</p>;
  const held = refs.sources.filter((s) => s.days > 0);
  return (
    <p className="sources">
      {held.length
        ? `Timing searches ${held.map((s) => `the ${s.area} record for ${daysHeld(s)}${s.days === 1 ? ' only' : ''}`).join(' and ')}. Operators publish ${
            held.length === 1 && GRID_PUBLISHERS[held[0]!.source]
              ? GRID_PUBLISHERS[held[0]!.source]!.lag
              : 'weeks after the month ends'
          }, so recent recordings cannot be timed yet.`
        : 'No grid record is held yet, so recordings get the grid and break checks but no time.'}
    </p>
  );
}

/** The last few reports this browser opened, each with what it found. */
export function Recent({ heading = 'Your recent cases' }: { heading?: string }) {
  const slugs = useMySlugs();
  const list = useMyCases(slugs.slice(0, 3));
  const items = list.data?.items ?? [];
  if (!slugs.length || !items.length) return null;
  return (
    <section className="home__recent" aria-labelledby="recent-h">
      <h2 id="recent-h" className="home__h">
        {heading}
      </h2>
      <ul className="recent">
        {items.map((c: CaseSummary) => {
          const r = caseResult(c);
          return (
            <li key={c.slug}>
              <Link to={`/cases/${c.slug}`}>{c.title}</Link>
              <span className={r.alarm ? 'alarm' : 'muted'}>
                {keepUnits(`${r.text.charAt(0).toUpperCase()}${r.text.slice(1)}`)}
              </span>
            </li>
          );
        })}
      </ul>
      {slugs.length > 3 && (
        <p className="small">
          <Link to="/cases">All {slugs.length} cases</Link>
        </p>
      )}
    </section>
  );
}

function Example({ slug }: { slug: string | null | undefined }) {
  const ex = useExampleCase(slug);
  const d = ex.data;
  if (!slug || !d || d.status !== 'completed' || !d.analysis?.enf.detected) return null;
  return (
    <section className="home__example" aria-labelledby="example-h">
      <div className="home__example-head">
        <h2 id="example-h" className="home__h">
          A finished report: <q>{d.title}</q>
        </h2>
        <Link to={`/cases/${d.slug}`}>Open the full report</Link>
      </div>
      <Excerpt d={d} />
    </section>
  );
}

export function HomePage() {
  const config = useConfig();
  const refs = useReferences();
  return (
    <div className="home">
      <div className="home__top">
        <section className="home__intake" aria-labelledby="home-h">
          <h1 id="home-h" className="home__lede">
            Mains hum in a recording tells which grid it was made on, where it breaks, and when.
          </h1>
          <IntakeForm config={config.data} />
        </section>
        <figure className="home__figure" aria-labelledby="example-cap">
          <p className="home__kicker">What comes back</p>
          <ExampleFigure />
          <figcaption className="caption" id="example-cap">
            <b>Example.</b> The engine&rsquo;s trace of a 12-minute synthetic test recording with
            two minutes removed 7:00 in. The hum&rsquo;s frequency wanders as the grid does; at the
            join its phase jumps, and the report marks the break.
          </figcaption>
          <Sources refs={refs.data} />
        </figure>
      </div>
      <Recent />
      {config.data && <Example slug={config.data.exampleCase} />}
    </div>
  );
}

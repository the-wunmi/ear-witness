import type { CaseSummary } from '@ear-witness/contracts';
import { Link } from 'react-router';
import { useConfig, useExampleCase, useMyCases } from '../api/queries';
import { IntakeForm } from '../components/IntakeForm';
import { ExampleFigure } from '../components/report/ExampleFigure';
import { Excerpt } from '../components/report/Report';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useMySlugs } from '../lib/mine';
import { CaseLine } from './CasesPage';

/** The last few reports this browser opened, each with what it found, as the Cases list words it. */
function Recent() {
  const slugs = useMySlugs();
  const list = useMyCases(slugs.slice(0, 3));
  const items = list.data?.items ?? [];
  if (!slugs.length || !items.length) return null;
  return (
    <section className="home__recent" aria-labelledby="recent-h">
      <h2 id="recent-h" className="home__h">
        Your cases
      </h2>
      <ul className="recent">
        {items.map((c: CaseSummary) => (
          <li key={c.slug}>
            <Link to={`/cases/${c.slug}`}>{c.title}</Link>
            <span className="recent__line">
              <CaseLine c={c} />
            </span>
          </li>
        ))}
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
  useDocumentTitle('New case');
  const config = useConfig();
  return (
    <div className="home">
      <div className="home__top">
        <section className="home__intake" aria-label="New case">
          <h1 className="home__lede" tabIndex={-1}>
            Mains hum in a recording tells which grid it was made on, where it breaks, and when.
          </h1>
          <IntakeForm config={config.data} />
        </section>
        <section className="home__figure" aria-labelledby="comes-h">
          <h2 id="comes-h" className="home__kicker">
            What comes back
          </h2>
          <figure>
            <ExampleFigure />
            <figcaption className="caption">
              The engine&rsquo;s trace of a 12&nbsp;min synthetic test recording with 2&nbsp;min
              removed 7:00&nbsp;in. The hum&rsquo;s frequency wanders as the grid does; at the join
              its phase jumps, and the report marks the break.
            </figcaption>
          </figure>
        </section>
      </div>
      <Recent />
      {config.data && <Example slug={config.data.exampleCase} />}
    </div>
  );
}

import { useEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { useConfig, useReferences } from '../api/queries';
import { daysHeld, GRID_PUBLISHERS } from '../lib/sources';

/** The mark: a hum line that breaks where a cut falls. */
export function Mark() {
  return (
    <svg viewBox="0 0 30 18" aria-hidden="true">
      <path
        d="M1 12c2-3 4-5 6-3s3 2 6 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path
        d="M17 7c2-2 4-1 5 1s3 1 7-2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path d="M15 1v16" stroke="var(--alarm)" strokeWidth="1.5" />
    </svg>
  );
}

export function Layout() {
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const config = useConfig();
  const refs = useReferences();
  const held = (refs.data?.sources ?? []).filter((x) => x.days > 0);

  useEffect(() => {
    window.scrollTo(0, 0);
    if (first.current) {
      first.current = false;
      return;
    }
    main.current?.focus({ preventScroll: true });
  }, [pathname]);

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className={pathname === '/' ? 'masthead masthead--ruled' : 'masthead'}>
        <div className="masthead__bar">
          <NavLink to="/" className="wordmark" aria-label="Ear Witness, new case">
            <Mark />
            Ear Witness
          </NavLink>
          <nav className="nav" aria-label="Main">
            <NavLink to="/" end>
              New case
            </NavLink>
            <NavLink to="/cases" end>
              Cases
            </NavLink>
            <NavLink to="/method" end>
              Method
            </NavLink>
          </nav>
        </div>
      </header>
      <main id="main" ref={main} tabIndex={-1}>
        <Outlet />
      </main>
      <footer className="colophon">
        <p>
          Ear Witness{config.data ? ` ${config.data.version}` : ''}.{' '}
          {refs.data &&
            (held.length
              ? `Grid records held: ${held
                  .map((x) => {
                    const pub = GRID_PUBLISHERS[x.source];
                    return `${x.area}, ${daysHeld(x)}, from ${pub?.short ?? x.title}${pub ? ` under the ${pub.licence}` : ''}`;
                  })
                  .join('; ')}. `
              : 'No grid record held yet. ')}
          <Link to="/method">Method and sources</Link>
        </p>
      </footer>
    </>
  );
}

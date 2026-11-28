import { NavLink, Outlet, useLocation } from 'react-router';
import { useEffect, useRef } from 'react';

function Wordmark() {
  return (
    <span className="wordmark">
      <svg viewBox="0 0 48 24" aria-hidden="true" className="wordmark__wave">
        <path d="M1 12c3 0 3-9 6-9s3 18 6 18 3-18 6-18 3 18 6 18 3-18 6-18 3 18 6 18 3-9 6-9" />
      </svg>
      <span>
        Ear<b>Witness</b>
      </span>
    </span>
  );
}

export function Layout() {
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const lastPath = useRef(location.pathname);

  useEffect(() => {
    if (lastPath.current === location.pathname) return;
    lastPath.current = location.pathname;
    window.scrollTo(0, 0);
    mainRef.current?.focus();
  }, [location.pathname]);

  return (
    <div className="shell">
      <a href="#main" className="skip">
        Skip to content
      </a>
      <header className="topbar">
        <NavLink to="/" className="topbar__brand" aria-label="Ear Witness home">
          <Wordmark />
        </NavLink>
        <nav aria-label="Main">
          <ul className="topbar__nav">
            <li>
              <NavLink to="/" end>
                New case
              </NavLink>
            </li>
            <li>
              <NavLink to="/cases">Cases</NavLink>
            </li>
          </ul>
        </nav>
      </header>
      <main id="main" ref={mainRef} tabIndex={-1}>
        <Outlet />
      </main>
      <footer className="footer">
        <p>
          Ear Witness measures mains hum. It identifies a power grid, not a place within it, and its
          time matches are candidates, not proof.
        </p>
      </footer>
    </div>
  );
}

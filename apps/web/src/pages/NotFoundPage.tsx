import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

export function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <div className="page">
      <div className="notfound">
        <h1 className="title" tabIndex={-1}>
          There is no page at this address.
        </h1>
        <p>
          <Link to="/">Start a new case</Link> or open your <Link to="/cases">cases</Link>.
        </p>
      </div>
    </div>
  );
}

export function NoReportPage() {
  useDocumentTitle('No report at this address');
  return (
    <div className="page">
      <div className="notfound">
        <h1 className="title" tabIndex={-1}>
          There is no report at this address.
        </h1>
        <p>
          Report links are long and unguessable, and reports are not listed anywhere public, so a
          mistyped or deleted link leads nowhere. Check the link you were given.
        </p>
        <p>
          <Link to="/">Start a new case</Link> or open your <Link to="/cases">cases</Link>.
        </p>
      </div>
    </div>
  );
}

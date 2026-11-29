import { Link } from 'react-router';
import { Recent } from './HomePage';

export function NotFoundPage() {
  return (
    <div className="page">
      <div className="notfound">
        <h1 className="title">There is no page at this address.</h1>
        <p>
          <Link to="/">Start a new case</Link> or open your <Link to="/cases">cases</Link>.
        </p>
      </div>
      <Recent heading="Reports this browser opened" />
    </div>
  );
}

export function NoReportPage() {
  return (
    <div className="page">
      <div className="notfound">
        <h1 className="title">There is no report at this address.</h1>
        <p>
          Report links are long and unguessable, and reports are not listed anywhere public, so a
          mistyped or deleted link leads nowhere. Check the link you were given.
        </p>
        <p>
          <Link to="/">Start a new case</Link>
        </p>
      </div>
      <Recent heading="Reports this browser opened" />
    </div>
  );
}

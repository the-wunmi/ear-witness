import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <div className="page">
      <div className="outcome">
        <h1 className="title">There is no page at this address.</h1>
        <p>
          <Link to="/">Start a new case</Link> or open the <Link to="/cases">register</Link>.
        </p>
      </div>
    </div>
  );
}

export function NoReportPage() {
  return (
    <div className="page">
      <div className="outcome">
        <h1 className="title">There is no report at this address.</h1>
        <p>
          Report links are long and unguessable, so a mistyped or deleted link leads nowhere. Check
          the link you were given, or look in the <Link to="/cases">register</Link>.
        </p>
        <p>
          <Link to="/">Start a new case</Link>
        </p>
      </div>
    </div>
  );
}

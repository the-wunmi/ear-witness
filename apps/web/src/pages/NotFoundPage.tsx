import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <div className="page">
      <section className="failure">
        <p className="panel__label">404</p>
        <h1 className="failure__title">Nothing on this frequency</h1>
        <p className="prose">
          <Link to="/">Open a new case</Link> or browse <Link to="/cases">all cases</Link>.
        </p>
      </section>
    </div>
  );
}

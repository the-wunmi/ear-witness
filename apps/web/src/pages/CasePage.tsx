import { CaseSlug } from '@ear-witness/contracts';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import { ApiRequestError, describeError } from '../api/client';
import { FailedReport, NoHumReport } from '../components/report/Outcomes';
import { Announcer } from '../components/report/Progress';
import { Report } from '../components/report/Report';
import { useCaseStream } from '../hooks/useCaseStream';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { shortSlug } from '../lib/format';
import { rememberCase } from '../lib/mine';
import { NoReportPage } from './NotFoundPage';

export function CasePage() {
  const { slug = '' } = useParams();
  const valid = CaseSlug.safeParse(slug).success;
  return valid ? <CaseView key={slug} slug={slug} /> : <NoReportPage />;
}

function CaseView({ slug }: { slug: string }) {
  const { data: d, error, isPending } = useCaseStream(slug);
  const found = !!d;
  useDocumentTitle(
    d ? `${d.title}, report ${shortSlug(d.slug)}` : isPending ? 'Opening a report' : 'Report',
  );
  useEffect(() => {
    if (found) rememberCase(slug);
  }, [found, slug]);
  if (isPending) {
    return (
      <div className="page">
        <p className="notfound meta" role="status">
          Opening the report…
        </p>
      </div>
    );
  }
  if (error || !d) {
    if (error instanceof ApiRequestError && error.status === 404) return <NoReportPage />;
    return (
      <div className="page">
        <div className="notfound">
          <h1 className="title">The report could not be loaded.</h1>
          <p>{describeError(error)}</p>
        </div>
      </div>
    );
  }
  return (
    <>
      <Announcer d={d} />
      {d.status === 'failed' ? (
        <FailedReport d={d} />
      ) : d.status === 'completed' && d.analysis && !d.analysis.enf.detected ? (
        <NoHumReport d={d} />
      ) : (
        <Report d={d} />
      )}
    </>
  );
}

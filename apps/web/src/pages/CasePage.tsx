import type { Artifact, ArtifactKind, CaseDetail } from '@ear-witness/contracts';
import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import { ApiRequestError, describeError } from '../api/client';
import { CopyLinkButton, Panel, Spinner, StatusPill } from '../components/bits';
import { ArtifactFigure } from '../components/evidence/ArtifactFigure';
import { EditsSection } from '../components/evidence/EditsSection';
import { EnfSection } from '../components/evidence/EnfSection';
import { GridPanel } from '../components/evidence/GridPanel';
import { MatchSection } from '../components/evidence/MatchSection';
import { QualityPanel } from '../components/evidence/QualityPanel';
import { FailurePanel, NoEnfPanel } from '../components/evidence/States';
import { VerdictPanel } from '../components/evidence/VerdictPanel';
import { StepTimeline } from '../components/StepTimeline';
import { useCaseStream } from '../hooks/useCaseStream';
import { fmtDuration, fmtUtc } from '../lib/format';

function artifactOf(c: CaseDetail, kind: ArtifactKind): Artifact | undefined {
  return c.artifacts.find((a) => a.kind === kind);
}

function CaseHeader({ c }: { c: CaseDetail }) {
  return (
    <header className="casehead">
      <div className="casehead__main">
        <p className="casehead__eyebrow">
          Case <code>{c.slug}</code>
        </p>
        <h1 className="casehead__title">{c.title}</h1>
        <p className="casehead__meta">
          <StatusPill status={c.status} />
          <span>Opened {fmtUtc(c.createdAt)}</span>
          {c.media && <span>{fmtDuration(c.media.durationSec)} of audio</span>}
          {c.sourceUrl && (
            <a
              href={c.sourceUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="casehead__src"
            >
              Source link
            </a>
          )}
          {c.timeHint && (
            <span>
              Searched {fmtUtc(c.timeHint.from)} → {fmtUtc(c.timeHint.to)}
            </span>
          )}
        </p>
      </div>
      <div className="casehead__actions">
        <CopyLinkButton url={window.location.href} />
        {c.analysis && (
          <a className="btn btn--ghost" href={`/api/cases/${c.slug}/analysis.json`} download>
            Raw analysis JSON
          </a>
        )}
      </div>
    </header>
  );
}

function Evidence({ c }: { c: CaseDetail }) {
  const a = c.analysis;
  if (!a) return null;
  const spectrogram = artifactOf(c, 'spectrogram');
  const enfCurve = artifactOf(c, 'enf_curve');
  const overlay = artifactOf(c, 'match_overlay');
  const evidence = artifactOf(c, 'evidence_json');
  const detected = a.enf.detected;

  return (
    <div className="evidence">
      {!detected && <NoEnfPanel reason={a.enf.noEnfReason} />}
      <GridPanel grid={a.grid} />
      {detected && <EnfSection analysis={a} />}
      <EditsSection edits={a.edits} />
      <MatchSection match={a.match} firstFrameSec={a.enf.timesSec[0] ?? 0} />
      <QualityPanel quality={a.quality} media={c.media} />
      {(spectrogram || enfCurve || overlay) && (
        <Panel id="plates" label="Plates" title="Engine renderings">
          <div className="plates">
            {spectrogram && (
              <ArtifactFigure
                artifact={spectrogram}
                caption="Spectrogram around the hum band, ENF line highlighted"
                alt="Spectrogram of the frequencies around the mains hum and its harmonics, with the extracted hum line drawn over it."
              />
            )}
            {enfCurve && (
              <ArtifactFigure
                artifact={enfCurve}
                caption="ENF curve with error band and edit markers"
                alt="Plot of the extracted mains frequency over time with its error band and any edit markers."
              />
            )}
            {overlay && (
              <ArtifactFigure
                artifact={overlay}
                caption="Best reference match overlay"
                alt="Plot of the recording's hum frequency overlaid on the best-matching grid reference."
              />
            )}
          </div>
          {evidence && (
            <p className="plates__foot">
              <a href={evidence.url} download>
                Download the full evidence record (JSON)
              </a>
            </p>
          )}
        </Panel>
      )}
    </div>
  );
}

export function CasePage() {
  const { slug = '' } = useParams();
  const q = useCaseStream(slug);
  const c = q.data;

  useEffect(() => {
    document.title = c ? `${c.headline ?? c.title} · Ear Witness` : 'Case · Ear Witness';
  }, [c]);

  if (q.isPending) {
    return (
      <div className="page">
        <Spinner label="Opening case file" />
      </div>
    );
  }
  if (q.isError || !c) {
    const notFound = q.error instanceof ApiRequestError && q.error.status === 404;
    return (
      <div className="page">
        <section className="failure" role="alert">
          <p className="panel__label">{notFound ? 'Not found' : 'Unavailable'}</p>
          <h1 className="failure__title">
            {notFound ? 'There is no case at this address' : 'This case could not be loaded'}
          </h1>
          <p className="prose">
            {notFound
              ? 'Case links are unguessable, so a mistyped or deleted link leads nowhere. Check the full address.'
              : describeError(q.error)}
          </p>
          <p>
            <Link to="/">Open a new case</Link> · <Link to="/cases">All cases</Link>
          </p>
        </section>
      </div>
    );
  }

  const inFlight = c.status === 'queued' || c.status === 'running';

  return (
    <div className="page page--case">
      <CaseHeader c={c} />
      <div className={`caselayout ${inFlight ? 'caselayout--live' : ''}`}>
        <div className="caselayout__main">
          {inFlight && (
            <section className="pending" aria-live="polite">
              <Spinner
                label={
                  c.status === 'queued'
                    ? 'Waiting for a free analyser'
                    : 'Listening to the recording'
                }
              />
              <p className="prose muted">
                This page updates by itself. Long recordings can take a few minutes; you can leave
                and come back with the case link.
              </p>
            </section>
          )}
          {c.status === 'failed' && <FailurePanel error={c.error} steps={c.steps} />}
          {c.verdict && <VerdictPanel verdict={c.verdict} />}
          <Evidence c={c} />
        </div>
        <aside className="caselayout__side">
          <StepTimeline steps={c.steps} mode={q.mode} />
        </aside>
      </div>
    </div>
  );
}

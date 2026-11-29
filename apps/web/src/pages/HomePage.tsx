import type { CaseSummary, ReferencesResponse } from '@ear-witness/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../api/client';
import { queryKeys, useCaseList, useConfig, useReferences } from '../api/queries';
import { IntakeForm } from '../components/IntakeForm';
import { Sparkline } from '../components/report/OverlayFigure';
import { fmtClock, fmtDate, fmtDateTime, fmtTime } from '../lib/format';

/** One line of findings for a case, used on home and in the register. */
export function briefLine(c: CaseSummary): string {
  const b = c.brief;
  if (!b || c.enfDetected === false) return 'No mains hum';
  const parts = [c.gridHz ? `${c.gridHz} Hz` : 'grid not established'];
  if (b.cutsSec.length === 1) parts.push(`cut at ${fmtClock(b.cutsSec[0]!)}`);
  else if (b.cutsSec.length > 1) parts.push(`${b.cutsSec.length} cuts`);
  else if (b.editsStatus === 'no_edits_found') parts.push('no break found');
  if (b.missingSec !== null && b.missingSec >= 1)
    parts.push(`about ${fmtClock(b.missingSec)} missing`);
  if (b.recordingStartUtc)
    parts.push(`from ${fmtTime(b.recordingStartUtc, false)} on ${fmtDate(b.recordingStartUtc)}`);
  return parts.join(', ');
}

function Latest() {
  const list = useCaseList();
  const pick = list.data?.pages[0]?.items.find(
    (c) =>
      c.status === 'completed' &&
      c.enfDetected &&
      c.brief &&
      (c.brief.cutsSec.length > 0 || c.brief.recordingStartUtc),
  );
  const detail = useQuery({
    queryKey: queryKeys.case(pick?.slug ?? ''),
    queryFn: () => api.getCase(pick!.slug),
    enabled: !!pick,
    staleTime: 60_000,
  });
  const a = detail.data?.analysis;
  if (!pick || !a) return null;
  return (
    <section className="home__section" aria-labelledby="latest-h">
      <h2 id="latest-h" className="h2">
        Latest report
      </h2>
      <Link className="latest" to={`/cases/${pick.slug}`}>
        <span className="latest__title">{pick.title}</span>
        <Sparkline a={a} label={`Hum trace of ${pick.title}`} />
        <span className="small">{briefLine(pick)}.</span>
      </Link>
    </section>
  );
}

function Station({ refs }: { refs: ReferencesResponse | undefined }) {
  if (!refs) return null;
  const held = refs.sources.filter((s) => s.days > 0);
  const has60 = held.some((s) => s.nominalHz === 60);
  return (
    <section className="home__section" aria-labelledby="station-h">
      <h2 id="station-h" className="h2">
        Grid records on this station
      </h2>
      <div className="scroller" role="region" aria-label="Grid records" tabIndex={0}>
        <table className="table stack">
          <thead>
            <tr>
              <th scope="col">Grid</th>
              <th scope="col" className="num">
                Frequency
              </th>
              <th scope="col">Days held</th>
              <th scope="col">Updated</th>
            </tr>
          </thead>
          <tbody>
            {refs.sources.map((s) => (
              <tr key={s.source}>
                <td data-label="Grid">{s.area}</td>
                <td data-label="Frequency" className="num">
                  {s.nominalHz} Hz
                </td>
                <td data-label="Days held">
                  {s.days === 0 || !s.coverageStartUtc || !s.coverageEndUtc
                    ? 'none yet'
                    : s.days === 1
                      ? fmtDate(s.coverageStartUtc)
                      : `${s.days} days, ${fmtDate(s.coverageStartUtc)} to ${fmtDate(new Date(Date.parse(s.coverageEndUtc) - 1000).toISOString())}`}
                </td>
                <td data-label="Updated">
                  {s.status === 'syncing'
                    ? 'updating now'
                    : s.lastSyncAt
                      ? fmtDateTime(s.lastSyncAt)
                      : '—'}
                </td>
              </tr>
            ))}
            {!has60 && (
              <tr>
                <td data-label="Grid">60 Hz grids</td>
                <td data-label="Frequency" className="num">
                  60 Hz
                </td>
                <td data-label="Days held" colSpan={2}>
                  none: no open per-second record exists here, so 60 Hz recordings get the grid and
                  cut checks only
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="small" style={{ marginTop: 10 }}>
        Grid operators publish their records weeks after the fact, so a recording from the last few
        weeks cannot be timed yet.
      </p>
    </section>
  );
}

export function HomePage() {
  const config = useConfig();
  const refs = useReferences();
  const held = refs.data?.sources.filter((s) => s.days > 0) ?? [];
  const only50 = refs.data && !held.some((s) => s.nominalHz === 60);
  return (
    <div className="page">
      <div className="home__intro">
        <h1 className="lede">
          Recordings made near mains power pick up the grid&rsquo;s hum, and the hum keeps time.
          Give Ear Witness a recording and it will say which grid it was on, whether it was cut, and
          when it may have been made.
        </h1>
        <IntakeForm config={config.data} />
        {only50 && (
          <p className="small" style={{ marginTop: 18 }}>
            Timing needs a grid record for the day. This station holds{' '}
            {held.length ? held.map((s) => s.area).join(' and ') : 'none yet'}
            {held.length ? ' (50 Hz)' : ''}; a 60 Hz recording gets the grid and cut checks, but no
            time.
          </p>
        )}
      </div>

      <Latest />

      <section className="home__section" aria-labelledby="can-h">
        <h2 id="can-h" className="h2">
          What the hum can and cannot show
        </h2>
        <table className="table stack">
          <thead>
            <tr>
              <th scope="col">Can show</th>
              <th scope="col">Cannot show</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td data-label="Can show">
                Which grid frequency it was recorded on, 50 or 60 Hz, and so whether it fits a
                claimed country
              </td>
              <td data-label="Cannot show">
                Where on that grid it was made. One grid can span a continent.
              </td>
            </tr>
            <tr>
              <td data-label="Can show">
                Where the hum breaks, which is where audio is usually cut and joined
              </td>
              <td data-label="Cannot show">
                Why it was cut. A cut can be an honest edit; it shows material is missing, not that
                it was hidden.
              </td>
            </tr>
            <tr>
              <td data-label="Can show">
                When, if this station holds that grid&rsquo;s per-second record for the day
              </td>
              <td data-label="Cannot show">
                Anything, when there is no hum. Outdoor, battery and heavily processed recordings
                often have none, and that is not evidence of fakery.
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <Station refs={refs.data} />
    </div>
  );
}

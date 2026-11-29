import { GRID_REGIONS } from '@ear-witness/contracts';
import { useReferences } from '../api/queries';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ENGINE_DEFAULTS, methodRows, NO_ERROR_RATE, technicalNotes } from '../lib/strength';
import { daysHeld, GRID_PUBLISHERS } from '../lib/sources';

export function MethodPage() {
  const refs = useReferences();
  useDocumentTitle('Method and sources');
  return (
    <div className="page doc">
      <h1 className="title" tabIndex={-1}>
        Method and sources
      </h1>
      <p className="doc__lede">
        Recordings made near mains power pick up a faint hum from the grid. Its frequency wanders by
        a few hundredths of a hertz over minutes, in almost the same way everywhere on one grid, and
        grid operators publish that record. Ear Witness traces the hum and compares it with what
        they publish.
      </p>

      <section className="section" aria-labelledby="can-h">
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
              <td data-label="Can">
                Whether the hum is 50 or 60&nbsp;Hz, and so whether it fits the grid of a claimed
                country.
              </td>
              <td data-label="Cannot">
                Where on that grid it was made. One grid can span a continent, and equipment or
                playback can carry the other frequency, so a mismatch is a question to ask, not
                proof.
              </td>
            </tr>
            <tr>
              <td data-label="Can">
                Where the hum breaks, as an edit, a pause or a dropout would make it.
              </td>
              <td data-label="Cannot">
                Which of those it was. A break means the hum does not run on smoothly at that point.
                It is not proof that anything was cut or hidden.
              </td>
            </tr>
            <tr>
              <td data-label="Can">
                A likely start time, if the hum is clear for at least two minutes and Ear Witness
                holds that grid&rsquo;s record for the day. It is the best fit among the days
                searched.
              </td>
              <td data-label="Cannot">
                Anything, when there is no hum. Outdoor, battery-powered and heavily processed
                recordings often have none, and that alone is not a sign of tampering.
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="section" aria-labelledby="refs-h">
        <h2 id="refs-h" className="h2">
          Grid records
        </h2>
        <div className="scroller" role="region" aria-label="Grid records" tabIndex={0}>
          <table className="table stack">
            <thead>
              <tr>
                <th scope="col">Grid</th>
                <th scope="col">Published by</th>
                <th scope="col">Resolution</th>
                <th scope="col">Published</th>
                <th scope="col">Held here</th>
              </tr>
            </thead>
            <tbody>
              {(refs.data?.sources ?? []).map((s) => {
                const pub = GRID_PUBLISHERS[s.source];
                return (
                  <tr key={s.source}>
                    <td data-label="Grid">
                      {s.area}, {s.nominalHz}&nbsp;Hz
                    </td>
                    <td data-label="Published by">
                      {pub ? <a href={pub.url}>{pub.publisher}</a> : s.title}
                      {pub && <span className="muted">, {pub.licence}</span>}
                    </td>
                    <td data-label="Resolution">{pub?.resolution ?? 'see source'}</td>
                    <td data-label="Published">{pub?.lag ?? 'see source'}</td>
                    <td data-label="Held here">
                      {s.status === 'syncing' ? 'updating now' : (daysHeld(s) ?? 'not held yet')}
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td data-label="Grid">60&nbsp;Hz grids</td>
                <td data-label="Published by" colSpan={4}>
                  No open second-by-second record exists, so 60&nbsp;Hz recordings get the grid and
                  break checks only.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="section" aria-labelledby="regions-h">
        <h2 id="regions-h" className="h2">
          Where each frequency is used
        </h2>
        <table className="table stack">
          <tbody>
            {([50, 60] as const).map((hz) => (
              <tr key={hz}>
                <th scope="row">{hz}&nbsp;Hz</th>
                <td>{GRID_REGIONS[hz].charAt(0).toUpperCase() + GRID_REGIONS[hz].slice(1)}.</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="section" id="numbers" aria-labelledby="numbers-h">
        <h2 id="numbers-h" className="h2">
          How to read a report&rsquo;s numbers
        </h2>
        <dl className="method doc__defs">
          <dt>z</dt>
          <dd>
            A score for how unusual a value is compared with the rest. 0 is ordinary; the higher the
            score, the further it stands apart. For a break, the ordinary is the hum&rsquo;s normal
            drift from one second to the next. For a time, it is the score at every other start time
            tried.
          </dd>
          <dt>r</dt>
          <dd>
            How closely the recording&rsquo;s hum tracks the grid record, from 0 to 1; 1 means they
            move identically. A smooth stretch of hum tracks many nearby start times almost equally
            well, so start times are ranked by z, not r.
          </dd>
          <dt>dB above background noise</dt>
          <dd>How far a hum peak rises above the noise at the frequencies beside it.</dd>
          <dt>&plusmn;</dt>
          <dd>
            The grid record&rsquo;s step size: 1&nbsp;s for each matched part, and twice that for a
            gap between two. It does not allow for a recorder running fast or slow.
          </dd>
          <dt>Cleared by</dt>
          <dd>
            A reading&rsquo;s measured value minus its threshold, in the reading&rsquo;s own unit:
            +9.8 dB, +24.5 in z, +0.197 in r. It says how far Ear Witness&rsquo;s own threshold was
            cleared, not how likely a finding is to be right. Figures in different units do not
            compare.
          </dd>
        </dl>
      </section>

      <section className="section" id="bars" aria-labelledby="bars-h">
        <h2 id="bars-h" className="h2">
          Thresholds
        </h2>
        <p className="doc__p">
          A finding is reported only when its readings clear the thresholds below. Each kind of
          finding has its own threshold, in its own unit. These are the defaults; every report lists
          the values it used under its findings. {NO_ERROR_RATE}
        </p>
        <table className="table table--dense">
          <tbody>
            {methodRows(ENGINE_DEFAULTS, 8).map((r) => (
              <tr key={r.finding}>
                <th scope="row">{r.finding}</th>
                <td>{r.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <details className="disclose">
          <summary>Technical detail</summary>
          {technicalNotes(ENGINE_DEFAULTS).map((n) => (
            <p key={n} className="doc__p">
              {n}
            </p>
          ))}
        </details>
      </section>
    </div>
  );
}

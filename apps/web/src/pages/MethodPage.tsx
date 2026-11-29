import { useReferences } from '../api/queries';
import { methodRows, ENGINE_DEFAULTS } from '../lib/strength';
import { GRID_PUBLISHERS } from '../lib/sources';
import { daysHeld } from './HomePage';

export function MethodPage() {
  const refs = useReferences();
  return (
    <div className="page doc">
      <h1 className="title">Method and sources</h1>
      <p className="doc__lede">
        Recordings made near mains power pick up the grid&rsquo;s hum. Its frequency drifts a few
        hundredths of a hertz from second to second, the same way everywhere on one grid, and grid
        operators publish that drift. Ear Witness traces the hum and compares it with what they
        publish.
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
                Which grid frequency it was recorded on, 50 or 60&nbsp;Hz, and so whether it fits a
                claimed country.
              </td>
              <td data-label="Cannot">
                Where on that grid it was made. One grid can span a continent.
              </td>
            </tr>
            <tr>
              <td data-label="Can">
                Where the hum breaks: an edit, a pause and resume, or a dropout.
              </td>
              <td data-label="Cannot">
                Why. A cut can be an honest edit; it shows material is missing, not that it was
                hidden.
              </td>
            </tr>
            <tr>
              <td data-label="Can">
                When, if Ear Witness holds that grid&rsquo;s record for the day.
              </td>
              <td data-label="Cannot">
                Anything, when there is no hum. Outdoor, battery and heavily processed recordings
                often have none, and that is not evidence of fakery.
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
                      {s.status === 'syncing' ? 'updating now' : (daysHeld(s) ?? 'not installed')}
                    </td>
                  </tr>
                );
              })}
              <tr>
                <td data-label="Grid">60&nbsp;Hz grids</td>
                <td data-label="Published by" colSpan={4}>
                  No open per-second record exists, so 60&nbsp;Hz recordings get the grid and cut
                  checks only.
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="section" aria-labelledby="scale-h">
        <h2 id="scale-h" className="h2">
          How strength is graded
        </h2>
        <p className="doc__p">
          Each finding is graded by how far its measurement clears the engine&rsquo;s own threshold
          for reporting it. These are the engine&rsquo;s defaults; every report prints the values it
          was graded by.
        </p>
        <table className="table table--dense">
          <tbody>
            {methodRows(ENGINE_DEFAULTS).map((r) => (
              <tr key={r.finding}>
                <th scope="row">{r.finding}</th>
                <td>{r.rule}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

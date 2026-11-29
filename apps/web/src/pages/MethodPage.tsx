import { GRID_REGIONS } from '@ear-witness/contracts';
import { useReferences } from '../api/queries';
import {
  confidenceRule,
  ENGINE_DEFAULTS,
  methodRows,
  NO_ERROR_RATE,
  STANDINGS,
} from '../lib/strength';
import { daysHeld, GRID_PUBLISHERS } from '../lib/sources';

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
                Where the hum breaks, as an edit, a pause and resume, or a dropout does.
              </td>
              <td data-label="Cannot">
                Which of those it was. A break can be an honest edit; it shows the recording is not
                one continuous capture, not that anything was hidden.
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
                      {s.status === 'syncing' ? 'updating now' : (daysHeld(s) ?? 'not held yet')}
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

      <section className="section" id="bars" aria-labelledby="bars-h">
        <h2 id="bars-h" className="h2">
          How to read a report&rsquo;s numbers
        </h2>
        <dl className="method doc__defs">
          <dt>z</dt>
          <dd>
            How far a value stands out from the ordinary, counted in robust standard deviations
            (taken from the median, so one large step does not stretch the scale). For a break, the
            ordinary is the hum&rsquo;s second-to-second wobble; for a time, it is every other
            alignment tried.
          </dd>
          <dt>r</dt>
          <dd>
            The correlation between the recording&rsquo;s hum and the grid record, 1.000 when they
            move identically. A smooth stretch of hum reaches a high r at many neighbouring
            placements, so placements are ranked by z.
          </dd>
          <dt>dB above noise</dt>
          <dd>A hum peak&rsquo;s height over the noise at the frequencies beside it.</dd>
          <dt>Confidence</dt>
          <dd>{confidenceRule(ENGINE_DEFAULTS)}</dd>
          <dt>&plusmn;</dt>
          <dd>
            The grid record&rsquo;s resolution, 1&nbsp;s for each placed piece and twice that for a
            gap between two. Speed and clock drift are not included.
          </dd>
          <dt>Strength</dt>
          <dd>
            How far a finding&rsquo;s weakest reading clears its bar:{' '}
            {STANDINGS.map((x) => `${x.word}, ${x.text}`).join('; ')}. It is a margin over the
            engine&rsquo;s own bar, not a probability.
          </dd>
        </dl>
        <p className="doc__p">
          Each kind of finding has its own bar, and the bars measure different things, so they are
          never folded into one scale. These are the engine&rsquo;s defaults; every report lists the
          values it used under its findings. {NO_ERROR_RATE}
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
      </section>
    </div>
  );
}

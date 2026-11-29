import {
  clipAlignSec,
  segmentAlignSec,
  utcAtOffset,
  type AnalyzeResult,
  type MatchResult,
  type SegmentMatch,
} from '@ear-witness/contracts';
import { useMemo } from 'react';
import { Panel } from '../bits';
import { TraceChart, type ChartSeries } from '../TraceChart';
import { MATCH_REASONS, MATCH_STATUS } from '../../lib/copy';
import {
  addSecondsIso,
  fmtClock,
  fmtHz,
  fmtMilliHz,
  fmtNum,
  fmtPct,
  fmtUtc,
} from '../../lib/format';

function Overlay({ match, firstFrameSec }: { match: MatchResult; firstFrameSec: number }) {
  const overlay = match.overlay;
  const best = overlay ? match.candidates.find((c) => c.rank === overlay.candidateRank) : undefined;
  const series = useMemo<ChartSeries[]>(
    () =>
      overlay
        ? [
            { key: 'enf', label: 'Recording', values: overlay.enfHz, tone: 'signal' },
            {
              key: 'ref',
              label: best ? `Reference (${best.source})` : 'Reference',
              values: overlay.refHz,
              tone: 'reference',
            },
          ]
        : [],
    [overlay, best],
  );
  if (!overlay || !best) return null;
  return (
    <TraceChart
      title={`Recording against reference, candidate #${best.rank}`}
      description={`The recording's hum trace laid over the ${best.area} grid frequency, for a recording starting ${fmtUtc(addSecondsIso(best.startUtc, -firstFrameSec))}. Correlation ${fmtNum(best.correlation, 3)}.`}
      x={overlay.offsetsSec}
      series={series}
      formatX={(t) => fmtClock(t)}
      formatY={(v) => fmtHz(v, 4)}
      yUnit="Hz"
      minYSpan={0.02}
      readout={(i) => {
        const t = overlay.offsetsSec[i];
        return t === undefined ? null : (
          <span className="readout--muted">
            {fmtUtc(addSecondsIso(best.startUtc, t - firstFrameSec))}
          </span>
        );
      }}
    />
  );
}

function shiftText(g: SegmentMatch): string {
  if (g.shiftSec === null) return g.status === 'matched' ? 'first matched piece' : '—';
  if (Math.abs(g.shiftSec) < 2) return 'continuous with previous piece';
  const size = fmtClock(Math.abs(g.shiftSec));
  return g.shiftSec > 0 ? `+${size} (material missing)` : `−${size} (repeated or reordered)`;
}

function PieceByPiece({ analysis }: { analysis: AnalyzeResult }) {
  const segments: SegmentMatch[] = analysis.match.segments;
  if (segments.length === 0) return null;
  return (
    <div className="pieces">
      <p className="searched__title">Piece by piece between suspected splices</p>
      <p className="prose">
        Each stretch between splices is matched on its own. If the pieces line up with the reference
        at times that do not follow on from each other, the jump measures how much audio was cut out
        or repeated.
      </p>
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Reference time matched for each stretch of audio</caption>
          <thead>
            <tr>
              <th scope="col">Stretch</th>
              <th scope="col">Result</th>
              <th scope="col">Matched start (UTC)</th>
              <th scope="col">Correlation</th>
              <th scope="col">z</th>
              <th scope="col">Jump vs continuous</th>
            </tr>
          </thead>
          <tbody>
            {segments.map((g) => (
              <tr
                key={g.startSec}
                className={
                  g.shiftSec !== null && Math.abs(g.shiftSec) >= 2 ? 'row--jump' : undefined
                }
              >
                <td className="mono">
                  {fmtClock(g.startSec)}–{fmtClock(g.endSec)}
                </td>
                <td>{MATCH_STATUS[g.status]}</td>
                <td className="mono">
                  {g.status === 'matched' && g.candidate
                    ? fmtUtc(
                        utcAtOffset(g.candidate.startUtc, segmentAlignSec(analysis, g), g.startSec),
                      )
                    : '—'}
                </td>
                <td className="mono">{g.candidate ? fmtNum(g.candidate.correlation, 3) : '—'}</td>
                <td className="mono">{g.candidate ? fmtNum(g.candidate.zScore, 1) : '—'}</td>
                <td className="mono">{shiftText(g)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function MatchSection({ analysis }: { analysis: AnalyzeResult }) {
  const match = analysis.match;
  const firstFrameSec = clipAlignSec(analysis);
  const durationSec = analysis.input.durationSec;
  return (
    <Panel
      id="time"
      label="Time"
      title={MATCH_STATUS[match.status]}
      className={match.status === 'matched' ? 'panel--match' : ''}
    >
      {match.status === 'matched' ? (
        <p className="prose">
          The recording's hum follows the published grid frequency closely in the windows below. A
          strong match is a candidate recording time, not proof: it assumes the clip comes from the
          reference's synchronous area and was not re-timed.
        </p>
      ) : (
        match.reason && <p className="prose">{MATCH_REASONS[match.reason]}</p>
      )}

      <Overlay match={match} firstFrameSec={firstFrameSec} />

      {match.candidates.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Candidate recording times, best first</caption>
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Start (UTC)</th>
                <th scope="col">End (UTC)</th>
                <th scope="col">Reference</th>
                <th scope="col">Correlation</th>
                <th scope="col">RMSE</th>
                <th scope="col">z</th>
                <th scope="col">Confidence</th>
              </tr>
            </thead>
            <tbody>
              {match.candidates.map((c) => (
                <tr
                  key={c.rank}
                  className={c.rank === 1 && match.status === 'matched' ? 'row--best' : ''}
                >
                  <td className="mono">{c.rank}</td>
                  <td className="mono">{fmtUtc(utcAtOffset(c.startUtc, firstFrameSec, 0))}</td>
                  <td className="mono">
                    {fmtUtc(utcAtOffset(c.startUtc, firstFrameSec, durationSec))}
                  </td>
                  <td>
                    {c.source}
                    <span className="muted"> · {c.area}</span>
                  </td>
                  <td className="mono">{fmtNum(c.correlation, 3)}</td>
                  <td className="mono">{fmtMilliHz(c.rmseHz)}</td>
                  <td className="mono">{fmtNum(c.zScore, 1)}</td>
                  <td className="mono">{fmtPct(c.confidence)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <PieceByPiece analysis={analysis} />

      {match.searched.length > 0 && (
        <div className="searched">
          <p className="searched__title">Archives searched</p>
          <ul>
            {match.searched.map((s) => (
              <li key={`${s.source}-${s.startUtc}`}>
                <strong>{s.source}</strong> <span className="muted">{s.area}</span> ·{' '}
                {fmtUtc(s.startUtc)} → {fmtUtc(s.endUtc)} · {s.offsets.toLocaleString('en-US')}{' '}
                offsets
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

import { describe, expect, it } from 'vitest';
import {
  bandPath,
  clockTicks,
  linePath,
  linearScale,
  nearestIndex,
  smooth,
} from '../src/lib/chart';
import {
  fmtClock,
  fmtDate,
  fmtHz,
  fmtMilliHz,
  fmtTime,
  fmtSpan,
  fmtUtc,
  keepUnits,
  utcInputToIso,
} from '../src/lib/format';
import { searchedSpan, shiftTotals, timingOf } from '../src/lib/report';
import {
  ENGINE_DEFAULTS,
  gradeCut,
  gradeGrid,
  gradeTime,
  methodRows,
  strengthOf,
} from '../src/lib/strength';
import { analysisFixture, repeatedAnalysis, splicedAnalysis } from './fixtures';

const id = linearScale(0, 1, 0, 1);

describe('chart helpers', () => {
  it('breaks the line at null values instead of bridging gaps', () => {
    expect(linePath([0, 1, 2, 3, 4], [1, 2, null, 3, 4], id, id)).toBe(
      'M0.00,1.00L1.00,2.00M3.00,3.00L4.00,4.00',
    );
  });

  it('draws one closed band per contiguous run', () => {
    expect(bandPath([0, 1, 2, 3], [1, 1, null, 2], 0.5, id, id).match(/Z/g)).toHaveLength(2);
  });

  it('puts time ticks on whole minutes, never fewer than four', () => {
    expect(clockTicks(0, 720, 1000)).toEqual([0, 120, 240, 360, 480, 600, 720]);
    expect(clockTicks(0, 720, 300).length).toBeGreaterThanOrEqual(4);
    expect(clockTicks(0, 720, 300).every((t) => t % 60 === 0)).toBe(true);
  });

  it('finds the nearest sample and averages over gaps', () => {
    expect(nearestIndex([0, 1, 2, 3], 2.4)).toBe(2);
    expect(nearestIndex([], 1)).toBe(-1);
    expect(smooth([1, null, 3], 3)).toEqual([1, 2, 3]);
  });
});

describe('formatters', () => {
  it('formats offsets, times and dates one way everywhere', () => {
    expect(fmtClock(74)).toBe('1:14');
    expect(fmtClock(3725.5, true)).toBe('1:02:05.5');
    expect(fmtTime('2026-10-15T13:20:00.139Z')).toBe('13:20:00 UTC');
    expect(fmtDate('2026-10-15T13:20:00Z')).toBe('15 Oct 2026');
    expect(fmtUtc('2026-11-28T12:03:07.000Z')).toBe('28 Nov 2026, 12:03:07 UTC');
    expect(fmtSpan('2026-11-29T01:48:10Z', '2026-11-29T01:48:50Z')).toBe('29 Nov 2026, 01:48 UTC');
    expect(fmtSpan('2026-10-15T12:00:00Z', '2026-10-15T15:00:00Z')).toBe(
      '15 Oct 2026, 12:00 UTC to 15:00 UTC',
    );
    expect(fmtHz(50.0123, 3)).toBe('50.012 Hz');
  });

  it('uses a true minus sign and drops it from values that round to zero', () => {
    expect(fmtMilliHz(-0.0004, 1, true)).toBe('−0.4 mHz');
    expect(fmtMilliHz(0.0004, 1, true)).toBe('+0.4 mHz');
    expect(fmtMilliHz(-0.00001, 1, true)).toBe('0.0 mHz');
  });

  it('reads the claimed-time inputs as UTC, not local time', () => {
    expect(utcInputToIso('2026-10-15T12:00')).toBe('2026-10-15T12:00:00.000Z');
    expect(utcInputToIso('2026-10-15 9:05')).toBe('2026-10-15T09:05:00.000Z');
    expect(utcInputToIso('2026-02-30 12:00')).toBeNull();
    expect(utcInputToIso('15/10/2026 12:00')).toBeNull();
    expect(utcInputToIso('')).toBeNull();
  });

  it('keeps numbers on the same line as their units', () => {
    expect(keepUnits('a 50 Hz hum at 13:20 UTC')).toBe('a 50 Hz hum at 13:20 UTC');
  });
});

describe('strength', () => {
  const t = ENGINE_DEFAULTS;

  it('maps the ratio to the engine threshold onto one scale', () => {
    expect(strengthOf(0.9)).toBe('below threshold');
    expect(strengthOf(1)).toBe('at threshold');
    expect(strengthOf(2.5)).toBe('above threshold');
    expect(strengthOf(4)).toBe('well above threshold');
  });

  it('grades the grid on its margin over the other family', () => {
    expect(gradeGrid(analysisFixture().grid, t).strength).toBe('well above threshold');
  });

  it('grades a cut on the weaker of its size and z', () => {
    const cut = splicedAnalysis().edits.discontinuities[0]!;
    expect(gradeCut(cut, t)).toMatchObject({ strength: 'above threshold' });
    expect(gradeCut(cut, t).ratio).toBeCloseTo(3.45, 2);
  });

  it('grades a time placement on the weaker of z and r, like every other finding', () => {
    const c = splicedAnalysis().match.candidates[0]!;
    expect(gradeTime({ ...c, zScore: 40, correlation: 1 }, t).strength).toBe('at threshold');
    expect(gradeTime({ ...c, zScore: 3 }, t).strength).toBe('below threshold');
  });

  it('publishes the rules it grades by', () => {
    const rows = methodRows(t);
    expect(rows.map((r) => r.finding)).toContain('Was it cut?');
    expect(rows.find((r) => r.finding === 'Was it cut?')!.rule).toContain('z 10 and 29°');
    expect(rows.find((r) => r.finding === 'Scale')!.rule).toContain('no error rate is claimed');
  });
});

describe('timing', () => {
  it('times a spliced recording piece by piece and measures the gap', () => {
    const tm = timingOf(splicedAnalysis())!;
    expect(tm.recordingStartUtc).toBe('2026-10-15T13:20:00.000Z');
    expect(tm.pieces.map((p) => p.startUtc)).toEqual([
      '2026-10-15T13:20:00.000Z',
      '2026-10-15T13:27:00.000Z',
    ]);
    expect(tm.missingSec).toBe(120);
    expect(tm.joints).toEqual([{ atSec: 300, from: 1, to: 2, shiftSec: 120, kind: 'missing' }]);
    expect(tm.missingStrength).toBe('at threshold');
  });

  it('adds up every gap and names material that repeats', () => {
    const tm = timingOf(repeatedAnalysis())!;
    expect(tm.joints.map((j) => [j.atSec, j.kind])).toEqual([
      [300, 'missing'],
      [600, 'repeated'],
      [900, 'missing'],
    ]);
    expect(tm.missingSec).toBe(240);
    expect(tm.missingJoints).toBe(2);
    expect(tm.backSec).toBe(720);
    expect(tm.repeatedJoints).toBe(1);
    expect(shiftTotals([120, -720, 120])).toEqual({
      missingSec: 240,
      missingJoints: 2,
      backSec: 720,
      backJoints: 1,
    });
  });

  it('says which days were searched', () => {
    expect(searchedSpan(splicedAnalysis().match.searched[0]!)).toBe('15 Oct 2026');
  });

  it('has no time when nothing matched', () => {
    expect(timingOf(analysisFixture())).toBeNull();
  });
});

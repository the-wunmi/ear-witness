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
  fmtIn,
  fmtLength,
  fmtMilliHz,
  fmtTime,
  fmtSpan,
  fmtUtc,
  keepUnits,
  tidyUtcInput,
  utcInputToIso,
} from '../src/lib/format';
import { searchedSpan, shiftTotals, timingOf } from '../src/lib/report';
import {
  cutMeasure,
  ENGINE_DEFAULTS,
  gridMeasure,
  methodRows,
  NO_ERROR_RATE,
  stepMeasure,
  timeMeasure,
  weakestCut,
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

  it('never writes a length or an offset so it reads as a clock time, and never pads zeros', () => {
    expect(fmtLength(120)).toBe('2\u00a0min');
    expect(fmtLength(123)).toBe('2\u00a0min\u00a03\u00a0s');
    expect(fmtLength(45)).toBe('45\u00a0s');
    expect(fmtLength(3720)).toBe('1\u00a0h\u00a02\u00a0min');
    expect(fmtIn(420)).toBe('7:00\u00a0in');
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
    expect(utcInputToIso('202610151320')).toBe('2026-10-15T13:20:00.000Z');
    expect(utcInputToIso('202602301200')).toBeNull();
    expect(tidyUtcInput('202610151320')).toBe('2026-10-15 13:20');
    expect(tidyUtcInput('2026101513')).toBe('2026101513');
  });

  it('keeps numbers on the same line as their units', () => {
    expect(keepUnits('a 50 Hz hum at 13:20 UTC')).toBe('a 50 Hz hum at 13:20 UTC');
  });
});

describe('bars', () => {
  const t = ENGINE_DEFAULTS;

  it('reads the grid on its own two bars, level and margin', () => {
    const m = gridMeasure(analysisFixture().grid, t)!;
    expect(m.readings.map((r) => r.needs)).toEqual(['10.0 dB', '3.0 dB']);
    expect(m.readings[1]!.label).toBe('Lead over 60 Hz');
  });

  it('reads a cut by its z and its size, each against its own bar', () => {
    const cut = splicedAnalysis().edits.discontinuities[0]!;
    const m = cutMeasure(cut, t);
    expect(m.readings.map((r) => [r.label, r.value, r.needs])).toEqual([
      ['Stands out (score z)', '34.5', '10'],
      ['Jump out of step', expect.stringMatching(/^\d+°$/), '29°'],
    ]);
    expect(m.ratio).toBeCloseTo(3.45, 2);
    expect(weakestCut([cut, { ...cut, zScore: 12 }], t)!.readings[0]!.value).toBe('12.0');
  });

  it('gives each reading its margin in its own unit, never a shared scale', () => {
    const c = splicedAnalysis().match.candidates[0]!;
    const m = timeMeasure({ ...c, zScore: 8.9, correlation: 0.997 }, t);
    expect(m.readings.map((r) => `${r.label} ${r.value} / ${r.needs} ${r.margin}`)).toEqual([
      'Stands out (score z) 8.9 / 5 +3.9',
      'Tracks the grid (r) 0.997 / 0.80 +0.197',
    ]);
    const g = gridMeasure(analysisFixture().grid, t)!;
    expect(g.readings[0]!.margin).toMatch(/^\+\d+\.\d\u00a0dB$/);
    const step = stepMeasure({ phaseJumpRad: 0.37, zScore: 4.2 }, t);
    expect(step.readings.map((r) => r.margin)).toEqual(['−5.8', '−8°']);
  });

  it('publishes the thresholds and claims no error rate', () => {
    const rows = methodRows(t, 8);
    const breaks = rows.find((r) => r.finding === 'Does the hum break?')!.rule;
    expect(breaks).toContain('at least z 10 and is at least 29°');
    expect(breaks).toContain('8 s or more');
    expect(rows.find((r) => r.finding === 'A one-second reading')!.rule).toContain('8 s window');
    expect(rows.some((r) => /one scale/.test(r.rule))).toBe(false);
    expect(NO_ERROR_RATE).toContain('no error rate is claimed');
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
    expect(tm.weakest).toBe(
      tm.pieces.reduce((w, p) => (p.measure.ratio < w.measure.ratio ? p : w)),
    );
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
    // Each gap is rounded before summing, so the total matches the gaps as printed.
    expect(shiftTotals([120.4, 120.4, 120.4, 120.4]).missingSec).toBe(480);
  });

  it('says which days were searched', () => {
    expect(searchedSpan(splicedAnalysis().match.searched[0]!)).toBe('15 Oct 2026');
  });

  it('has no time when nothing matched', () => {
    expect(timingOf(analysisFixture())).toBeNull();
  });
});

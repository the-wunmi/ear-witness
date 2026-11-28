import { describe, expect, it } from 'vitest';
import {
  bandPath,
  linePath,
  linearScale,
  nearestIndex,
  niceTicks,
  yDomain,
} from '../src/lib/chart';
import {
  addSecondsIso,
  fmtBytes,
  fmtClock,
  fmtHz,
  fmtUtc,
  localInputToIso,
} from '../src/lib/format';

const id = linearScale(0, 1, 0, 1);

describe('chart helpers', () => {
  it('breaks the line at null values instead of bridging gaps', () => {
    expect(linePath([0, 1, 2, 3, 4], [1, 2, null, 3, 4], id, id)).toBe(
      'M0.00,1.00L1.00,2.00M3.00,3.00L4.00,4.00',
    );
  });

  it('draws one closed band per contiguous run', () => {
    const d = bandPath([0, 1, 2, 3], [1, 1, null, 2], 0.5, id, id);
    expect(d.match(/Z/g)).toHaveLength(2);
  });

  it('produces round tick values inside the domain', () => {
    expect(niceTicks(49.98, 50.03, 5)).toEqual([49.98, 49.99, 50, 50.01, 50.02, 50.03]);
  });

  it('finds the nearest sample', () => {
    expect(nearestIndex([0, 1, 2, 3], 2.4)).toBe(2);
    expect(nearestIndex([0, 1, 2, 3], 2.6)).toBe(3);
    expect(nearestIndex([], 1)).toBe(-1);
  });

  it('keeps a flat trace from being magnified into noise', () => {
    const [lo, hi] = yDomain([[50, 50.0001, null]], 0, 0.02);
    expect(hi - lo).toBeCloseTo(0.02, 6);
  });
});

describe('formatters', () => {
  it('formats clip offsets', () => {
    expect(fmtClock(74)).toBe('1:14');
    expect(fmtClock(3725.5, true)).toBe('1:02:05.5');
  });

  it('formats frequencies, sizes and UTC times', () => {
    expect(fmtHz(50.0123, 3)).toBe('50.012 Hz');
    expect(fmtHz(null)).toBe('—');
    expect(fmtBytes(524288000)).toBe('500 MB');
    expect(fmtUtc('2026-11-28T12:03:07.000Z')).toBe('2026-11-28 12:03:07 UTC');
    expect(addSecondsIso('2026-11-28T12:00:00.000Z', 90)).toBe('2026-11-28T12:01:30.000Z');
  });

  it('converts datetime-local input to ISO UTC', () => {
    const iso = localInputToIso('2026-11-28T12:00');
    expect(iso).toBe(new Date('2026-11-28T12:00').toISOString());
    expect(localInputToIso('')).toBeNull();
  });
});

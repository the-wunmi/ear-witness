import { describe, expect, it } from 'vitest';
import {
  segmentAlignSec,
  utcAtOffset,
  type AnalyzeResult,
  type SegmentMatch,
} from '../src/index.js';

const analysis = (timesSec: number[], frameSec = 8) =>
  ({ enf: { timesSec, frameSec } }) as unknown as AnalyzeResult;
const piece = (startSec: number, endSec: number) => ({ startSec, endSec }) as SegmentMatch;

describe('match timing', () => {
  it('maps a frame-aligned candidate time back to a recording offset', () => {
    expect(utcAtOffset('2026-10-15T13:20:04.000Z', 4, 0)).toBe('2026-10-15T13:20:00.000Z');
    expect(utcAtOffset('2026-10-15T13:20:04.000Z', 4, 720)).toBe('2026-10-15T13:32:00.000Z');
  });

  it('aligns a piece with its first frame lying wholly inside it', () => {
    const times = Array.from({ length: 700 }, (_, i) => 4 + i);
    expect(segmentAlignSec(analysis(times), piece(0, 420))).toBe(4);
    expect(segmentAlignSec(analysis(times), piece(420, 720))).toBe(424);
    expect(segmentAlignSec(analysis([4, 5]), piece(100, 200))).toBe(104);
  });
});

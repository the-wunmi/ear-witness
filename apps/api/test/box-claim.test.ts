import { describe, expect, it } from 'vitest';
import { parseBoxClaim } from '../src/intake/box-claim';

describe('parseBoxClaim', () => {
  it('reads nothing from an empty or missing description', () => {
    const none = { place: null, unedited: false, time: null };
    expect(parseBoxClaim(undefined)).toEqual(none);
    expect(parseBoxClaim(null)).toEqual(none);
    expect(parseBoxClaim('   ')).toEqual(none);
  });

  it('reads a country by name, alias or ISO code', () => {
    expect(parseBoxClaim('Recorded in Germany').place).toBe('DE');
    expect(parseBoxClaim('recorded in the united states, I think').place).toBe('US');
    expect(parseBoxClaim('From London, UK').place).toBe('GB');
    expect(parseBoxClaim('Taken in England last week').place).toBe('GB');
    expect(parseBoxClaim('Türkiye').place).toBe('TR');
    expect(parseBoxClaim('turkey').place).toBe('TR');
    expect(parseBoxClaim('FR, unedited').place).toBe('FR');
    expect(parseBoxClaim('Osaka office').place).toBe('JP-W');
  });

  it('does not read everyday words as codes, unless labelled', () => {
    expect(parseBoxClaim('IT IS NO GOOD').place).toBeNull();
    expect(parseBoxClaim('a woman spoke').place).toBeNull();
    expect(parseBoxClaim('place: it').place).toBe('IT');
    expect(parseBoxClaim('country = NO').place).toBe('NO');
  });

  it('reads the word unedited and close forms', () => {
    expect(parseBoxClaim('Unedited, straight off the phone').unedited).toBe(true);
    expect(parseBoxClaim('one take').unedited).toBe(true);
    expect(parseBoxClaim('edited for length').unedited).toBe(false);
  });

  it('reads a window from two date-times', () => {
    expect(parseBoxClaim('between 2026-10-15T12:00Z and 2026-10-15T16:00Z').time).toEqual({
      from: '2026-10-15T12:00:00.000Z',
      to: '2026-10-15T16:00:00.000Z',
    });
    expect(parseBoxClaim('2026-10-15 14:00+02:00 to 2026-10-15 18:30+02:00').time).toEqual({
      from: '2026-10-15T12:00:00.000Z',
      to: '2026-10-15T16:30:00.000Z',
    });
  });

  it('reads a window from a date and two clock times, crossing midnight if needed', () => {
    expect(parseBoxClaim('2026-10-15 12:00-16:00 UTC').time).toEqual({
      from: '2026-10-15T12:00:00.000Z',
      to: '2026-10-15T16:00:00.000Z',
    });
    expect(parseBoxClaim('on 2026-10-15 from 23:00 to 01:00').time).toEqual({
      from: '2026-10-15T23:00:00.000Z',
      to: '2026-10-16T01:00:00.000Z',
    });
  });

  it('reads a bare date as that whole UTC day', () => {
    expect(parseBoxClaim('Recorded 2026-10-15 in Finland')).toEqual({
      place: 'FI',
      unedited: false,
      time: { from: '2026-10-15T00:00:00.000Z', to: '2026-10-16T00:00:00.000Z' },
    });
  });

  it('ignores what it cannot read, never throwing', () => {
    expect(parseBoxClaim('2026-13-45, somewhere nice ☀️').time).toBeNull();
    expect(parseBoxClaim('2026-02-30').time).toBeNull();
    expect(parseBoxClaim('at 12:00 sharp').time).toBeNull();
    expect(parseBoxClaim('x'.repeat(10_000))).toEqual({ place: null, unedited: false, time: null });
  });

  it('reads all three parts together', () => {
    expect(parseBoxClaim('Spain, unedited, 2026-10-15 09:00 to 10:00')).toEqual({
      place: 'ES',
      unedited: true,
      time: { from: '2026-10-15T09:00:00.000Z', to: '2026-10-15T10:00:00.000Z' },
    });
  });
});

describe('noteName', () => {
  it('names the answer after the recording and stays within 255 characters', async () => {
    const { noteName } = await import('../src/intake/box-intake.service.js');
    expect(noteName('interview.flac', '42')).toBe('interview.flac (42) - Ear Witness.txt');
    expect(Array.from(noteName('é'.repeat(300), '42')).length).toBe(255);
    expect(noteName('a.flac', '1')).not.toBe(noteName('a.flac', '2'));
  });
});

import { describe, expect, it } from 'vitest';
import {
  type CaseBrief,
  CLAIM_PLACES,
  checkClaim,
  claimPlace,
  CreateCaseUploadFields,
  windowText,
} from '../src/index.js';

const spliced: CaseBrief = {
  editsStatus: 'suspected_edits',
  cutsSec: [420],
  matchStatus: 'matched',
  matchReason: null,
  recordingStartUtc: '2026-10-15T13:20:00.000Z',
  matchArea: 'Great Britain',
  missingSec: 120,
  shiftsSec: [120],
};

const clean60: CaseBrief = {
  editsStatus: 'no_edits_found',
  cutsSec: [],
  matchStatus: 'no_reference',
  matchReason: 'no_reference_for_grid',
  recordingStartUtc: null,
  matchArea: null,
  missingSec: null,
  shiftsSec: [],
};

describe('claim places', () => {
  it('has unique codes and splits Japan by frequency', () => {
    const codes = CLAIM_PLACES.map((p) => p.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(claimPlace('JP-E')?.hz).toBe(50);
    expect(claimPlace('JP-W')?.hz).toBe(60);
    expect(claimPlace('UA')?.hz).toBe(50);
    expect(claimPlace('BR')?.hz).toBe(60);
    expect(claimPlace('JP')).toBeNull();
  });

  it('accepts only known places at intake', () => {
    expect(CreateCaseUploadFields.safeParse({ claimPlace: 'UA' }).success).toBe(true);
    expect(CreateCaseUploadFields.safeParse({ claimPlace: 'Kyiv' }).success).toBe(false);
  });
});

describe('checkClaim', () => {
  it('returns nothing when no claim was entered', () => {
    expect(checkClaim(null, 50, true, spliced)).toEqual([]);
    expect(checkClaim({ place: null, unedited: false, time: null }, 50, true, spliced)).toEqual([]);
  });

  it('contradicts a place on the other grid frequency', () => {
    const [place] = checkClaim({ place: 'UA', unedited: false, time: null }, 60, true, clean60);
    expect(place).toMatchObject({ part: 'place', verdict: 'contradicts' });
    expect(place!.reason).toBe(
      'Ukraine runs at 50 Hz; this recording carries 60 Hz hum. That points away from Ukraine but does not rule it out: 60 Hz equipment near the microphone, or playback through it, leaves the same hum.',
    );
  });

  it('checks each entered part on its own', () => {
    const parts = checkClaim(
      {
        place: 'GB',
        unedited: true,
        time: { from: '2026-10-15T12:00:00Z', to: '2026-10-15T15:00:00Z' },
      },
      50,
      true,
      spliced,
    );
    expect(parts.map((p) => [p.part, p.verdict])).toEqual([
      ['place', 'consistent'],
      ['unedited', 'contradicts'],
      ['time', 'consistent'],
    ]);
    expect(parts[1]!.reason).toContain('7:00');
  });

  it("can't tell the place when the grid frequency was set by hand", () => {
    const [place] = checkClaim(
      { place: 'GB', unedited: false, time: null },
      50,
      true,
      spliced,
      true,
    );
    expect(place).toMatchObject({ part: 'place', verdict: 'cant_tell' });
    expect(place!.reason).toContain('set by hand');
  });

  it('keeps the other causes of a break beside a contradicted unedited claim', () => {
    const [unedited] = checkClaim({ place: null, unedited: true, time: null }, 50, true, spliced);
    expect(unedited!.reason).toBe(
      'The hum breaks at 7:00. An edit, a pause in recording or a dropout would each do this, and so can a phone or internet call. The hum cannot say which.',
    );
  });

  it('writes a claimed window as plain English', () => {
    expect(windowText('2026-10-15T12:00:00Z', '2026-10-15T16:00:00Z')).toBe(
      '12:00 and 16:00 UTC on 15 Oct 2026',
    );
    expect(windowText('2026-10-15T23:00:00Z', '2026-10-16T01:30:00Z', 'to')).toBe(
      '15 Oct 2026, 23:00 UTC to 16 Oct 2026, 01:30 UTC',
    );
  });

  it("can't tell without hum, and says why", () => {
    const parts = checkClaim({ place: 'DE', unedited: true, time: null }, null, false, null);
    expect(parts.every((p) => p.verdict === 'cant_tell')).toBe(true);
  });

  it("can't tell the time when there is no record for the grid", () => {
    const [time] = checkClaim(
      {
        place: null,
        unedited: false,
        time: { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' },
      },
      60,
      true,
      clean60,
    );
    expect(time).toMatchObject({ verdict: 'cant_tell' });
    expect(time!.reason).toContain('60 Hz');
  });
});

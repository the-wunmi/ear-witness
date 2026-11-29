import { z } from 'zod';
import { type GridHz, TimeRange } from './common.js';
import { type AnalyzeResult, EditsStatus, MatchReason, MatchStatus } from './engine.js';
import { clipAlignSec, segmentAlignSec, utcAtOffset } from './timing.js';

/**
 * Nominal mains frequency by country, for checking a claimed place against the detected grid.
 * Japan is split between a 50 Hz east and a 60 Hz west, so it appears twice. Countries whose
 * networks mix both frequencies are left out rather than guessed. `area` names the synchronous
 * area only where Ear Witness holds, or plans to hold, a reference for it.
 */
export interface ClaimPlaceInfo {
  code: string;
  name: string;
  hz: GridHz;
  area?: string;
}

const P = (code: string, name: string, hz: GridHz, area?: string): ClaimPlaceInfo =>
  area ? { code, name, hz, area } : { code, name, hz };

export const CLAIM_PLACES: readonly ClaimPlaceInfo[] = [
  P('AF', 'Afghanistan', 50),
  P('AL', 'Albania', 50),
  P('DZ', 'Algeria', 50),
  P('AO', 'Angola', 50),
  P('AR', 'Argentina', 50),
  P('AM', 'Armenia', 50),
  P('AU', 'Australia', 50),
  P('AT', 'Austria', 50),
  P('AZ', 'Azerbaijan', 50),
  P('BS', 'Bahamas', 60),
  P('BH', 'Bahrain', 50),
  P('BD', 'Bangladesh', 50),
  P('BY', 'Belarus', 50),
  P('BE', 'Belgium', 50),
  P('BZ', 'Belize', 60),
  P('BO', 'Bolivia', 50),
  P('BA', 'Bosnia and Herzegovina', 50),
  P('BW', 'Botswana', 50),
  P('BR', 'Brazil', 60),
  P('BG', 'Bulgaria', 50),
  P('KH', 'Cambodia', 50),
  P('CM', 'Cameroon', 50),
  P('CA', 'Canada', 60),
  P('CL', 'Chile', 50),
  P('CN', 'China', 50),
  P('CO', 'Colombia', 60),
  P('CD', 'Congo (DRC)', 50),
  P('CR', 'Costa Rica', 60),
  P('HR', 'Croatia', 50),
  P('CU', 'Cuba', 60),
  P('CY', 'Cyprus', 50),
  P('CZ', 'Czechia', 50),
  P('DO', 'Dominican Republic', 60),
  P('EC', 'Ecuador', 60),
  P('EG', 'Egypt', 50),
  P('SV', 'El Salvador', 60),
  P('EE', 'Estonia', 50),
  P('ET', 'Ethiopia', 50),
  P('FI', 'Finland', 50, 'Nordic'),
  P('FR', 'France', 50),
  P('GE', 'Georgia', 50),
  P('DE', 'Germany', 50),
  P('GH', 'Ghana', 50),
  P('GR', 'Greece', 50),
  P('GT', 'Guatemala', 60),
  P('HT', 'Haiti', 60),
  P('HN', 'Honduras', 60),
  P('HK', 'Hong Kong', 50),
  P('HU', 'Hungary', 50),
  P('IS', 'Iceland', 50),
  P('IN', 'India', 50),
  P('ID', 'Indonesia', 50),
  P('IR', 'Iran', 50),
  P('IQ', 'Iraq', 50),
  P('IE', 'Ireland', 50),
  P('IL', 'Israel', 50),
  P('IT', 'Italy', 50),
  P('JM', 'Jamaica', 50),
  P('JP-E', 'Japan, east (Tokyo, Tohoku, Hokkaido)', 50),
  P('JP-W', 'Japan, west (Osaka, Nagoya, Kyushu)', 60),
  P('JO', 'Jordan', 50),
  P('KZ', 'Kazakhstan', 50),
  P('KE', 'Kenya', 50),
  P('KW', 'Kuwait', 50),
  P('KG', 'Kyrgyzstan', 50),
  P('LV', 'Latvia', 50),
  P('LB', 'Lebanon', 50),
  P('LY', 'Libya', 50),
  P('LT', 'Lithuania', 50),
  P('LU', 'Luxembourg', 50),
  P('MG', 'Madagascar', 50),
  P('MY', 'Malaysia', 50),
  P('ML', 'Mali', 50),
  P('MT', 'Malta', 50),
  P('MX', 'Mexico', 60),
  P('MD', 'Moldova', 50),
  P('MN', 'Mongolia', 50),
  P('ME', 'Montenegro', 50),
  P('MA', 'Morocco', 50),
  P('MZ', 'Mozambique', 50),
  P('MM', 'Myanmar', 50),
  P('NP', 'Nepal', 50),
  P('NL', 'Netherlands', 50),
  P('NZ', 'New Zealand', 50),
  P('NI', 'Nicaragua', 60),
  P('NE', 'Niger', 50),
  P('NG', 'Nigeria', 50),
  P('MK', 'North Macedonia', 50),
  P('NO', 'Norway', 50, 'Nordic'),
  P('OM', 'Oman', 50),
  P('PK', 'Pakistan', 50),
  P('PS', 'Palestine', 50),
  P('PA', 'Panama', 60),
  P('PY', 'Paraguay', 50),
  P('PE', 'Peru', 60),
  P('PH', 'Philippines', 60),
  P('PL', 'Poland', 50),
  P('PT', 'Portugal', 50),
  P('PR', 'Puerto Rico', 60),
  P('QA', 'Qatar', 50),
  P('RO', 'Romania', 50),
  P('RU', 'Russia', 50),
  P('RW', 'Rwanda', 50),
  P('SA', 'Saudi Arabia', 60),
  P('SN', 'Senegal', 50),
  P('RS', 'Serbia', 50),
  P('SG', 'Singapore', 50),
  P('SK', 'Slovakia', 50),
  P('SI', 'Slovenia', 50),
  P('SO', 'Somalia', 50),
  P('ZA', 'South Africa', 50),
  P('KR', 'South Korea', 60),
  P('SS', 'South Sudan', 50),
  P('ES', 'Spain', 50),
  P('LK', 'Sri Lanka', 50),
  P('SD', 'Sudan', 50),
  P('SE', 'Sweden', 50, 'Nordic'),
  P('CH', 'Switzerland', 50),
  P('SY', 'Syria', 50),
  P('TW', 'Taiwan', 60),
  P('TJ', 'Tajikistan', 50),
  P('TZ', 'Tanzania', 50),
  P('TH', 'Thailand', 50),
  P('TT', 'Trinidad and Tobago', 60),
  P('TN', 'Tunisia', 50),
  P('TR', 'Türkiye', 50),
  P('TM', 'Turkmenistan', 50),
  P('UG', 'Uganda', 50),
  P('UA', 'Ukraine', 50),
  P('AE', 'United Arab Emirates', 50),
  P('GB', 'United Kingdom (Great Britain)', 50, 'Great Britain'),
  P('US', 'United States', 60),
  P('UY', 'Uruguay', 50),
  P('UZ', 'Uzbekistan', 50),
  P('VE', 'Venezuela', 60),
  P('VN', 'Vietnam', 50),
  P('YE', 'Yemen', 50),
  P('ZM', 'Zambia', 50),
  P('ZW', 'Zimbabwe', 50),
];

const BY_CODE = new Map(CLAIM_PLACES.map((p) => [p.code, p]));

export function claimPlace(code: string | null | undefined): ClaimPlaceInfo | null {
  return code ? (BY_CODE.get(code) ?? null) : null;
}

/** Where each mains frequency is used, in one sentence each; the only copy of this text. */
export const GRID_REGIONS: Record<GridHz, string> = {
  50: 'most of Europe, Africa, Asia and Oceania, eastern Japan, and Argentina, Chile, Bolivia, Paraguay and Uruguay',
  60: 'the United States, Canada, Mexico, Central America, much of the Caribbean, Brazil, Colombia, Venezuela, Ecuador, Peru, South Korea, Taiwan, the Philippines, Saudi Arabia and western Japan',
};

export const ClaimPlaceCode = z
  .string()
  .refine((v) => BY_CODE.has(v), { message: 'Unknown place' });

/** What the person opening the case says the recording is. Every part is optional. */
export const Claim = z.object({
  place: ClaimPlaceCode.nullable(),
  /** The recording was presented as one continuous, unedited take. */
  unedited: z.boolean(),
  /** The claimed time window; the same window bounds the time search. */
  time: TimeRange.nullable(),
});
export type Claim = z.infer<typeof Claim>;

export function claimEntered(c: Claim | null | undefined): c is Claim {
  return !!c && (c.place !== null || c.unedited || c.time !== null);
}

/** The findings a claim is checked against, condensed from an analysis. */
export const CaseBrief = z.object({
  editsStatus: EditsStatus,
  cutsSec: z.array(z.number().min(0)),
  matchStatus: MatchStatus,
  matchReason: MatchReason.nullable(),
  /** UTC of the recording's first instant under the best placement; null unless matched. */
  recordingStartUtc: z.string().nullable(),
  /** Source and area of that placement. */
  matchArea: z.string().nullable(),
  /** Sum of positive gaps between matched pieces, in seconds; null when not measured. */
  missingSec: z.number().nullable(),
  /**
   * Shift at each join between matched pieces against continuous playback, in seconds: positive
   * where material is missing, negative where the next piece lands earlier on the grid record
   * (repeated or out of order). Empty when the recording was not timed piece by piece.
   */
  shiftsSec: z.array(z.number()).default([]),
});
export type CaseBrief = z.infer<typeof CaseBrief>;

export function briefOf(a: AnalyzeResult): CaseBrief {
  const m = a.match;
  const cutsSec = a.edits.discontinuities.map((d) => d.timeSec);
  const matchedPieces = m.segments.filter((g) => g.status === 'matched' && g.candidate);
  let recordingStartUtc: string | null = null;
  let matchArea: string | null = null;
  let status: MatchStatus = m.status;
  let reason: MatchReason | null = m.reason;
  const firstPiece = matchedPieces[0];
  if (firstPiece?.candidate) {
    recordingStartUtc = utcAtOffset(
      firstPiece.candidate.startUtc,
      segmentAlignSec(a, firstPiece),
      0,
    );
    matchArea = firstPiece.candidate.area;
    status = 'matched';
    reason = null;
  } else if (m.status === 'matched' && m.candidates[0]) {
    recordingStartUtc = utcAtOffset(m.candidates[0].startUtc, clipAlignSec(a), 0);
    matchArea = m.candidates[0].area;
  }
  const shifts = matchedPieces.map((g) => g.shiftSec).filter((s): s is number => s !== null);
  const missingSec = shifts.length ? shifts.filter((s) => s > 0).reduce((x, y) => x + y, 0) : null;
  return {
    editsStatus: a.edits.status,
    cutsSec,
    matchStatus: status,
    matchReason: reason,
    recordingStartUtc,
    matchArea,
    missingSec,
    shiftsSec: shifts,
  };
}

export type ClaimVerdict = 'consistent' | 'contradicts' | 'cant_tell';

export interface ClaimPart {
  part: 'place' | 'unedited' | 'time';
  verdict: ClaimVerdict;
  reason: string;
}

function clock(sec: number): string {
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function whole(iso: string): Date {
  return new Date(Math.round(Date.parse(iso) / 1000) * 1000);
}

/** "15 Oct 2026". */
function dayOf(iso: string): string {
  const d = whole(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "13:20:00", or "13:20" on the minute. */
function hms(iso: string): string {
  const t = whole(iso).toISOString().slice(11, 19);
  return t.endsWith(':00') ? t.slice(0, 5) : t;
}

function utcShort(iso: string): string {
  return `${dayOf(iso)}, ${whole(iso).toISOString().slice(11, 19)} UTC`;
}

/** "12:00 and 16:00 UTC on 15 Oct 2026", or across days with a date on each end. */
export function windowText(fromIso: string, toIso: string, joiner = 'and'): string {
  return dayOf(fromIso) === dayOf(toIso)
    ? `${hms(fromIso)} ${joiner} ${hms(toIso)} UTC on ${dayOf(fromIso)}`
    : `${dayOf(fromIso)}, ${hms(fromIso)} UTC ${joiner} ${dayOf(toIso)}, ${hms(toIso)} UTC`;
}

/** "Great Britain" for "United Kingdom (Great Britain)". */
export function shortPlaceName(p: ClaimPlaceInfo): string {
  return /\(([^)]+)\)/.exec(p.name)?.[1] ?? p.name;
}

/** The usual causes of a break, said once wherever a claim of one continuous take meets one. */
const BREAK_CAUSES =
  'An edit, a pause in recording or a dropout would each do this, and so can a phone or internet call. The hum cannot say which.';

/**
 * Checks each part of a claim the user entered against the findings. Parts that were not
 * entered are not returned; nothing is inferred from the case title. When the grid frequency was
 * set by hand rather than detected, the place cannot be checked, since the frequency came from
 * the person asking.
 */
export function checkClaim(
  claim: Claim | null | undefined,
  gridHz: GridHz | null,
  enfDetected: boolean | null,
  brief: CaseBrief | null,
  gridSetByHand = false,
): ClaimPart[] {
  if (!claimEntered(claim)) return [];
  const parts: ClaimPart[] = [];
  const noHum = enfDetected === false || !brief;
  const place = claimPlace(claim.place);
  if (place) {
    const name = shortPlaceName(place);
    if (gridHz === null) {
      parts.push({
        part: 'place',
        verdict: 'cant_tell',
        reason: `No grid frequency could be named from the hum, so it cannot be compared with ${name}’s ${place.hz} Hz grid.`,
      });
    } else if (gridSetByHand) {
      parts.push({
        part: 'place',
        verdict: 'cant_tell',
        reason: `The grid frequency was set by hand to ${gridHz} Hz, so the hum was not tested against ${name}’s ${place.hz} Hz grid.`,
      });
    } else if (gridHz !== place.hz) {
      parts.push({
        part: 'place',
        verdict: 'contradicts',
        reason: `${name} runs at ${place.hz} Hz; this recording carries ${gridHz} Hz hum. That points away from ${name} but does not rule it out: ${gridHz} Hz equipment near the microphone, or playback through it, leaves the same hum.`,
      });
    } else {
      parts.push({
        part: 'place',
        verdict: 'consistent',
        reason: `${name} runs at ${place.hz} Hz, as does this hum. That does not prove the place: any country on a ${place.hz} Hz grid, or ${place.hz} Hz equipment nearby, gives the same hum.`,
      });
    }
  }
  if (claim.unedited) {
    if (noHum || brief.editsStatus === 'not_assessed') {
      parts.push({
        part: 'unedited',
        verdict: 'cant_tell',
        reason: 'Without a hum trace there is nothing to check for breaks.',
      });
    } else if (brief.editsStatus === 'suspected_edits') {
      const at = brief.cutsSec.map(clock);
      parts.push({
        part: 'unedited',
        verdict: 'contradicts',
        reason:
          at.length === 1
            ? `The hum breaks at ${at[0]}. ${BREAK_CAUSES}`
            : `The hum breaks ${at.length} times, first at ${at[0]}. ${BREAK_CAUSES}`,
      });
    } else {
      parts.push({
        part: 'unedited',
        verdict: 'consistent',
        reason:
          'No break in the hum was found. A cut can still be missed if it keeps the hum in step or falls in a stretch too faint to read.',
      });
    }
  }
  if (claim.time) {
    if (noHum) {
      parts.push({
        part: 'time',
        verdict: 'cant_tell',
        reason: 'There is no hum to time.',
      });
    } else if (brief.matchStatus === 'matched' && brief.recordingStartUtc) {
      parts.push({
        part: 'time',
        verdict: 'consistent',
        reason: `Inside the claimed window, the hum best matches the ${brief.matchArea ? `${brief.matchArea} ` : ''}grid record from ${utcShort(brief.recordingStartUtc)}. That is a best fit, not proof. Times outside the window were not searched, so a match elsewhere is not ruled out.`,
      });
    } else if (brief.matchReason === 'no_reference_for_grid') {
      parts.push({
        part: 'time',
        verdict: 'cant_tell',
        reason:
          gridHz === null
            ? 'Ear Witness holds no grid record to compare with.'
            : `Ear Witness holds no ${gridHz} Hz grid record to compare with.`,
      });
    } else if (brief.matchReason === 'no_reference_in_range') {
      parts.push({
        part: 'time',
        verdict: 'cant_tell',
        reason: `No time could be searched. Either Ear Witness holds no grid record for ${windowText(claim.time.from, claim.time.to, 'to')}, or the window is shorter than the recording.`,
      });
    } else {
      parts.push({
        part: 'time',
        verdict: 'cant_tell',
        reason: `Between ${windowText(claim.time.from, claim.time.to)}, nothing in the grid record matched well enough. That does not show it was recorded at another time: the recording may come from another grid, and faint, short or processed hum often fails to match.`,
      });
    }
  }
  return parts;
}

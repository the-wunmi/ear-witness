import { CLAIM_PLACES, type TimeRange } from '@ear-witness/contracts';

export interface BoxClaim {
  place: string | null;
  unedited: boolean;
  time: TimeRange | null;
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Other names people write for places in CLAIM_PLACES. */
const ALIASES: Record<string, string> = {
  uk: 'GB',
  'united kingdom': 'GB',
  britain: 'GB',
  'great britain': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  usa: 'US',
  'u.s.': 'US',
  'u.s.a.': 'US',
  'united states of america': 'US',
  turkey: 'TR',
  holland: 'NL',
  'the netherlands': 'NL',
  'czech republic': 'CZ',
  korea: 'KR',
  'republic of korea': 'KR',
  uae: 'AE',
  emirates: 'AE',
  drc: 'CD',
  congo: 'CD',
  'ivory coast': 'CI',
  tokyo: 'JP-E',
  osaka: 'JP-W',
};

/** Names and aliases, longest first so "united states of america" wins over "america". */
const NAMES: Array<[string, string]> = (() => {
  const codes = new Set(CLAIM_PLACES.map((p) => p.code));
  const out = new Map<string, string>();
  for (const p of CLAIM_PLACES) {
    out.set(fold(p.name), p.code);
    // "United Kingdom (Great Britain)" also as "united kingdom"; "Japan, east (...)" as "japan, east".
    const bare = fold(p.name.replace(/\s*\([^)]*\)/, ''));
    if (!out.has(bare)) out.set(bare, p.code);
  }
  for (const [alias, code] of Object.entries(ALIASES)) if (codes.has(code)) out.set(alias, code);
  return [...out.entries()].sort((a, b) => b[0].length - a[0].length);
})();

const CODES = new Set(CLAIM_PLACES.map((p) => p.code));

/**
 * Two-letter codes that are also everyday English words. Written bare they are read as words;
 * after "place:" or "country:" they count as codes.
 */
const WORDLIKE = new Set(['AM', 'AT', 'BE', 'BY', 'GO', 'IN', 'IS', 'IT', 'ME', 'NO', 'TO']);

function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findPlace(text: string): string | null {
  const labelled = /\b(?:place|country|where|location)\s*[:=]\s*([A-Za-z]{2}(?:-[EW])?)\b/i.exec(
    text,
  );
  if (labelled && CODES.has(labelled[1]!.toUpperCase())) return labelled[1]!.toUpperCase();
  const folded = fold(text);
  for (const [name, code] of NAMES) {
    if (new RegExp(`(^|[^a-z])${escape(name)}($|[^a-z])`).test(folded)) return code;
  }
  for (const m of text.matchAll(/(?<![A-Za-z])([A-Z]{2})(?![A-Za-z])/g)) {
    const code = m[1]!;
    if (CODES.has(code) && !WORDLIKE.has(code)) return code;
  }
  return null;
}

const DATE = String.raw`(\d{4})-(\d{2})-(\d{2})`;
const CLOCK = String.raw`(\d{1,2}):(\d{2})(?::(\d{2}))?`;
const ZONE = String.raw`(Z|UTC|GMT|[+-]\d{2}:?\d{2})?`;

/** "+01:00" / "+0100" / "Z" / "UTC" → minutes east of UTC. */
function zoneMinutes(z: string | undefined): number {
  if (!z || /^(z|utc|gmt)$/i.test(z)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(z)!;
  const v = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -v : v;
}

function instant(
  y: string,
  mo: string,
  d: string,
  h: string,
  mi: string,
  s: string | undefined,
  z: string | undefined,
): number | null {
  const [Y, M, D, H, N, S] = [y, mo, d, h, mi, s ?? '0'].map(Number) as number[];
  if (M! < 1 || M! > 12 || D! < 1 || D! > 31 || H! > 24 || N! > 59 || S! > 59) return null;
  const t = Date.UTC(Y!, M! - 1, D!, H!, N!, S!) - zoneMinutes(z) * 60_000;
  const back = new Date(Date.UTC(Y!, M! - 1, D!));
  return back.getUTCDate() === D && Number.isFinite(t) ? t : null;
}

/**
 * A time window, read in this order: two full date-times ("2026-10-15T12:00Z to
 * 2026-10-15T16:00Z"); one date with two clock times ("2026-10-15 12:00-16:00 UTC"); one date
 * alone (that whole UTC day). Times with no zone are UTC. Anything else gives no window.
 */
function findTime(text: string): TimeRange | null {
  const full = new RegExp(`${DATE}[T ]${CLOCK}\\s*${ZONE}`, 'gi');
  const stamps: number[] = [];
  for (const m of text.matchAll(full)) {
    const t = instant(m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6], m[7]);
    if (t !== null) stamps.push(t);
  }
  if (stamps.length >= 2) return range(stamps[0]!, stamps[1]!);

  const dated = new RegExp(`${DATE}`).exec(text);
  if (!dated) return null;
  const rest = text.slice(dated.index + dated[0].length).replace(/^T/, ' ');
  const clocks = [...rest.matchAll(new RegExp(`(?<![\\d:])${CLOCK}`, 'g'))].slice(0, 2);
  const zone = /\b(UTC|GMT)\b|(?<=\d)(Z)\b|(?<=\s)([+-]\d{2}:?\d{2})\b/i.exec(rest);
  const z = zone ? (zone[1] ?? zone[2] ?? zone[3]) : undefined;
  if (clocks.length === 2) {
    const [a, b] = clocks as [RegExpMatchArray, RegExpMatchArray];
    const from = instant(dated[1]!, dated[2]!, dated[3]!, a[1]!, a[2]!, a[3], z);
    let to = instant(dated[1]!, dated[2]!, dated[3]!, b[1]!, b[2]!, b[3], z);
    // "23:00-01:00" runs past midnight into the next day.
    if (from !== null && to !== null && to <= from) to += 86_400_000;
    return from !== null && to !== null ? range(from, to) : null;
  }
  if (clocks.length === 0) {
    const day = instant(dated[1]!, dated[2]!, dated[3]!, '0', '0', undefined, undefined);
    return day === null ? null : range(day, day + 86_400_000);
  }
  return null;
}

function range(a: number, b: number): TimeRange | null {
  if (a === b) return null;
  const [from, to] = a < b ? [a, b] : [b, a];
  return { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
}

/**
 * Reads a claim from a Box file's description. Forgiving: a place (a country the app knows, by
 * name or ISO code), the word "unedited", and a time window. Text it does not understand is
 * ignored, never an error.
 */
export function parseBoxClaim(description: string | null | undefined): BoxClaim {
  const text = (description ?? '').slice(0, 2000);
  if (!text.trim()) return { place: null, unedited: false, time: null };
  return {
    place: findPlace(text),
    unedited: /\bunedited\b|\bnot edited\b|\bone take\b|\bsingle take\b/i.test(text),
    time: findTime(text),
  };
}

const nf = (digits: number) =>
  new Intl.NumberFormat('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const MINUS = '−';

/** Magnitude with a true minus sign; a value that rounds to zero carries no sign. */
function signed(value: number, digits: number, plus = false): string {
  const text = nf(digits).format(Math.abs(value));
  const zero = Number(text.replace(/,/g, '')) === 0;
  if (value < 0 && !zero) return `${MINUS}${text}`;
  return plus && !zero ? `+${text}` : text;
}

export function fmtNum(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return signed(n, digits);
}

export function fmtInt(n: number): string {
  return nf(0).format(n);
}

export function fmtHz(hz: number | null | undefined, digits = 3): string {
  return hz === null || hz === undefined ? '—' : `${nf(digits).format(hz)} Hz`;
}

/** Frequency differences in millihertz, signed: "+0.4 mHz". */
export function fmtMilliHz(hz: number | null | undefined, digits = 1, plus = false): string {
  if (hz === null || hz === undefined) return '—';
  return `${signed(hz * 1000, digits, plus)} mHz`;
}

export function fmtDb(db: number | null | undefined): string {
  return db === null || db === undefined ? '—' : `${fmtNum(db, 1)} dB`;
}

export const fmtR = (r: number, digits = 3) => fmtNum(r, digits);
export const fmtZ = (z: number) => fmtNum(z, 1);

export function fmtDegrees(rad: number): string {
  return `${Math.round((rad * 180) / Math.PI)}°`;
}

/** Offset into the recording: "7:00", "1:02:05", or "7:00.4" with tenths. */
export function fmtClock(sec: number, withTenths = false): string {
  const neg = sec < 0;
  const total = withTenths ? Math.round(Math.abs(sec) * 10) / 10 : Math.round(Math.abs(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const rest = total - h * 3600 - m * 60;
  const secStr = withTenths ? rest.toFixed(1).padStart(4, '0') : String(rest).padStart(2, '0');
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${secStr}` : `${m}:${secStr}`;
  return neg ? `${MINUS}${body}` : body;
}

/**
 * A length of time in prose, never written like a clock and never zero-padded: "45 s", "2 min",
 * "2 min 3 s", "1 h 2 min". Offsets into a recording use fmtIn, and wall-clock times fmtTime, so
 * the three never look alike.
 */
export function fmtLength(sec: number): string {
  const total = Math.round(Math.abs(sec));
  const sign = sec < 0 && total > 0 ? MINUS : '';
  if (total < 60) return `${sign}${total}\u00a0s`;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${sign}${h}\u00a0h${m ? `\u00a0${m}\u00a0min` : ''}`;
  return `${sign}${m}\u00a0min${s ? `\u00a0${s}\u00a0s` : ''}`;
}

/** A plus-or-minus closed up with thin no-break spaces: " ± 2 s" reads as one value. */
export const PM = '\u202f±\u202f';

/** "2 min ± 2 s". */
export function fmtPlusMinus(value: string, sec: number): string {
  return `${value}${PM}${fmtNum(sec, 0)}\u00a0s`;
}

/** An offset into the recording, marked as one: "7:00 in". */
export function fmtIn(sec: number): string {
  return `${fmtClock(sec)}\u00a0in`;
}

/** Signed duration in m:ss: "+2:00". */
export function fmtShift(sec: number): string {
  return `${sec < 0 ? MINUS : '+'}${fmtClock(Math.abs(sec))}`;
}

function rounded(iso: string): Date | null {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(Math.round(t / 1000) * 1000);
}

/** "13:20:00 UTC" */
export function fmtTime(iso: string, seconds = true): string {
  const d = rounded(iso);
  if (!d) return iso;
  return `${d.toISOString().slice(11, seconds ? 19 : 16)} UTC`;
}

/** "13:20 UTC": rounded to the nearest minute, for a best-fit time read at a glance. */
export function fmtMinute(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return `${new Date(Math.round(ms / 60_000) * 60_000).toISOString().slice(11, 16)} UTC`;
}

/** "about a third of a cycle": a jump out of step in words, so 133° means something. */
export function cycleWords(rad: number): string {
  const f = Math.abs(rad) / (2 * Math.PI);
  if (f < 0.15) return 'a small part of a cycle';
  if (f < 0.29) return 'about a quarter of a cycle';
  if (f < 0.42) return 'about a third of a cycle';
  return 'about half a cycle';
}

/** "13:20:00", without the zone, for axis labels and table cells under a UTC caption. */
export function fmtTimeBare(iso: string | number, seconds = true): string {
  const d = typeof iso === 'number' ? new Date(Math.round(iso / 1000) * 1000) : rounded(iso);
  if (!d) return String(iso);
  return d.toISOString().slice(11, seconds ? 19 : 16);
}

/** "15 Oct 2026" */
export function fmtDate(iso: string): string {
  const d = rounded(iso);
  if (!d) return iso;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** "15 Oct 2026, 13:20 UTC" */
export function fmtDateTime(iso: string, seconds = false): string {
  return `${fmtDate(iso)}, ${fmtTime(iso, seconds)}`;
}

/** To the second, in the one human form used everywhere: "15 Oct 2026, 13:20:00 UTC". */
export function fmtUtc(iso: string): string {
  return rounded(iso) ? fmtDateTime(iso, true) : iso;
}

/** "29 Nov 2026, 01:48 UTC to 01:49 UTC", or one time when both fall in the same minute. */
export function fmtSpan(fromIso: string, toIso: string): string {
  const a = fmtDateTime(fromIso);
  const b = fmtDateTime(toIso);
  if (a === b) return a;
  return sameUtcDay(fromIso, toIso) ? `${a} to ${fmtTime(toIso, false)}` : `${a} to ${b}`;
}

export function sameUtcDay(a: string, b: string): boolean {
  return new Date(a).toISOString().slice(0, 10) === new Date(b).toISOString().slice(0, 10);
}

export function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  return fmtLength(sec);
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${nf(1).format(ms / 1000)} s`;
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${i === 0 ? v : nf(v < 10 ? 1 : 0).format(v)} ${units[i]}`;
}

/** Reads "2026-10-15 12:00" (or with a T, or seconds) as UTC wall time; null if it is not one. */
export function utcInputToIso(value: string): string | null {
  const m =
    /^\s*(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(value) ??
    /^\s*(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})()\s*$/.exec(value);
  if (!m) return null;
  const [, y, mo, da, h, mi, se] = m;
  const ms = Date.UTC(+y!, +mo! - 1, +da!, +h!, +mi!, se ? +se : 0);
  const d = new Date(ms);
  if (d.getUTCMonth() !== +mo! - 1 || d.getUTCDate() !== +da! || +h! > 23 || +mi! > 59) return null;
  return d.toISOString();
}

/** Twelve typed digits, as a phone's number pad allows, shown back in the written form. */
export function tidyUtcInput(value: string): string {
  const m = /^\s*(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})\s*$/.exec(value);
  return m && utcInputToIso(value) ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : value;
}

export function addSecondsIso(iso: string, sec: number): string {
  return new Date(Date.parse(iso) + sec * 1000).toISOString();
}

/** Display form of a case slug; the full slug stays in Method and the print header. */
export function shortSlug(slug: string): string {
  return slug.slice(0, 8);
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
}

/** Joins numbers to their units with no-break spaces, so "50 Hz" never splits across lines. */
export function keepUnits(text: string): string {
  return text
    .replace(
      /(\d) (Hz|mHz|dB|UTC|MB|KB|GB|min\b|s\b|in\b|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/g,
      '$1\u00a0$2',
    )
    .replace(/\b([Pp]ieces?|z|r|break) (?=[\d−])/g, '$1\u00a0');
}

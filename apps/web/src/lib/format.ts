const nf = (digits: number) =>
  new Intl.NumberFormat('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function fmtHz(hz: number | null | undefined, digits = 3): string {
  return hz === null || hz === undefined ? '—' : `${nf(digits).format(hz)} Hz`;
}

export function fmtMilliHz(hz: number | null | undefined): string {
  return hz === null || hz === undefined ? '—' : `${nf(1).format(hz * 1000)} mHz`;
}

export function fmtDb(db: number | null | undefined): string {
  return db === null || db === undefined ? '—' : `${nf(1).format(db)} dB`;
}

export function fmtPct(p: number | null | undefined, digits = 0): string {
  return p === null || p === undefined ? '—' : `${nf(digits).format(p * 100)}%`;
}

export function fmtNum(n: number | null | undefined, digits = 2): string {
  return n === null || n === undefined ? '—' : nf(digits).format(n);
}

/** Clip offset like 1:02:05.0 or 4:07.5 */
export function fmtClock(sec: number, withTenths = false): string {
  const neg = sec < 0;
  const s = Math.abs(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  const secStr = withTenths
    ? rest.toFixed(1).padStart(4, '0')
    : String(Math.floor(rest)).padStart(2, '0');
  const body = h > 0 ? `${h}:${String(m).padStart(2, '0')}:${secStr}` : `${m}:${secStr}`;
  return neg ? `-${body}` : body;
}

export function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return '—';
  if (sec < 60) return `${nf(1).format(sec)} s`;
  return fmtClock(sec);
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
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : nf(v < 10 ? 1 : 0).format(v)} ${units[i]}`;
}

/** UTC timestamp as "2026-11-28 14:03:07 UTC". */
export function fmtUtc(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const rounded = new Date(Math.round(d.getTime() / 1000) * 1000);
  return `${rounded.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export function fmtUtcDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 10);
}

export function fmtRelative(iso: string, now = Date.now()): string {
  const diff = (now - Date.parse(iso)) / 1000;
  if (!Number.isFinite(diff)) return iso;
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  const abs = Math.abs(diff);
  if (abs < 45) return 'just now';
  if (abs < 3600) return rtf.format(-Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(-Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(-Math.round(diff / 86400), 'day');
  return fmtUtcDate(iso);
}

/** Converts a value from <input type="datetime-local"> (local wall time) to ISO-8601 UTC. */
export function localInputToIso(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function addSecondsIso(iso: string, sec: number): string {
  return new Date(Date.parse(iso) + sec * 1000).toISOString();
}

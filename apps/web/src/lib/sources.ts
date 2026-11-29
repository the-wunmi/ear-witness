import type { ReferencesResponse } from '@ear-witness/contracts';
import { fmtDate } from './format';

/** Who publishes each grid record Ear Witness can hold, as checked against the live services. */
export const GRID_PUBLISHERS: Record<
  string,
  {
    publisher: string;
    short: string;
    resolution: string;
    lag: string;
    licence: string;
    url: string;
  }
> = {
  gb_neso: {
    publisher: 'National Energy System Operator (NESO)',
    short: 'NESO',
    resolution: '1 s',
    lag: '1 to 6 weeks after the month ends',
    licence: 'NESO Open Data Licence',
    url: 'https://www.neso.energy/data-portal/system-frequency-data',
  },
  fingrid: {
    publisher: 'Fingrid Oyj',
    short: 'Fingrid',
    resolution: '0.1 s, averaged to 1 s',
    lag: '2 to 7 weeks after the month ends',
    licence: 'CC BY 4.0',
    url: 'https://data.fingrid.fi/en/datasets/339',
  },
};

/** "15 Oct 2026 only", "1 Aug to 31 Oct 2026" or "1 Dec 2025 to 31 Jan 2026": the days held. */
export function spanHeld(s: ReferencesResponse['sources'][number]): string | null {
  if (s.days === 0 || !s.coverageStartUtc || !s.coverageEndUtc) return null;
  const first = fmtDate(s.coverageStartUtc);
  const last = fmtDate(new Date(Date.parse(s.coverageEndUtc) - 1000).toISOString());
  if (s.days === 1) return `${first} only`;
  const year = (d: string) => d.slice(-4);
  return year(first) === year(last) ? `${first.slice(0, -5)} to ${last}` : `${first} to ${last}`;
}

/** "15 Oct 2026" or "3 days, 1 Oct 2026 to 3 Oct 2026". */
export function daysHeld(s: ReferencesResponse['sources'][number]): string | null {
  if (s.days === 0 || !s.coverageStartUtc || !s.coverageEndUtc) return null;
  const last = new Date(Date.parse(s.coverageEndUtc) - 1000).toISOString();
  return s.days === 1
    ? fmtDate(s.coverageStartUtc)
    : `${s.days} days, ${fmtDate(s.coverageStartUtc)} to ${fmtDate(last)}`;
}

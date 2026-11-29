# Grid frequency reference sources

`gridrefs` keeps public grid-frequency archives on the Sprite's disk so that time matching runs
offline. Every source is normalized to the shared format in `packages/contracts/src/refs.ts`:
one file per UTC day holding 86400 little-endian float32 values in Hz (the mean of all upstream
samples inside each UTC second, NaN where there are none), plus an atomically replaced
`index.json` for each source.

Facts below were checked against the live services on 2026-11-29 by downloading real files.

| id | Area (nominal) | Upstream resolution | Time base | Typical lag | Licence |
|----|----------------|--------------------|-----------|-------------|---------|
| `gb_neso` | Great Britain (50 Hz) | 1 s | GMT/UTC | 1 to 6 weeks after month end | NESO Open Data Licence |
| `fingrid` | Nordic: FI, SE, NO, DK-east (50 Hz) | 10 Hz (0.1 s) | Finnish local time (UTC+2 / UTC+3) | 2 to 7 weeks after month end | CC BY 4.0 |

## `gb_neso`: NESO historic system frequency

- Page: https://www.neso.energy/data-portal/system-frequency-data
- Catalogue (CKAN, no key): `https://api.neso.energy/api/3/action/package_show?id=system-frequency-data`.
  Each resource is one month. The URL ends `fnew-YYYY-M.csv` (2022 onwards), `fnew-YYYY-M.zip`
  (2020 to early 2022, one CSV inside) or `f-YYYY-M.csv|zip` (2014 to 2019). Downloads redirect to
  a pre-signed Cloudflare R2 URL.
- Format: `dtm,f`, one row per second, for example `2026-10-01 00:00:01,50.044`. The midnight row
  of each day omits the time (`2026-10-01,50.048`). A full month is about 75 MB (2,678,400 rows for
  October 2026, exactly 86400 per day).
- Time zone: the dataset states that times are GMT from January 2020. Earlier files have no stated
  time zone, and 2014 files use `DD/MM/YYYY`. The ingester therefore starts at 2020-01-01 instead
  of guessing.
- Lag: observed publication dates were 2026-08-17 (July), 2026-09-09 (August), 2026-10-08
  (September) and 2026-11-10 (October).
- Licence: NESO Open Data Licence (https://www.neso.energy/data-portal/ngeso-open-licence).
  Attribution: "Contains data from the National Energy System Operator (NESO)."
- Cache version marker: resource id plus `last_modified`.

## `fingrid`: Fingrid "Frequency - historical data" (dataset 339)

- Page: https://data.fingrid.fi/en/datasets/339. The file list is embedded in the page's
  `__NEXT_DATA__` JSON (`props.pageProps.datasetFile.data[]` with `link`, `size`, `modifiedAtUtc`),
  which the ingester reads. The JSON API (`/api/datasets/339`) returns HTTP 401 without a
  subscription key, but the file downloads are open.
- Archives: one per month. Older ones are `.zip` and newer ones `.7z` (solid LZMA), and the paths are
  irregular (`/files/339/2015-01.zip`, `/files/339/xtaajuus...2018-12.zip`, `/files/339/2026/2026-09.7z`),
  so the month is taken from the `YYYY-MM` suffix. Each archive holds daily CSVs
  (`2026-09/Taajuusdata2026-09-01.csv`, about 29 MB and 864,000 rows each). A packed month is
  about 65 MB.
- Format: `Time,Value` with `2026-09-01 00:00:00.100,50.02193`. Small gaps exist: 2026-09-01 has
  863,565 of 864,000 rows.
- Time zone: the dataset description says "UTC+2 / UTC+3 during daylight saving time period", which
  means Finnish local time. We confirmed this in the files: 2019-03-31 has no 03:xx hour, and
  2025-10-26 has the 03:xx hour twice (71,964 rows). The ingester localizes to `Europe/Helsinki`,
  takes the repeated autumn hour's order from the row sequence, and drops that hour if a gap makes
  the order ambiguous. Because local days straddle UTC days, a UTC day draws on two local-day files.
  At a month's end those files sit in two monthly archives. Until the next month is published, the
  last UTC day of the latest month is stored with its final 2 to 3 hours as NaN. The next sync
  rewrites it once that archive appears.
- Lag: August and September 2026 were both published on 2026-10-15. Expect 2 to 7 weeks.
- Licence: Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/),
  © Fingrid Oyj.
- Cache version marker: file id, `modifiedAtUtc` and size.
- Fingrid's real-time Open Data API needs a subscription key. It is not used. If it is ever added,
  it must go through the Sprites gateway as a Custom API connection
  (`https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/...`), so the key never sits on
  the Sprite.

## Searched but not used

- **Continental Europe (50 Hz)** and **60 Hz grids (North America, western Japan)**: no openly
  licensed archive with sub-minute resolution and ongoing publication turned up. Fixed
  research datasets exist, but they are one-off snapshots, not a reference station feed. Cases on a
  grid without reference data report `match.status = no_reference`, which is the honest answer.
  Note that GB and Nordic are separate synchronous areas, so a clip recorded in continental
  Europe will not match either of them.

## How it runs

```
gridrefs [--refs-dir DIR] list
gridrefs [--refs-dir DIR] ingest <gb_neso|fingrid> --from YYYY-MM-DD --to YYYY-MM-DD [--force]
gridrefs [--refs-dir DIR] sync [--sources gb_neso,fingrid] [--lookback-days 90]
gridrefs [--refs-dir DIR] install-sample
```

- The refs dir defaults to `$REFS_DIR`, then `$DATA_DIR/refs`. Archives are cached in
  `$DATA_DIR/cache/gridrefs/<source>/archives/`, and downloads stream through `$DATA_DIR/tmp`.
  Without `DATA_DIR`, the parent of the refs dir is used instead.
- `sync` lists each source's published months. It processes only months that end within the
  lookback window and are new or changed since the last sync (the per-source `state.json` in the
  cache dir records them). Running it hourly costs two catalogue requests when nothing is new.
- A day is rewritten only if its bytes change (sha256), unless `--force` is given. A per-source
  `flock` stops a scheduled sync and a manual run from interleaving.
- Downloads are HTTPS only, with a 30 s socket timeout, a 30 minute total limit and a 2 GiB cap.
  NESO archive URLs from the catalogue must be `https://api.neso.energy/...`; any other host or
  scheme is ignored. A NESO zip is read only if its CSV is at most 256 MiB (declared and counted
  while streaming) and compressed no more than 100:1.
- Disk use is about 0.35 MB per source-day of normalized data (about 250 MB per year for both
  sources), plus about 1.7 GB per year of cached upstream archives.

## Sample fixture

`fixtures/sample/gb_neso/` holds one real day (2026-10-15) from NESO's October 2026 file, under the
NESO Open Data Licence (see `fixtures/sample/ATTRIBUTION.md`). `fixtures/sample` is a valid refs
dir, so the engine and e2e tests can pass it to `--refs`. `gridrefs install-sample` merges it into
`$REFS_DIR/gb_neso` and never replaces existing days.

# Ear Witness: build specification

Ear Witness is a personal forensic agent that listens for the mains hum (Electrical Network
Frequency, ENF) that recordings made near mains power pick up. Paste a link or upload a
recording and it reports:

1. **Grid**: 50 Hz or 60 Hz, from energy at the nominal frequency and its harmonics. This is the dependable headline.
2. **Edits**: discontinuities in the ENF trace (frequency or phase jumps, gaps) that mark probable splices.
3. **Time**: where a public grid-frequency reference covers the matching grid, the best-matching UTC windows with scores.

"No ENF detected" is a first-class, explained result, never a guess. The structured numbers are
authoritative. The language model only words them.

It runs on one persistent **Fly.io Sprite** that also acts as a **grid reference station**: a
scheduled ingester keeps public grid-frequency archives on the Sprite's persistent disk, so
matching works offline and fast. The Sprite sleeps when idle, wakes on any request, and holds
itself awake through the Sprites tasks API during long analyses. Connectors (Apify, Ollama
Cloud / Anthropic, Box, Pushover, Pinecone) are reached through the Sprites gateway, so no keys are stored on the box.

This document is the contract between parallel builders. Shared types live in
`packages/contracts`, which is built and must not be changed without updating this file.

---

## 1. Toolchain (recorded 2026-11-29 on the dev machine)

| Tool    | Version                    | Notes |
|---------|----------------------------|-------|
| node    | 24.13.1                    | required >= 24 |
| pnpm    | 12.18.0                    | `allowBuilds` in pnpm-workspace.yaml approves esbuild and better-sqlite3 |
| python3 | 3.14.2 (Homebrew)          | system python has no numpy, so always use uv |
| uv      | 0.12.23                    | at ~/.local/bin/uv; manages Python projects in packages/enf and packages/grid-refs |
| ffmpeg / ffprobe | 8.0               | Homebrew |
| sqlite3 | 3.51.0                     | CLI only; the app uses better-sqlite3 |
| git     | 2.50.1                     | |

Pinned JS versions: TypeScript ~6.0.3, because typescript-eslint 8 does not support TS 7. Other pins:
zod ^4.6.7, vitest ^5, eslint 9 flat config, prettier 3. NestJS stays on **11.x** (`@nestjs/*@^11`)
because nestjs-zod 5 peers on Nest ^10 || ^11. Python: `requires-python = ">=3.12"`, with the
interpreter managed by uv.

## 2. Architecture

```
                       Browser (React SPA, same origin)
                                   |
                       https://<sprite>.sprites.app  (public URL, wakes the Sprite)
                                   |
 ┌──────────────────────────── Fly.io Sprite (persistent VM, 100 GB disk) ────────────────────────────┐
 │  service "app"  (sprite-env, --http-port 8080)                                                     │
 │  ┌──────────────────────────────── apps/api (NestJS 11 + Fastify) ─────────────────────────────┐  │
 │  │ REST /api/*   SSE /api/cases/:slug/events   static apps/web/dist                             │  │
 │  │ CasesModule ─ JobsModule (DB queue, lease+heartbeat, bounded worker) ─ PipelineService        │  │
 │  │   fetch → extract → analyze → match → relate → verdict → render → archive → notify           │  │
 │  │ GatewayClient (Sprites gateway | direct dev mode)    SpriteTasks (hold awake via api.sock)    │  │
 │  │ ReferencesModule (runs `gridrefs sync` on a schedule, mirrors status into DB)                 │  │
 │  └───────┬───────────────────────┬──────────────────────────┬────────────────────────────────────┘  │
 │          │ spawn (arg arrays,    │ spawn                    │ spawn                                 │
 │          │ timeouts)             │                          │                                       │
 │      ffmpeg/ffprobe       packages/enf `enf` CLI      packages/grid-refs `gridrefs` CLI              │
 │                                  │ reads                     │ writes                               │
 │  DATA_DIR/ (persistent disk)     └────────── DATA_DIR/refs/<source>/… ◄────┘                        │
 │    ear-witness.db (SQLite WAL)   DATA_DIR/cases/<slug>/…   DATA_DIR/tmp/                             │
 └────────────────────────────────────────────────────────────────────────────────────────────────────┘
          │ HTTPS, no Authorization header (gateway injects credentials)
          ▼
   https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<provider-path>
     apify (media fetch) · ollama / anthropic (verdict wording) · box (archive) · pushover (notify)
     · pinecone (hum vectors: heard before?)
```

The app is a single-node service on a persistent VM, so SQLite on the persistent disk is the
right database: Sprite checkpoints capture it, and no external services are needed.

## 3. Directory layout and ownership

Each builder owns its directory exclusively. Shared changes go through `packages/contracts`
(owned by the architect) and this SPEC.

```
ear-witness/
  SPEC.md                    architect
  package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.mjs,
  .prettierrc.json, .editorconfig, .gitignore      architect (others may append scripts/ignores)
  packages/contracts/        architect: Zod schemas, TS types, engine.schema.json (generated)
  packages/enf/              engine builder: Python ENF engine, CLI `enf`
  packages/grid-refs/        refs builder: Python reference ingesters, CLI `gridrefs`,
                             committed sample fixture
  apps/api/                  api builder: NestJS app, Drizzle schema + migrations, worker, connectors
  apps/web/                  web builder: React + Vite SPA
  deploy/                    api builder (integration): sprite setup script, services, README section
  README.md                  api builder (integration), written last
```

Every package has a `package.json` so root scripts reach it. The Python packages wire scripts as:
`"test": "uv run pytest -q"`, `"lint": "uv run ruff check ."` (ruff as a dev dependency), and
`"build": "uv sync --frozen"`. Python packages have no `typecheck` script unless they add mypy.

Root scripts: `pnpm dev` (contracts build, then api + web dev in parallel), `pnpm build`
(sequential; contracts first by topological order), `pnpm test`, `pnpm lint`, `pnpm typecheck`.

## 4. Pipeline

One case = one durable job of type `case.process`. The worker runs the steps in order. Each
step writes a `case_steps` row (`pending → running → succeeded | failed | skipped`, with
timestamps, `duration_ms`, `detail`, `error`) and emits an SSE update.

| Step | What | Failure policy |
|------|------|----------------|
| fetch   | Upload: already stored, so record media. URL: if it looks like a direct media file (by Content-Type `audio/*`, `video/*`, `application/octet-stream` with a media extension), download over HTTP with an SSRF guard, a size cap and a timeout. Otherwise, when Apify is enabled, run the actor through the gateway (`POST /v2/acts/<APIFY_ACTOR_ID>/run-sync-get-dataset-items`), take the first media URL from the dataset items, and download it with the same guards. Otherwise fail with code `unsupported_url`. | fatal |
| extract | `ffprobe` (duration, format, original sample rate), then `ffmpeg -nostdin -protocol_whitelist file -format_whitelist <media demuxers> -i <in> -vn -ac 1 -ar <EXTRACT_SAMPLE_RATE> -c:a pcm_s16le -t <MAX_DURATION_SEC> <case>/audio.wav`. Reject inputs with no audio stream (`no_audio`). Record `media`. The same input whitelists apply to `ffprobe`, so playlist formats (HLS, concat, DASH) cannot make ffmpeg fetch URLs or read other local files. | fatal |
| analyze | `enf analyze <wav> --out <case>/engine --grid <auto\|50\|60>`. Validate stdout with `AnalyzeResult` and store it in `analyses`. Register PNG artifacts. | fatal |
| match   | When `analysis.enf.detected && analysis.grid.nominalHz`: `enf match <case>/engine/analysis.json --refs <REFS_DIR> --out <case>/engine [--from ISO --to ISO]`, validated with `MatchCommandResult`, then merged into the stored analysis (`match`, plus artifacts appended). Otherwise `skipped` with the reason. | non-fatal: on failure the step is `failed`, `match` stays `not_applicable`, and the pipeline continues |
| relate  | When Pinecone is enabled and the case has a hum trace of at least 3 minutes: query the hum index with up to 24 two-minute windows, check each earlier case that several windows point to at one offset against its stored trace, store what holds up in `case_relations`, then upsert this case's windows (section 11, "Heard before"). Otherwise `skipped` with the reason. | non-fatal |
| verdict | Build `Verdict`. If an LLM is configured, ask it for a `VerdictDraft` (JSON), validate it with Zod, and force each finding's `confidence` to the level derived deterministically from the numbers (section 9). On any failure or timeout, use the deterministic template. | never fatal (template fallback) |
| render  | Write `<case>/evidence.json` (the CaseDetail at completion) and `analysis.json`. Compute size and sha256 for every artifact and insert `artifacts` rows. | fatal |
| archive | When Box is enabled: upload evidence.json and the PNGs to `BOX_FOLDER_ID/<slug>/`. | non-fatal, `skipped` when disabled |
| notify  | When Pushover is enabled and the case asked for it, send the headline plus the case URL. | non-fatal, `skipped` when disabled or not requested |

The case's `status` is `queued → running → completed | failed`. A fatal step marks the case
`failed`, sets `error {step, code, message}`, and skips all later steps.

**Keeping the Sprite awake.** When the worker claims a job it calls
`POST http://sprite/v1/tasks` over the unix socket `/.sprite/api.sock` with body
`{"name":"case-<slug>","expire":"10m"}`. It renews every 4 minutes while the job runs and calls
`DELETE /v1/tasks/case-<slug>` when the job ends. If the socket is absent (local dev), this is a
silent no-op, logged once at debug level. The reference sync does the same with name `refsync`.

**Durable queue.** The `jobs` table holds `status queued|running|succeeded|failed`, `attempts`,
`max_attempts` (default 3), `run_after`, `lease_until`, `heartbeat_at`, and `last_error`. The
worker claims jobs inside a transaction:
`UPDATE jobs SET status='running', lease_until=now+LEASE, attempts=attempts+1 WHERE id=(SELECT id FROM jobs WHERE (status='queued' AND run_after<=now) OR (status='running' AND lease_until<now) ORDER BY created_at LIMIT 1) RETURNING *`.
Heartbeats extend `lease_until` every LEASE/3. Concurrency is `WORKER_CONCURRENCY`. A failure
with attempts below the maximum requeues the job with exponential backoff (`run_after`). On a cold
start, expired leases are reclaimed automatically. Steps that already `succeeded` for a case
are not re-run on retry: the pipeline resumes from the first non-succeeded step.

## 5. Data model (Drizzle, SQLite)

All timestamps are ISO-8601 UTC strings (`text`), so they sort lexically. IDs are text. Foreign keys are on
(`PRAGMA foreign_keys=ON`), with `journal_mode=WAL`, `busy_timeout=5000`, and `synchronous=NORMAL`.
Migrations are generated with drizzle-kit, committed under `apps/api/drizzle/`, and applied on boot
and by `pnpm --filter @ear-witness/api db:migrate`.

```
cases
  id            text pk                       -- 22-char base62 slug (crypto random), = public slug
  source_type   text not null  ('url'|'upload')
  source_url    text null
  title         text not null                 -- from request, else derived (hostname/filename)
  status        text not null  ('queued'|'running'|'completed'|'failed')
  grid_requested text not null ('auto'|'50'|'60')
  time_hint_from text null, time_hint_to text null
  notify        integer not null default 0
  grid_hz       integer null   (50|60)
  enf_detected  integer null   (0|1)
  headline      text null
  verdict_json  text null      -- Verdict
  error_step    text null, error_code text null, error_message text null
  created_at, updated_at text not null
  index (created_at desc, id)  -- list pagination; index (status)

case_steps
  id pk, case_id fk→cases on delete cascade, step text, status text,
  started_at, finished_at, duration_ms int, detail text, error text
  unique (case_id, step)

media
  id pk, case_id fk unique on delete cascade, original_filename, format, duration_sec real,
  original_sample_rate int, analysis_sample_rate int, size_bytes int, sha256 text,
  fetched_via ('upload'|'direct'|'apify'|'box'), stored_path text, created_at

analyses
  id pk, case_id fk unique on delete cascade, engine_version text, result_json text (AnalyzeResult,
  match merged), created_at, updated_at

artifacts
  id pk ('art_' + random), case_id fk on delete cascade, kind text, path text (relative to DATA_DIR),
  mime text, size_bytes int, sha256 text, created_at
  unique (case_id, kind); index (case_id)

reference_sources
  source text pk, area text, title text, nominal_hz int, days int, coverage_start text null,
  coverage_end text null, bytes int, last_sync_at text null,
  status ('never'|'syncing'|'ok'|'error'), last_error text null, updated_at

jobs
  id pk, type text ('case.process'|'refs.sync'), payload_json text, status text,
  attempts int, max_attempts int, run_after text, lease_until text null, heartbeat_at text null,
  last_error text null, created_at, updated_at
  index (status, run_after); index (status, lease_until)

box_intake                                    -- every file seen in the Box inbox folder
  id pk, file_id text, version_id text (Box file_version.id, else sha1), name text,
  size_bytes int null, case_id fk→cases null on delete set null,
  status ('queued'|'created'|'skipped'|'failed'), reason text null,
  reported_at text null (verdict comment posted), created_at, updated_at
  unique (file_id, version_id); index (case_id)

case_relations                                -- earlier cases whose hum shares a stretch (relate step)
  id pk, case_id fk→cases on delete cascade, related_case_id fk→cases on delete cascade,
  similarity real, offset_sec real (this recording's t=0 lies at offset_sec into the related one),
  start_sec real, end_sec real (the shared stretch in this recording), windows int, created_at
  index (case_id); index (related_case_id)
```

Case files go in `DATA_DIR/cases/<slug>/`: `input/<sanitized-name>`, `audio.wav`,
`engine/{analysis.json,match.json,*.png}`, and `evidence.json`. Deleting a case removes its
directory and aborts its job if it is running (download, ffmpeg and engine processes are killed).
Replacing an artifact's content gives it a new id, because artifact URLs are served as immutable.

## 6. REST API

All bodies are JSON unless noted. Schemas are in `@ear-witness/contracts`, and responses must
satisfy them. Errors always use `ApiError`:
`{ statusCode, error: { code, message, details? }, requestId }`. Validation failures are
`400 validation_failed` with zod issues in `details`. Other codes: `not_found` (404),
`payload_too_large` (413), `unsupported_media` (415), `rate_limited` (429), `unauthorized`
(401), and `internal` (500).

| Method | Path | Body / query | Response |
|--------|------|--------------|----------|
| GET  | /api/health | | `HealthResponse` (200 even when degraded) |
| GET  | /api/config | | `PublicConfig` |
| POST | /api/cases | `CreateCaseFromUrlRequest` | 201 `CaseDetail` |
| POST | /api/cases/upload | multipart: `file` part plus `CreateCaseUploadFields` text parts | 201 `CaseDetail` |
| GET  | /api/cases | `ListCasesQuery` (`slugs`, or admin with `limit`, `cursor`) | `ListCasesResponse` (newest first). Reports are reachable by link only: with `slugs` it returns just those cases; the full list needs the admin token |
| GET  | /api/cases/:slug | | `CaseDetail` (with `related`: earlier cases that share hum, title and link included) |
| GET  | /api/cases/:slug/events | | `text/event-stream` (section 7) |
| GET  | /api/cases/:slug/artifacts/:id | | file bytes with stored mime, `Cache-Control: public, max-age=31536000, immutable`, `ETag` = sha256 |
| GET  | /api/cases/:slug/analysis.json | | stored analysis JSON, `Content-Disposition: attachment` |
| GET  | /api/cases/:slug/excerpt | `ExcerptQuery` (`from`, `to` in s, at most 30 s) | `audio/wav`, mono 22.05 kHz, cut once from the stored recording and kept beside the case |
| POST | /api/cases/:slug/retry | admin | 202 `CaseDetail` (only when `failed`) |
| DELETE | /api/cases/:slug | admin | 204 |
| GET  | /api/references | | `ReferencesResponse` |
| GET  | /api/references/:source/series | `ReferenceSeriesQuery` (`from`, `to`, at most 3 h) | `ReferenceSeries`: stored values (NaN as null) with the day files' SHA-256 |
| POST | /api/references/sync | admin | 202 `ReferencesResponse` (enqueues `refs.sync`) |
| POST | /api/box/hook | ignored (unauthenticated) | 202 `{ accepted: true }`; triggers a debounced Box inbox scan (at most one every 10 s); 404 when intake is off |
| POST | /api/box/scan | admin | 201 `{ listed, created, skipped, failed, deferred }` after scanning the inbox now |

"Admin" means `Authorization: Bearer <ADMIN_TOKEN>`. When `ADMIN_TOKEN` is unset, admin
endpoints return 401 (they are disabled, not open). Case pages and their data are readable by
anyone who has the unguessable slug.

Limits: uploads are capped at `MAX_UPLOAD_BYTES` (multipart limit, so the stream is aborted
when exceeded) and accept audio/video mime types or matching extensions. Durations are capped at
`MAX_DURATION_SEC`. Rate limits (throttler, per IP) are 120 req/min globally and
`CASE_CREATE_RATE_PER_HOUR` (default 30) on the two create endpoints. Non-`/api` GETs serve
`apps/web/dist`, falling back to `index.html` for SPA routes.

Security: URL cases accept only http/https. Before connecting, and again after every redirect
(redirects are followed manually, at most 5), resolve DNS and reject loopback, private,
link-local, CGNAT, multicast and reserved ranges, IPv4 and IPv6. External processes are spawned
with argument arrays and never through a shell. Every spawn and HTTP call has a timeout.
Uploaded filenames are sanitized to `[A-Za-z0-9._-]`, at most 100 chars. Responses get
`@fastify/helmet`-style security headers, and the CSP allows only self plus inline styles if
needed.

## 7. Progress contract (SSE)

`GET /api/cases/:slug/events` returns `Content-Type: text/event-stream`:

- `event: case` with `data: <CaseDetail JSON>`, sent immediately on connect and after every step or status change.
- `event: end` with `data: {"status":"completed"|"failed"}`, sent once the case is terminal. The server then closes the stream. If the case is already terminal on connect, the server sends `case` then `end` at once.
- A `: ping` comment every 15 s.

Fan-out uses an in-process event bus (Node `EventEmitter` keyed by slug). The web client uses
`EventSource` and falls back to polling `GET /api/cases/:slug` every 2 s if the stream errors.

## 8. Engine CLI contract (packages/enf)

Python package `ear_witness_enf`, uv project, console script **`enf`**. The API invokes
`ENF_BIN` (default `<repo>/packages/enf/.venv/bin/enf`) with argument arrays.

```
enf analyze <wav> --out <dir> [--grid auto|50|60] [--frame-sec 8] [--hop-sec 1] [--refs <dir> [--from ISO --to ISO]]
enf match <analysis.json> --refs <dir> --out <dir> [--from ISO --to ISO]
enf selftest
enf version
```

- stdout carries exactly one JSON document: `AnalyzeResult`, `MatchCommandResult`, `SelftestResult`, or `{"version": "..."}` for `version`. stderr carries logs only.
- Exit code 0 means success. Exit code 2 means bad input (unreadable or non-WAV file, sample rate below 400 Hz, clip shorter than 2 s, which gives code `too_short`). Exit code 1 means an internal error. On a non-zero exit, stdout is an `EngineError`.
- `analyze` writes `<out>/analysis.json` (identical to stdout) and PNGs `spectrogram.png` and `enf_curve.png`. With `--refs` it also runs matching in-process, so `match` is filled and `match_overlay.png` may be written. Without `--refs`, `match = {status:"not_applicable", reason:"not_requested", nominalHz, searched:[], candidates:[], overlay:null, segments:[]}`.
- `match` writes `<out>/match.json` and `match_overlay.png` when there is a candidate.
- The output is deterministic: identical input gives identical numbers, with a fixed RNG seed for the significance estimate.
- The caller enforces timeouts: `ENGINE_TIMEOUT_SEC`, default 600.
- Output must validate against `packages/contracts/engine.schema.json`. The Python tests load it with `jsonschema` (Draft 2020-12, `$defs/<Name>`). Note `additionalProperties: false` everywhere: emit exactly the contract's keys. Use `null` (not NaN) for missing numbers, since JSON has no NaN.

**Algorithm requirements.** Analysis expects mono 16-bit WAV at ~1000 Hz (any rate ≥ 400 Hz
is accepted, and harmonics above Nyquist minus a margin are dropped).
- Grid: for each candidate grid, measure narrowband power at k·f0 (k = 1..4) against the median noise floor of the surrounding ±(3..10) Hz, using a long-window Welch PSD. The combined SNR per grid is a weighted sum over harmonics. The decision requires the winning grid to exceed `minCombinedSnrDb` and beat the other by a margin; confidence is a logistic function of the margin. When no grid clears the threshold, `nominalHz: null` and `enf.noEnfReason: "no_hum"`.
- ENF: STFT with `frameSec` windows (default 8 s, Hann, zero-padded to ≥ 0.01 Hz bin spacing), `hopSec` hop (default 1 s), band ±1 Hz around each usable harmonic. Find the peak per frame per harmonic with quadratic (parabolic on log-magnitude) interpolation, divide by k, and combine harmonics weighted by per-frame SNR. Frames below an SNR threshold get `null`. `detected` requires `validFrameRatio ≥ 0.5` and median SNR above a threshold. Report `stats`, and `quality.frameErrorHz` from a CRLB-style or residual-based estimate.
- Edits: robust z-score (median/MAD) on the first difference of the valid trace. Flag `frequency_jump` where |z| > threshold and the step exceeds the estimated noise. Flag `phase_jump` from phase continuity of the dominant harmonic between overlapping frames, after removing the expected phase advance. Flag `gap` for runs of null frames ≥ 3 s inside an otherwise good trace. Merge events within 2 s of each other. Enforce a minimum segment length. `status` is `not_assessed` when ENF is not detected.
- Match: resample the reference to the ENF hop. For each source whose `nominalHz` equals the grid, slide the mean-removed clip curve over the reference (FFT-based normalized cross-correlation that handles NaN gaps via masked sums), and compute RMSE at the peaks. Return the top 10 candidates, separated by at least 5 minutes. `zScore` is (corr − mean)/std over all offsets. `confidence` combines the zScore and the margin over the runner-up. `status: matched` when the best zScore ≥ 5 and the correlation ≥ 0.8 with at least 120 s of valid overlap; otherwise `inconclusive` (`reason: weak_peak`). Clips with fewer than 60 valid ENF samples give `not_applicable` / `clip_too_short`.
- Segment match: when edits are suspected, each stretch between splices of at least 120 s (up to 8, longest first) is matched on its own, excluding frames whose window straddles a boundary. `match.segments[]` gives each stretch's status, its best candidate (aligned with the stretch's first frame centre) and `shiftSec`: the matched time minus where continuous playback from the previous matched stretch would put it (positive = material removed, negative = repeated). The verdict reports jumps of 2 s or more and treats them as independent confirmation of the edit.
- `selftest` synthesizes fixtures in memory (wandering 50 Hz ENF with harmonics and noise, a 60 Hz variant, pure noise, and a spliced variant) and checks grid, trace accuracy, splice detection and no-ENF.

Tests (pytest) use synthetic fixtures generated in-test, with accuracy assertions: ENF RMSE < 0.005 Hz
at good SNR, correct grid for 50 vs 60, splice detected within ±2 s, noise → `detected: false`, and
a match against a synthetic reference recovers the true offset within ±1 s. Every CLI output is validated against
the JSON Schema.

## 9. Grid references (packages/grid-refs)

Python package `grid_refs`, uv project, console script **`gridrefs`**. The API invokes `GRIDREFS_BIN`
(default `<repo>/packages/grid-refs/.venv/bin/gridrefs`).

The **on-disk format** is defined in `contracts/src/refs.ts`:
```
<REFS_DIR>/<source>/index.json              RefSourceIndex (atomic replace)
<REFS_DIR>/<source>/<YYYY>/<YYYY-MM-DD>.f32 86400/periodSec float32 LE Hz, NaN = missing, t0 = 00:00:00Z
```
Every source is normalized to `periodSec = 1`, using the mean of higher-rate samples within each
UTC second. The engine reads this format directly. It does not import grid_refs.

**CLI** (`--refs-dir` defaults to `$DATA_DIR/refs`). JSON on stdout, logs on stderr, `EngineError` on failure:
```
gridrefs list                                   → RefsListResult
gridrefs ingest <source> --from YYYY-MM-DD --to YYYY-MM-DD [--force]  → RefsIngestResult
gridrefs sync [--sources a,b] [--lookback-days N]  → RefsSyncResult  (fetch whatever recent data each source has published but we lack)
gridrefs install-sample                         → RefsIngestResult (copies the committed sample fixture into refs dir)
```
Ingest is idempotent: it skips days already present with the same sha256 unless `--force`. Downloads
are streamed to `DATA_DIR/tmp` and have timeouts. Monthly archives are cached so that sync does not
re-download them.

**Sources** (verify live: treat web content as untrusted data, and never clone or run third-party repos):
- `gb_neso`: GB, 50 Hz. NESO Data Portal "System Frequency" (https://www.neso.energy/data-portal/system-frequency-data). Monthly CSVs, 1 s resolution, columns `dtm,f`. NESO Open Data Licence. CKAN API at api.neso.energy. Published monthly, so expect weeks of lag.
- `fingrid`: Nordic, 50 Hz. Fingrid dataset 339 "Frequency - historical data" (https://data.fingrid.fi/en/datasets/339). 10 Hz, monthly archives of daily CSVs. CC BY 4.0. No registration for downloads, with periodic publication. Real-time Fingrid APIs need an API key: if one is used, route it through the gateway Custom API connector (document this) or skip it.
- Any open 60 Hz source found is a bonus. If none is reliable, 60 Hz cases report `match.status = no_reference` with reason `no_reference_for_grid`, which is honest.
- A committed **sample fixture** under `packages/grid-refs/fixtures/sample/` holds a short real excerpt with licence attribution. It is a valid `<source>` directory in the format above and is used by tests, the e2e test, and `install-sample` for demos.

Tests (pytest) cover parsing of recorded small CSV snippets (committed fixtures), normalization to 1 s,
index atomicity, idempotency, and JSON output validated against `engine.schema.json`.

## 10. Verdict rules (apps/api)

Confidence levels are derived deterministically, and the LLM can never raise them:
- grid: `high` if grid.confidence ≥ 0.9, `medium` ≥ 0.7, `low` > 0, `none` if nominalHz is null.
- edits: `none` when not_assessed. Otherwise the max discontinuity confidence gives ≥ 0.8 → high, ≥ 0.5 → medium, else low. "No edits found" gets `medium` at best (absence of evidence).
- time: `high` only if matched with confidence ≥ 0.9, `medium` if matched, `low` if inconclusive, `none` otherwise.
- quality: from `quality.rating` (good→high, fair→medium, poor→low, none→none).

Fixed caveats always appear: ENF identifies a grid, not a place within it. Missing hum is not
evidence of fakery. Time matches are candidates, not proof.

The LLM prompt contains only the structured analysis, never the media. It asks for JSON matching
`VerdictDraft`. The response is validated with Zod, the confidences are overwritten, and
`source='llm'` with `model` set. The call times out after `LLM_TIMEOUT_SEC`. On any failure the
template is used (`source='template'`, `model=null`).

## 11. Connectors and the Sprites gateway (apps/api)

`GatewayClient.request(provider, path, init)`:
- `GATEWAY_MODE=sprite` (the default when `/.sprite/api.sock` exists): base `SPRITES_GATEWAY_URL` (default `https://api.sprites.dev/v1/gateway`). `<PROVIDER>_GATEWAY_BASE_URL` (a `gateway_base_url` copied from the list, needed for Custom API connections such as Pushover) is used verbatim; otherwise the connection id comes from `<PROVIDER>_CONNECTION_ID`, or else is discovered once with `GET <base>/list` and cached. The list is `{ available: [{provider, display_name, description, default_scopes}], connections: [{id, provider, access_policy, connection_type, display_name, ...}] }`; `available` is ignored. A connection's base is its `gateway_base_url` when present, otherwise `<base>/<provider>/<id>`. When a provider has several connections, one with a non-empty `access_policy` wins, then the smallest id. Requests go to `<connection base>/<provider-path>` with **no Authorization header**.
- `GATEWAY_MODE=direct` (local dev): `<PROVIDER>_BASE_URL` plus `<PROVIDER>_TOKEN`, sent as the provider's native auth (Apify `Authorization: Bearer`, Anthropic `x-api-key` + `anthropic-version`, Ollama `Authorization: Bearer`, Box `Authorization: Bearer`, Pushover `token` form field, Pinecone `Api-Key`).
- `GATEWAY_MODE=off`: every connector is disabled.

Box uploads go to `<gateway_base_url>/upload/files/content` in sprite mode and to
`BOX_UPLOAD_BASE_URL/api/2.0/files/content` in direct mode.

**Box intake.** With `BOX_INBOX_FOLDER_ID` set (and the gateway able to serve Box), the API
watches that folder. It scans on boot, every `BOX_POLL_SEC` while awake (0 = no timer), on
`POST /api/box/hook` and on admin `POST /api/box/scan`; one scan runs at a time (a call during a
scan joins it and asks for one more afterwards), and the Sprite is held awake while it runs.
A scan lists `GET /2.0/folders/{id}/items` (fields `id,type,name,size,sha1,file_version,description`,
paged by offset) and records each file version once in `box_intake`. Files without a media
extension are skipped with a reason, as are files over 64 MiB (the connector's per-response
download limit; Range reads are not implemented) or `MAX_UPLOAD_BYTES`. At most 10 cases are
opened per scan. A file is downloaded with `GET /2.0/files/{id}/content`; a redirect handed back by
the gateway is followed only to `*.boxcloud.com` or `*.box.com`, without credentials. A 202, 429,
5xx or network failure leaves the file for the next scan. The case is created through the same
code path as uploads (`CasesService.createFromFile`, same field validation), titled with the file
name. The file's Box description is read as a claim: a country the app knows (name, common alias
or ISO code; bare codes that are English words count only after `place:`/`country:`), the word
"unedited" (or "one take"), and a time window (two date-times; a date with two clock times; or a
bare date as that UTC day; times without a zone are UTC). Unknown text is ignored. When the case
opens, a comment with the report link (`PUBLIC_BASE_URL/cases/<slug>`) is posted on the file
(`POST /2.0/comments`); when the case finishes, a second comment gives the headline and link,
starting "Contradicts the claim:" if any claimed part is contradicted. Comment failures are
logged and never fail a case. On boot, if `PUBLIC_BASE_URL` is https, the API registers a Box
webhook on the inbox folder (triggers `FILE.UPLOADED`, `FILE.COPIED`, address
`PUBLIC_BASE_URL/api/box/hook`) unless one for that address exists; a refusal is logged once and
polling carries on. `PublicConfig.connectors.boxIntake` says whether intake is on.

**Heard before (Pinecone).** With `PINECONE_ENABLED`, every case with a hum trace is compared with
earlier cases. No language model is involved; the hum curve is the vector.
- Index: `PINECONE_INDEX` (default `ear-witness-hum`), serverless, 120 dimensions, cosine, `aws`/`us-east-1`. On first use the API lists indexes (`GET /indexes`), creates the index if missing (`POST /indexes`) and waits up to 2 minutes for it to be ready. An existing index with another dimension or metric fails the step with `pinecone_index_mismatch`; the gateway refuses to delete or reconfigure indexes, so the API never tries. Vector requests name the index in the path through the gateway (`/indexes/<name>/vectors/upsert`, `/indexes/<name>/query`); in direct mode they go to the index host from the list. Header `X-Pinecone-API-Version: 2025-04`.
- Vectors: the ENF trace on a 1 s grid (unreliable seconds interpolated), cut into 120 s windows, one every 3 s. A window is skipped when more than 10% of its readings are unreliable, when it straddles a suspected splice, or when its spread is under 1.5 × `quality.frameErrorHz` (calm grid, where the reading noise would dominate). Each window minus its mean, scaled to unit length, is a vector; id `<slug>:<startSec>`, metadata `{caseSlug, startSec, gridHz, createdAt}`.
- Query: up to 24 windows at least 30 s apart, spread across the recording, each `topK 100` with filter `{gridHz: {$eq}, caseSlug: {$ne}}` (different grids never match; a case never matches itself). Hits scoring at least 0.7 give an offset (earlier window start minus this window start); an earlier case is a candidate at an offset that at least 2 query windows agree on within ±3 s (at most 3 offsets per case).
- Check on the station: the earlier case must still exist here, on the same grid. Both traces are smoothed (9 s Hann) and stripped of slow drift (61 s moving mean); near each candidate offset (±3 s) the station takes 120 s windows every 30 s, finds the longest run whose correlation is at least 0.7, and measures the correlation r over that run. It is reported when the run is at least 180 s long, r ≥ 0.8 and the strength atanh(r)·√(minutes) ≥ 2.75, so a shorter stretch needs a closer match. Overlapping finds for one earlier case are reduced to distinct stretches (a re-cut can give two).
- Order: query, check and store relations, then upsert this case's windows. Any failure fails the step only.
- Evidence for the numbers (real-engine traces of audio synthesised from the committed GB day, 2026-10-15: 23 one-hour recordings across the day plus overlapping 5 to 18 minute recordings of 13:18 to 13:36 with different hum levels and noise, one re-cut like demo asset 02): 60 s windows were not distinctive (a true window beat the best of 8 hours of unrelated windows in 19 to 89% of cases, against 97 to 100% for 120 s), and a 15 s store step lost too much to misalignment. Over 931 verified candidates, unrelated stretches reached a strength of at most 2.32 (2.50 in an earlier run with a smaller library); true stretches scored at least 3.07, except those involving a faint-hum recording (reading error 10 mHz, strength 2.55 to 2.69), which is not reported. These thresholds come from one grid-day and synthetic audio, not field recordings; a much larger library raises the chance of an unrelated stretch clearing them.

Each connector is enabled only when its flag is on and the gateway can serve it. `PublicConfig.connectors`
reports the effective state. Providers: `apify`, `ollama`, `anthropic`, `box`, `pushover`, `pinecone`.

## 12. Configuration (env, validated with Zod at boot; invalid config exits with a clear message)

| Var | Default | Purpose |
|-----|---------|---------|
| NODE_ENV | development | |
| HOST / PORT | 0.0.0.0 / 8080 | |
| PUBLIC_BASE_URL | http://localhost:8080 | absolute links in notifications and archives |
| EXAMPLE_CASE | (unset) | slug of a finished case the home page excerpts as a worked example |
| TRUST_PROXY | 1 | proxy hops whose X-Forwarded-For entries are trusted for client IPs (rate limits); `true` = 1, `false` = 0 |
| DATA_DIR | ./data (repo root) | persistent root; on the Sprite, /home/sprite/ear-witness-data |
| DATABASE_PATH | $DATA_DIR/ear-witness.db | |
| REFS_DIR | $DATA_DIR/refs | |
| WEB_DIST | <repo>/apps/web/dist | static files; skipped if missing |
| ENF_BIN / GRIDREFS_BIN | see sections 8 and 9 | |
| FFMPEG_BIN / FFPROBE_BIN | ffmpeg / ffprobe | |
| EXTRACT_SAMPLE_RATE | 1000 | |
| MAX_UPLOAD_BYTES | 524288000 (500 MB) | also caps URL downloads |
| MAX_DURATION_SEC | 3600 | |
| ENGINE_TIMEOUT_SEC | 600 | |
| FETCH_TIMEOUT_SEC | 300 | |
| WORKER_CONCURRENCY | 2 | |
| JOB_LEASE_SEC | 120 | |
| CASE_CREATE_RATE_PER_HOUR | 30 | |
| ADMIN_TOKEN | unset (admin endpoints disabled) | |
| REF_SYNC_INTERVAL_MIN | 360 (0 disables the in-process scheduler) | wall-clock schedule checked every 30 s, so a Sprite that slept past the interval syncs within 30 s of waking; first sync 60 s after boot unless the last one is recent |
| REF_SYNC_SOURCES | gb_neso,fingrid | |
| LOG_LEVEL | info | pino |
| SPRITE_API_SOCKET | /.sprite/api.sock | tasks API |
| GATEWAY_MODE | auto (sprite if socket exists, else direct) | sprite \| direct \| off |
| SPRITES_GATEWAY_URL | https://api.sprites.dev/v1/gateway | |
| APIFY_ENABLED / APIFY_CONNECTION_ID / APIFY_ACTOR_ID | false / unset / chosen by api builder (a maintained video-download actor) | |
| APIFY_BASE_URL / APIFY_TOKEN | https://api.apify.com / unset | direct mode |
| LLM_PROVIDER | none | ollama \| anthropic \| none |
| OLLAMA_MODEL / OLLAMA_CONNECTION_ID / OLLAMA_BASE_URL / OLLAMA_TOKEN | gpt-oss:120b / … / https://ollama.com / … | |
| ANTHROPIC_MODEL / ANTHROPIC_CONNECTION_ID / ANTHROPIC_BASE_URL / ANTHROPIC_TOKEN | claude-haiku-4-5 / … / https://api.anthropic.com / … | |
| LLM_TIMEOUT_SEC | 30 | |
| BOX_ENABLED / BOX_FOLDER_ID / BOX_CONNECTION_ID / BOX_BASE_URL / BOX_TOKEN | false / … | |
| BOX_INBOX_FOLDER_ID | unset (intake off) | Box folder watched for new recordings (section 11) |
| BOX_POLL_SEC | 120 | seconds between inbox scans while awake; 0 = scan only on boot and on the hook |
| PUSHOVER_ENABLED / PUSHOVER_USER_KEY / PUSHOVER_CONNECTION_ID / PUSHOVER_BASE_URL / PUSHOVER_TOKEN | false / … | user key is not a secret credential, so it lives in config |
| PINECONE_ENABLED / PINECONE_INDEX | false / ear-witness-hum | the relate step (section 11, "Heard before") |
| PINECONE_CONNECTION_ID / PINECONE_GATEWAY_BASE_URL | unset (discovered) | pin a Pinecone connection |
| PINECONE_BASE_URL / PINECONE_TOKEN | https://api.pinecone.io / unset | direct mode; the token is sent as `Api-Key` |

A `.env.example` at `apps/api/.env.example` documents all of these.

## 13. Web app (apps/web)

React 19, Vite, TypeScript strict, TanStack Query, React Router. Types and runtime parsing come from
`@ear-witness/contracts`. The dev server proxies `/api` to :8080. The build goes to
`apps/web/dist`, served by the API.

- **Look**: an instrument's report. Cold grey paper `#EEF0F1`, one ink, blue `#1D4E89` for the
  measured signal, vermilion `#B3261E` only where the evidence is inconsistent with an entered
  claim, plus the cut mark inside figures. Source Serif 4 for text, Public Sans for interface and
  data, IBM Plex Mono for measured values, hashes and identifiers; all self-hosted through
  Fontsource. A type scale of 12/14/17/21/28/44 px. A heavy rule opens a section; hairlines live
  only inside tables. No boxes, shadows, gradients or glow. Print is A4, one column, with the full
  case id in the page header.
- **Home** (`/`): one sentence, the intake (link or file, Analyse, Cancel during upload), a line
  saying who can see a report, and the claim behind a disclosure: title, claimed place
  (`CLAIM_PLACES`, Japan split east/west), "presented as unedited", a claimed time typed as UTC
  (`YYYY-MM-DD HH:MM`) with a live preview (it also bounds the time search), and the grid override.
  Beside it, Fig. 1 as a report draws it from the engine's output on the bundled synthetic test
  recording, and one line naming the grid records held, who publishes them and their lag.
- **Case** (`/cases/:slug`): the exhibit first (file, SHA-256, hum quality, grid record and its
  day-file checksums, engine), the claim as entered, then one findings table: question, finding
  with its strength, basis in plain words with the statistic in brackets, and, when a claim was
  entered, each part's verdict (consistent, inconsistent, cannot tell; unclaimed parts say so).
  Four rows are reserved from the start: which grid, was it cut, what is missing, when; a fifth,
  "Is any audio repeated?", appears when a later piece lands on grid time an earlier piece covers.
  Missing time is the total over every gap. Fig. 1 (trace, ±1σ band, cut marks, keyboard slider
  whose readout line always holds a summary), then numbered sections in the table's order, limits
  (including checks not performed), and method (tracing, grid record search, published
  thresholds, processing, whether the hum was compared with earlier recordings, files; raw engine
  plots behind a disclosure). When an earlier case shares hum, a "Heard before" section before the
  limits gives each shared stretch in both recordings with a link to the earlier report, and says
  that shared hum is not proof of copying. Nothing else is shown when there is none.
- **Strength** is computed, never hand-assigned: the measured value over the engine's own
  threshold (`analysis.thresholds`): well above threshold at 4×, above at 2×, at threshold at 1×,
  below threshold under that. The thresholds are not validated against casework and no error rate
  is claimed. A time is always called a candidate. Absence (no cut) is not graded.
- Absence uses two terms: "not found" for measured and absent, "cannot tell" for not measurable.
- Running cases keep the report frame and index mounted, show the real steps and elapsed time,
  reserve the findings rows, and announce each finding once through a polite live region.
  No-hum and failed cases use the same frame; a failed case states the HTTP status it got and
  offers a retry that keeps the title and claim. Malformed and unknown links share one not-found
  page, checked before fetching.
- **Cases** (`/cases`): the reports created or opened in this browser (kept in localStorage and
  fetched with `slugs`): received, title, grid, cuts with total missing and jumps back, recorded
  time, claim check. Nothing is listed publicly.
- **Method** (`/method`): what the hum can and cannot show (including the earlier-recordings check), the grid records with publisher,
  resolution, publication lag, licence and days held, and the strength scale.

## 14. Deployment (deploy/)

- `deploy/setup.sh`: idempotent, run inside a fresh Sprite from the repo checkout. It installs uv if missing, runs `uv sync --frozen` for both Python packages, `corepack enable`/pnpm, `pnpm install --frozen-lockfile`, `pnpm build`, and migrations, then `gridrefs install-sample` and an initial `gridrefs sync`.
- `deploy/network-policy.json`: suggested egress policy (Sprites defaults plus the gateway, the two archive hosts and installer hosts). Direct media-URL downloads need wider egress; see README.
- `demo/`: `make_assets.py` regenerates three committed demo recordings (60 Hz claim, blind splice with time match, no hum); `run-demo.sh` uploads them.
- `deploy/services.sh`: one service, `sprite-env services create ear-witness --cmd /bin/bash --args deploy/run-app.sh --http-port 8080` (the API serves web). The reference sync runs inside it as the scheduled durable `refs.sync` job rather than a second loop service: services do not keep a Sprite awake, the job holds the `refsync` task while it runs, and a single writer keeps the archive, its index and the sync status in the database consistent.
- README "Deploy to a Sprite" gives exact commands: `sprite create ear-witness`, `sprite exec` or console, cloning, running setup, creating services, `sprite url update --auth public`, and connecting connectors in the Sprites dashboard (Apify, Ollama Cloud, Box, Pushover) plus the env to enable them.

## 15. Acceptance criteria

1. `pnpm install && pnpm build && pnpm test && pnpm lint && pnpm typecheck` all pass from a clean checkout (with uv, python and ffmpeg present).
2. With zero connectors, uploading a WAV or MP4 recording with 50 Hz hum produces a completed case with grid 50 Hz, an ENF curve, PNG artifacts and a template verdict. A direct media URL works the same way.
3. A pure-noise recording completes with `enfDetected=false`, a "No ENF detected" explanation, edits `not_assessed`, and match `not_applicable`.
4. A synthetic spliced recording reports `suspected_edits` with a marker within ±2 s of the splice.
5. With the sample reference installed, a clip cut from it (synthesised from the reference curve) gets a `matched` time candidate at the correct UTC second (±1 s).
6. Killing the API mid-job and restarting resumes the job, and the case completes.
7. Private-IP URLs (`http://127.0.0.1`, `http://169.254.169.254`, `http://[::1]`, and DNS names resolving to them) are rejected.
8. Engine output always validates against `engine.schema.json` (pytest), and the API validates it with Zod (no unchecked casts).
9. The API e2e test (Vitest) runs a synthetic WAV through the real engine and asserts the case detail.
10. No TODOs, stubs, mock data in the UI, or dead code. Comments appear only where the code is non-obvious.

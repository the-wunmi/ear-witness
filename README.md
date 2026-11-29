# Ear Witness

Recordings made near mains power pick up a faint hum at the grid frequency, and that frequency
wanders by a few millihertz from second to second, the same way across a whole grid. Ear Witness
extracts that hum (Electrical Network Frequency, ENF) from an uploaded recording or a pasted link
and reports:

1. **Grid**: 50 Hz or 60 Hz, decided from energy at the nominal frequency and its harmonics.
2. **Edits**: breaks in the hum trace (phase jumps, frequency jumps, gaps) that mark probable
   splices, with timestamps and confidence.
3. **Time**: where a public grid-frequency archive covers the grid, the UTC windows whose
   frequency curve matches the recording. When splices are found, each piece between them is
   matched on its own, so a cut can be measured ("about 2:00 appears to be missing").

"No ENF detected" is a first-class, explained result. Every case gets a shareable evidence card
with the spectrogram, ENF curve with error band, splice markers, the reference overlay, quality
metrics and a plain-language verdict that states its uncertainty.

## What it can and cannot tell you

- ENF identifies a grid, not a place within it.
- Missing hum is not evidence of fakery: battery devices, outdoor recording and heavy
  compression often remove it.
- Time matches are candidates ranked by similarity, not proof. Clips under about 5 minutes are
  usually reported as inconclusive. Public archives lag by weeks, and the station currently holds
  open archives only for 50 Hz grids (Great Britain and the Nordic grid); 60 Hz cases report that
  no reference is available.

## Architecture

| Path | What |
|------|------|
| `apps/api` | NestJS 11 on Fastify, Drizzle + SQLite (WAL) on the persistent disk, durable DB-backed job queue, pipeline `fetch → extract → analyze → match → verdict → render → archive → notify`, SSE progress, connectors through the Sprites gateway. Serves the web app on the same origin. |
| `apps/web` | React 19 + Vite + TanStack Query: submit page, live case page with the evidence card, case list. |
| `packages/enf` | Python ENF engine (uv): grid decision, harmonic-combined tracking, splice detection, reference matching, PNG rendering. CLI `enf` with a strict JSON contract. |
| `packages/grid-refs` | Python ingesters for GB NESO and Fingrid 1 s frequency archives into a compact per-day float32 format. CLI `gridrefs`. See `packages/grid-refs/SOURCES.md`. |
| `packages/contracts` | Zod schemas shared by API and web; `engine.schema.json` generated from them for the Python tests. |
| `deploy/` | Sprite setup and service scripts. |

`SPEC.md` is the full build specification.

### How it uses the Sprite

- **One persistent Sprite** runs everything. The database, uploads, evidence files and grid
  archives live under `DATA_DIR` on its persistent disk, so checkpoints capture them.
- **Reference station**: a scheduled, durable `refs.sync` job (every `REF_SYNC_INTERVAL_MIN`)
  downloads new archive months onto the disk, so matching runs offline against local data.
- **Sleep and wake**: the service owns the Sprite URL (`--http-port 8080`), so the Sprite sleeps
  when idle and any request wakes it. Queued jobs survive restarts and resume after a cold boot.
- **Tasks API**: each running case holds a task (`case-<slug>`, renewed every 4 minutes) and a
  reference sync holds `refsync`, through `/.sprite/api.sock`, so the Sprite is not paused
  mid-analysis. Outside a Sprite this is a no-op.
- **Connectors via the gateway**: Apify (media from social/video pages), Ollama Cloud or
  Anthropic (verdict wording, validated against the numbers, template fallback), Box (archive the
  evidence card) and Pushover (completion notification). Calls go to
  `https://api.sprites.dev/v1/gateway/<provider>/<connection>/…` with no credentials on the box.
  Each is optional; the core analysis needs none.

## Run locally

Requirements: Node 24+, pnpm, [uv](https://docs.astral.sh/uv/), ffmpeg.

```sh
pnpm install
pnpm build                       # contracts, Python envs (uv sync), API, web
packages/grid-refs/.venv/bin/gridrefs --refs-dir data/refs install-sample   # one real GB day
pnpm --filter @ear-witness/api db:migrate
pnpm --filter @ear-witness/api start        # http://localhost:8080 (API + web)
```

For UI work, `pnpm dev` runs the API and the Vite dev server (http://localhost:5173, proxying
`/api`). All settings are environment variables documented in `apps/api/.env.example`; copy it to
`apps/api/.env`. In local development connectors use `GATEWAY_MODE=direct` with
`<PROVIDER>_TOKEN`.

Checks:

```sh
pnpm test        # pytest (engine, ingesters) + vitest (contracts, API incl. real-engine and HTTP e2e, web)
pnpm lint
pnpm typecheck
```

The HTTP end-to-end test (`apps/api/test/e2e.http.test.ts`) starts the built server, uploads a
12-minute recording synthesised from the real GB reference day (7 minutes from 13:20:00 UTC, then
5 minutes from 13:29:00 UTC), follows the SSE stream and checks the evidence card: 50 Hz, one
splice at 7:00, both pieces placed to the second and the 2-minute cut measured.

## Deploy to a Sprite

From your machine, with the [Sprites CLI](https://docs.fly.io/sprites/quickstart) logged in:

```sh
sprite create ear-witness --skip-console
sprite use ear-witness
sprite exec -- git clone <your-repo-url> /home/sprite/ear-witness
sprite exec --dir /home/sprite/ear-witness -- bash deploy/setup.sh
sprite exec --dir /home/sprite/ear-witness -- bash deploy/services.sh
sprite url update --auth public
sprite url                                   # the public address
```

`deploy/setup.sh` is idempotent (re-run it after `git pull`). It installs ffmpeg and uv if
missing, syncs both Python projects, installs and builds the workspace, writes
`apps/api/.env` with `DATA_DIR=/home/sprite/ear-witness-data` and a generated `ADMIN_TOKEN`,
runs migrations, installs the sample reference day, runs an initial reference sync (about 70 MB
per source-month; `INITIAL_SYNC_DAYS`, default 62, or `SKIP_INITIAL_SYNC=1`) and the engine
self-test. `deploy/services.sh` registers one service, `ear-witness`, that owns port 8080; logs are
in `/.sprite/logs/services/ear-witness.log`.

After setup, set `PUBLIC_BASE_URL` in `apps/api/.env` to the Sprite URL and restart:
`sprite exec -- sprite-env services restart ear-witness`. Take a checkpoint once it works:
`sprite checkpoint create --comment "ear-witness ready"`.

### Connectors

Connect providers in the Sprites dashboard (Connectors), then enable them in `apps/api/.env`
and restart the service. Inside the Sprite, `GATEWAY_MODE` defaults to `sprite` and connection IDs
are discovered from `GET https://api.sprites.dev/v1/gateway/list`; set `<PROVIDER>_CONNECTION_ID`
to pin one.

| Connector | Settings |
|-----------|----------|
| Apify | `APIFY_ENABLED=true`; optionally `APIFY_ACTOR_ID`, `APIFY_INPUT_TEMPLATE` (`{{url}}` is the pasted link) |
| Ollama Cloud | `LLM_PROVIDER=ollama`, `OLLAMA_MODEL` (default `gpt-oss:120b`) |
| Anthropic | `LLM_PROVIDER=anthropic`, `ANTHROPIC_MODEL` |
| Box | `BOX_ENABLED=true`, `BOX_FOLDER_ID` |
| Pushover | `PUSHOVER_ENABLED=true`, `PUSHOVER_USER_KEY` |

`GET /api/config` shows which connectors are effectively enabled.

### Admin

`ADMIN_TOKEN` (in `apps/api/.env`) unlocks `POST /api/references/sync`,
`POST /api/cases/:slug/retry` and `DELETE /api/cases/:slug`, sent as
`Authorization: Bearer <token>`.

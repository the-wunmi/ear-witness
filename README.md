# Ear Witness

Recordings made near mains power pick up a faint hum at the grid frequency, and that frequency
wanders by a few millihertz from second to second, the same way across a whole grid. Ear Witness
extracts that hum (Electrical Network Frequency, ENF) from an uploaded recording or a pasted link
and reports:

1. **Grid**: 50 Hz or 60 Hz, decided from energy at the nominal frequency and its harmonics
   (100/150/200 Hz against 120/180/240 Hz). This is the most dependable result: a 60 Hz hum
   contradicts a claim that a clip was filmed in Kyiv.
2. **Edits**: breaks in the hum trace (phase jumps, frequency jumps, gaps) that mark probable
   splices, with timestamps and confidence.
3. **Time**: where a public grid-frequency archive covers the grid, the UTC windows whose
   frequency curve matches the recording. When splices are found, each piece between them is
   matched on its own, so a cut can be measured ("about 2:00 appears to be missing").

"No ENF detected" is a first-class, explained result, never a guess. Every case gets a shareable
evidence card (URL by unguessable slug) with the spectrogram around the hum band, the ENF curve
with error band, splice markers, the reference overlay, quality metrics, the raw JSON and a
plain-language verdict that states its uncertainty.

It runs on one [Fly.io Sprite](https://sprites.dev) that doubles as a grid reference station: it
keeps public grid-frequency archives on its persistent disk, so matching runs offline.

## What ENF can and cannot tell you

- ENF identifies a grid, not a place within it. Everyone on the Continental European grid, from
  Lisbon to Kyiv, shares one hum.
- Missing hum is not evidence of fakery. Battery devices, outdoor recording, noise suppression and
  heavy compression often remove it; most phone clips from social media contain none.
- Time matches are candidates ranked by similarity, not proof. Clips or stretches under about
  5 minutes are usually reported as inconclusive, because a short curve fits many places.
- Public archives lag: GB data is published monthly and Nordic data with a delay of weeks, so a
  recording from yesterday cannot be timed yet.
- The station holds open archives only for 50 Hz grids (Great Britain and the Nordic grid). A
  60 Hz case gets a grid call and an edit check, and reports that no reference is available.
- Small splices (a cut that happens to land at a matching phase and frequency) can be missed.
- The engine has been validated on synthetic recordings and on audio synthesised from real grid
  data, not on a corpus of real field recordings.

## Architecture

```
 browser ──HTTPS──▶ Sprite URL ──▶ service "ear-witness" (:8080, wakes the Sprite on request)
                                   │
                                   ├─ NestJS 11 / Fastify: REST + SSE, static web app
                                   ├─ SQLite (WAL) via Drizzle ── DATA_DIR on the persistent disk
                                   ├─ durable job queue (jobs table, leases, retries, resume on boot)
                                   │    case.process: fetch → extract → analyze → match → relate
                                   │                  → verdict → render → archive → notify
                                   │    refs.sync:    gridrefs sync (wall-clock schedule)
                                   ├─ ffmpeg (mono WAV, 1 kHz)  ├─ enf CLI (Python, JSON contract)
                                   ├─ gridrefs CLI (Python) ──▶ DATA_DIR/refs (float32 per UTC day)
                                   ├─ /.sprite/api.sock: tasks API holds the Sprite awake mid-job
                                   └─ https://api.sprites.dev/v1/gateway/… (connectors, no keys)
```

| Path | What |
|------|------|
| `apps/api` | NestJS 11 on Fastify, Drizzle + SQLite (WAL), durable DB-backed job queue with bounded concurrency, the case pipeline, SSE progress, rate limits, SSRF-guarded downloads, connectors through the Sprites gateway. Serves the web app on the same origin. |
| `apps/web` | React 19 + Vite + TanStack Query: submit page with an honest explainer, live case page with the evidence card, case list. |
| `packages/enf` | Python ENF engine (uv): grid decision, harmonic-combined tracking with sub-bin interpolation and error bars, splice detection, reference matching with significance, PNG rendering. CLI `enf` with a strict JSON contract. |
| `packages/grid-refs` | Ingesters for GB NESO and Fingrid 1 s frequency archives into a compact per-day float32 format. CLI `gridrefs`. Sources and licences: `packages/grid-refs/SOURCES.md`. |
| `packages/contracts` | Zod schemas shared by API and web; `engine.schema.json` is generated from them and the Python tests validate engine output against it. |
| `deploy/` | Sprite setup script, service definition, suggested egress policy. |
| `demo/` | Three committed demo recordings and the script that regenerates them. |

`SPEC.md` is the full build specification (data model, API, engine contract, pipeline rules).

### How it uses the Sprite

- **One persistent Sprite** runs everything. The database, uploads, evidence files and grid
  archives live under `DATA_DIR` (`/home/sprite/ear-witness-data`) on its persistent disk, so
  checkpoints capture them. No external database.
- **Reference station**: the service schedules a durable `refs.sync` job every
  `REF_SYNC_INTERVAL_MIN` (default 6 h). The schedule is kept in wall-clock time, so when the
  Sprite wakes after sleeping past the interval, a sync starts within 30 seconds. Each sync only
  downloads archive months the disk does not already hold.
- **Sleep and wake**: the service owns the Sprite URL (`--http-port 8080`), so the Sprite sleeps
  when idle and any request wakes it. Queued and interrupted jobs survive restarts and resume
  after a cold boot; finished steps are not redone.
- **Tasks API**: each running case holds a task (`case-<slug>`, renewed every 4 minutes) and a
  reference sync holds `refsync`, through `POST/DELETE http://sprite/v1/tasks` on
  `/.sprite/api.sock`, so the Sprite is not paused mid-analysis. Outside a Sprite this is a no-op.
- **Connectors via the gateway**: Apify (media from social and video pages), Ollama Cloud or
  Anthropic (verdict wording, checked against the numbers, template fallback), Box (archive the
  evidence card), Pushover (completion notification) and Pinecone (has this hum been heard
  before?). Calls go to
  `https://api.sprites.dev/v1/gateway/<provider>/<connection>/…` with no credentials on the box.
  Each is optional; the core analysis (uploads and direct media links) needs none.

## Run locally

Requirements: Node 24+, pnpm, [uv](https://docs.astral.sh/uv/), ffmpeg.

```sh
pnpm install
pnpm build                                   # contracts, Python envs (uv sync), API, web
packages/grid-refs/.venv/bin/gridrefs --refs-dir data/refs install-sample   # one real GB day
pnpm --filter @ear-witness/api db:migrate
pnpm --filter @ear-witness/api start         # http://localhost:8080 (API + web)
```

For UI work, `pnpm dev` runs the API and the Vite dev server (http://localhost:5173, proxying
`/api`). Every setting is an environment variable documented in `apps/api/.env.example`; copy it
to `apps/api/.env`. Locally, connectors use `GATEWAY_MODE=direct` with `<PROVIDER>_TOKEN`.

Checks:

```sh
pnpm test          # pytest (engine, ingesters) + vitest (contracts, API, web)
pnpm lint          # eslint + ruff
pnpm typecheck
pnpm format:check
```

The API suite includes two end-to-end tests that use the real engine. `e2e.http.test.ts` starts
the built server, uploads a 12-minute recording synthesised from the real GB reference day,
follows the SSE stream and checks the evidence card: 50 Hz, one splice at 7:00, both pieces placed
to the second and the 2-minute cut measured.

## Demo

`demo/assets/` holds three recordings, regenerated deterministically by
`packages/enf/.venv/bin/python demo/make_assets.py`:

| File | What it is | What Ear Witness should say |
|------|------------|-----------------------------|
| `01-kyiv-claim.flac` | 4 min of room tone with a 60 Hz hum | 60 Hz grid with high confidence, which contradicts "filmed in Kyiv" (Ukraine is on the 50 Hz European grid); no 60 Hz reference, so no time match |
| `02-interview-cut.flac` | 12 min whose hum follows the committed GB reference for 2026-10-15: 7 min recorded from 13:20:00 UTC, then 5 min from 13:29:00 UTC. The cut is not marked in the file. | 50 Hz; one probable splice at 7:00; piece by piece, 0:00–7:00 matches 13:20:00 UTC and 7:00–12:00 matches 13:29:00 UTC, so about 2:00 appears to be missing |
| `03-street-battery.flac` | 2 min of noise, no hum | "No ENF detected", explained, with a note that this says nothing about authenticity |

With the server running (locally after `install-sample`, or on the Sprite):

```sh
demo/run-demo.sh                        # or: demo/run-demo.sh https://<your-sprite-url>
```

It uploads all three and prints the case URLs. Each case finishes in about 3 to 5 seconds on a laptop; allow longer on a small Sprite.

### Two-minute demo script

1. **0:00 Hook.** Home page. "Every recording made near a power socket hears the grid. The grid's
   frequency wanders, and every outlet on that grid wanders together. Ear Witness listens for it."
2. **0:15 Grid call.** Upload `01-kyiv-claim.flac` titled "Claimed: filmed in Kyiv". The timeline
   moves through fetch, extract, analyze. The grid panel says 60 Hz with harmonics at 120/180/240
   Hz. "Kyiv is on a 50 Hz grid. Whatever this is, it wasn't recorded on Ukrainian mains."
3. **0:40 Blind splice.** Upload `02-interview-cut.flac`, "said to be unedited". The ENF curve
   shows one splice marker at 7:00 (phase jump, high confidence). "Nobody told it where the cut is."
4. **1:05 Time match.** Scroll to Time. The overlay lays the recording's hum over the GB grid
   frequency. Piece by piece: 0:00–7:00 at 13:20:00 UTC on 15 October, 7:00–12:00 at 13:29:00.
   "Two minutes are missing, and we can say which two."
5. **1:25 Honesty.** Upload `03-street-battery.flac`: "No ENF detected", with the reasons.
   Then open the verdict text on case 2: every claim carries its confidence and caveats.
6. **1:40 The Sprite.** Show the Station panel: archives on the Sprite's disk, last sync, next
   sync. "One Sprite: it sleeps when idle, wakes on a request, holds itself awake with the tasks
   API while it works, and reaches Apify, Ollama, Box and Pushover through the gateway without a
   single key on the machine." End on the shareable case URL.

## Deploy to a Sprite

Everything below runs from your machine. Replace `<your-repo-url>` with this repository's Git
URL (or use the `sprite file push` variant).

### 1. CLI and Sprite

```sh
curl -fsSL https://sprites.dev/install.sh | sh
sprite login
sprite create ear-witness --skip-console --label ear-witness
sprite use ear-witness
```

### 2. Code, setup, service

```sh
sprite exec -- git clone <your-repo-url> /home/sprite/ear-witness
# Without a remote: git archive -o /tmp/ew.tar.gz HEAD
#   sprite file push /tmp/ew.tar.gz /home/sprite/ew.tar.gz
#   sprite exec -- bash -c 'mkdir -p ~/ear-witness && tar -xzf ~/ew.tar.gz -C ~/ear-witness'

sprite exec --dir /home/sprite/ear-witness -- bash deploy/setup.sh
sprite exec --dir /home/sprite/ear-witness -- bash deploy/services.sh
```

`deploy/setup.sh` is idempotent: re-run it after `git pull` to rebuild and migrate. It checks
for Node 24, installs ffmpeg and uv if missing, syncs both Python projects, installs and builds
the workspace, writes `apps/api/.env` once (with `DATA_DIR=/home/sprite/ear-witness-data` and a
generated `ADMIN_TOKEN`), runs migrations, installs the sample reference day, runs an initial
reference sync (about 70 MB per source-month; `INITIAL_SYNC_DAYS`, default 62, or
`SKIP_INITIAL_SYNC=1`) and the engine self-test.

`deploy/services.sh` registers one service, `ear-witness`, that owns port 8080 and runs the
API, worker, reference sync schedule and web app. Logs: `/.sprite/logs/services/ear-witness.log`.

### 3. URL

```sh
sprite url update --auth public        # anyone with the link can open case pages
sprite url                             # prints the address
sprite exec -- bash -c 'sed -i "s|^PUBLIC_BASE_URL=.*|PUBLIC_BASE_URL=https://<sprite-url>|" ~/ear-witness/apps/api/.env'
sprite exec -- sprite-env services restart ear-witness
curl https://<sprite-url>/api/health
sprite checkpoint create --comment "ear-witness ready"
```

`PUBLIC_BASE_URL` is used in notifications and archived evidence links. Destructive endpoints
(`POST /api/references/sync`, `POST /api/cases/:slug/retry`, `DELETE /api/cases/:slug`) need
`Authorization: Bearer <ADMIN_TOKEN>`; read it with
`sprite exec -- grep ADMIN_TOKEN /home/sprite/ear-witness/apps/api/.env`.

### 4. Egress policy (recommended)

`deploy/network-policy.json` allows the Sprites defaults (GitHub, npm, PyPI, major AI APIs), the
gateway, the two archive hosts and the installer hosts used by `setup.sh`. A Sprite cannot change
its own policy; set it from outside through the Sprites API or dashboard. Two choices:

- **Strict** (as committed): uploads and connector-fetched media work; pasting a direct media
  link only works for allowed hosts.
- **Open downloads**: add `{ "domain": "*", "action": "allow" }` so any direct media link can be
  fetched. The app still refuses private and loopback addresses itself (checked on every
  redirect and on the connected address).

### 5. Connectors (optional)

1. In the Sprites dashboard, open **Connectors → Add connection** for each provider you want.
2. In each connector's **Access Configuration**, grant this Sprite only: **Name Prefix**
   `ear-witness`, or **Sprite Labels** `ear-witness` (the label set by `sprite create` above).
   Avoid "Allow all sprites".
3. Enable it in `apps/api/.env` and restart the service. Inside the Sprite `GATEWAY_MODE`
   defaults to `sprite`: the app calls `GET https://api.sprites.dev/v1/gateway/list` once, reads
   its `connections` (each with an `id` and `provider`), and sends requests to
   `https://api.sprites.dev/v1/gateway/<provider>/<id>` (or the connection's `gateway_base_url`
   when it has one) with no Authorization header. When a provider has several connections, one
   with an access policy (Sprite labels or a name prefix) is preferred. Check what it sees:

   ```sh
   sprite exec -- curl -s https://api.sprites.dev/v1/gateway/list
   curl https://<sprite-url>/api/config      # which connectors are effectively enabled
   ```

   To pin a connection instead of discovering it, set `<PROVIDER>_CONNECTION_ID`, or
   `<PROVIDER>_GATEWAY_BASE_URL` to the exact `gateway_base_url` from the list.

| Connector | Dashboard | `apps/api/.env` |
|-----------|-----------|-----------------|
| Apify | Apify (API token) | `APIFY_ENABLED=true`; optionally `APIFY_ACTOR_ID`, `APIFY_INPUT_TEMPLATE` (`{{url}}` is the pasted link) |
| Ollama Cloud | Ollama (API key) | `LLM_PROVIDER=ollama`, `OLLAMA_MODEL` (default `gpt-oss:120b`) |
| Anthropic | Anthropic (API key) | `LLM_PROVIDER=anthropic`, `ANTHROPIC_MODEL` |
| Box | Box (OAuth) | `BOX_ENABLED=true`, `BOX_FOLDER_ID` (cases go to `<folder>/<slug>/`); for intake, `BOX_INBOX_FOLDER_ID` and optionally `BOX_POLL_SEC` (see below) |
| Pushover | Custom API: base URL `https://api.pushover.net`, token = your Pushover application token, auth method `query_param` with parameter name `token` | `PUSHOVER_ENABLED=true`, `PUSHOVER_USER_KEY`, and `PUSHOVER_GATEWAY_BASE_URL` = that connection's `gateway_base_url` |
| Pinecone | Pinecone (API key) | `PINECONE_ENABLED=true`; optionally `PINECONE_INDEX` (default `ear-witness-hum`) |

**Pinecone: heard before?** Each analysed recording's hum trace is cut into two-minute windows
(one every 3 s), and each window, mean removed and scaled to unit length, is stored as a
120-value vector in a Pinecone serverless index, with the case, the window's start second, the
grid (50 or 60 Hz) and the time it was stored. No language model is involved: the hum curve is
the vector. For every new case, up to 24 of its windows query the index (same grid only, the case
itself excluded); an earlier case that several windows point to at one consistent offset is then
checked on the station by lining the two traces up and measuring the shared stretch. The report
gets a short "Heard before" section only when a stretch of at least three minutes holds up
("the hum from 3:10 to 9:40 matches case … from 0:00 to 6:30"), which flags a re-upload, a re-cut
or a second recording of the same moment on the same grid. It shows shared hum, not which came
first. The index is created on first use (120 dimensions, cosine, `aws`/`us-east-1`, which the
free Starter plan allows); the gateway refuses to delete or reconfigure indexes, so if
`PINECONE_INDEX` names an index of another shape the step fails with a message and the case
carries on. Vectors of a deleted case stay in the index but can no longer be reported, because
the station only reports cases it still holds. Locally, `GATEWAY_MODE=direct` with
`PINECONE_TOKEN` uses the API key directly.

**Box intake.** Set `BOX_INBOX_FOLDER_ID` to a Box folder (the number at the end of its Box URL,
e.g. `https://app.box.com/folder/123456789012`) and Ear Witness watches it: drop a recording
there and it opens a case on its own, titled with the file name, and comments on the file with
the report link, then again with the headline when the report is finished (starting
"Contradicts the claim:" when it does). Write a claim in the file's Box description if you want
one checked, in plain words: a country ("Germany", "UK", or a code after `place:`), "unedited",
and a time ("2026-10-15 12:00-16:00 UTC", or just a date). Anything else there is ignored. The
same file is read once; upload a new version to check it again. Files over 64 MiB (the
connector's download limit) and anything that is not audio or video are skipped. The inbox is
scanned on boot, every `BOX_POLL_SEC` seconds (default 120, 0 = off) while the Sprite is awake,
and on `POST /api/box/hook`, which anything can call (the body is ignored) to wake the Sprite and
prompt a scan. On boot, with an https `PUBLIC_BASE_URL`, the app tries to register a Box webhook
pointing at that hook; if Box or the gateway refuses, it logs once and relies on polling. Force a
scan with `curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<sprite-url>/api/box/scan`.
If the gateway hands Box's download redirect back rather than following it, the Sprite fetches
from `*.boxcloud.com`, which `deploy/network-policy.json` allows.

Restart after editing: `sprite exec -- sprite-env services restart ear-witness`.

### Operating

- Logs: `sprite exec -- tail -f /.sprite/logs/services/ear-witness.log`
- Station status: `curl https://<sprite-url>/api/references`
- Force a reference sync:
  `curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://<sprite-url>/api/references/sync`
- Update: `sprite exec --dir /home/sprite/ear-witness -- bash -c 'git pull && bash deploy/setup.sh'`
  then restart the service.
- The Sprite only runs while something wakes it. To keep the archive current without visitors,
  have any scheduler request `https://<sprite-url>/api/health` daily; the sync that is due starts
  within 30 seconds and holds the Sprite awake until it finishes.

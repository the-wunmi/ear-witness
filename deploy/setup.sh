#!/usr/bin/env bash
# Prepares a Sprite (or any Linux/macOS box) to run Ear Witness from this checkout.
# Idempotent: safe to re-run after `git pull` to rebuild and migrate.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${DATA_DIR:-$HOME/ear-witness-data}"
ENV_FILE="$REPO/apps/api/.env"
cd "$REPO"

step() { printf '\n== %s\n' "$*"; }

step "Checking Node.js (>= 24)"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 24 ]; then
  echo "Node.js 24 or newer is required (found: $(node -v 2>/dev/null || echo none))." >&2
  echo "Install it first, e.g.: curl -fsSL https://fnm.vercel.app/install | bash && fnm install 24 && fnm default 24" >&2
  exit 1
fi

step "Installing ffmpeg if missing"
if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
  if command -v apt-get >/dev/null; then
    sudo apt-get update -y && sudo apt-get install -y --no-install-recommends ffmpeg
  else
    echo "ffmpeg is missing and apt-get is unavailable; install ffmpeg manually." >&2
    exit 1
  fi
fi

step "Installing uv if missing"
if ! command -v uv >/dev/null; then
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

step "Python engine and reference ingesters"
(cd packages/enf && uv sync --frozen)
(cd packages/grid-refs && uv sync --frozen)

step "pnpm and JavaScript dependencies"
if ! command -v pnpm >/dev/null; then
  corepack enable --install-directory "$HOME/.local/bin" pnpm
  export PATH="$HOME/.local/bin:$PATH"
fi
pnpm install --frozen-lockfile

step "Building contracts, API and web app"
pnpm build

step "Writing $ENV_FILE (kept if it already exists)"
mkdir -p "$DATA_DIR"
if [ ! -f "$ENV_FILE" ]; then
  ADMIN_TOKEN="$(node -e 'console.log(require("node:crypto").randomBytes(24).toString("base64url"))')"
  cat > "$ENV_FILE" <<ENV
NODE_ENV=production
PORT=8080
DATA_DIR=$DATA_DIR
PUBLIC_BASE_URL=${PUBLIC_BASE_URL:-http://localhost:8080}
ADMIN_TOKEN=$ADMIN_TOKEN
# Connectors are reached through the Sprites gateway; enable the ones connected in the dashboard.
APIFY_ENABLED=false
LLM_PROVIDER=none
BOX_ENABLED=false
PUSHOVER_ENABLED=false
ENV
  chmod 600 "$ENV_FILE"
  echo "Created $ENV_FILE (ADMIN_TOKEN generated; see the file)."
fi

step "Database migrations"
(cd apps/api && node --env-file="$ENV_FILE" dist/db/migrate.js)

step "Reference station: sample day and recent public archives"
GRIDREFS="$REPO/packages/grid-refs/.venv/bin/gridrefs"
"$GRIDREFS" --refs-dir "$DATA_DIR/refs" install-sample >/dev/null
if [ "${SKIP_INITIAL_SYNC:-0}" != "1" ]; then
  # First sync downloads roughly 70 MB per source-month; later syncs only fetch new months.
  "$GRIDREFS" --refs-dir "$DATA_DIR/refs" sync --lookback-days "${INITIAL_SYNC_DAYS:-62}" \
    > "$DATA_DIR/initial-sync.json"
  echo "Sync result written to $DATA_DIR/initial-sync.json"
fi
"$GRIDREFS" --refs-dir "$DATA_DIR/refs" list >/dev/null

step "Engine self-test"
"$REPO/packages/enf/.venv/bin/enf" selftest >/dev/null && echo "selftest passed"

printf '\nSetup complete. Next: deploy/services.sh\n'

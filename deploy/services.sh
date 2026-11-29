#!/usr/bin/env bash
# Registers Ear Witness as a Sprite service. Run inside the Sprite after deploy/setup.sh.
#
# One service owns the Sprite URL (port 8080) and is started on any incoming request, so the
# Sprite can sleep when idle. The reference sync loop runs inside it: a wall-clock schedule
# (REF_SYNC_INTERVAL_MIN) enqueues a durable `refs.sync` job, which holds the Sprite awake through
# the tasks API while it downloads. A separate service would not help: services without an HTTP
# port neither keep the Sprite awake nor wake it, and one writer keeps the archive, its index and
# the sync status in the database in agreement. When the Sprite wakes after sleeping past the
# interval, the schedule notices within 30 s and syncs.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v sprite-env >/dev/null; then
  echo "sprite-env not found: run this inside a Sprite (sprite console, or sprite exec)." >&2
  exit 1
fi

if sprite-env services list 2>/dev/null | grep -q '\bear-witness\b'; then
  sprite-env services delete ear-witness
fi
sprite-env services create ear-witness \
  --cmd /bin/bash \
  --args "$REPO/deploy/run-app.sh" \
  --dir "$REPO/apps/api" \
  --http-port 8080 \
  --duration 10s

sprite-env services list

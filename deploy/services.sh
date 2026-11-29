#!/usr/bin/env bash
# Registers Ear Witness as a Sprite service. Run inside the Sprite after deploy/setup.sh.
#
# One service owns the Sprite URL (port 8080) and is started on any incoming request, so the
# Sprite can sleep when idle. The reference ingester runs inside it as a durable, scheduled job
# (REF_SYNC_INTERVAL_MIN) that holds the Sprite awake through the tasks API while it downloads;
# keeping one writer means the archive, its index and the sync status in the database agree.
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

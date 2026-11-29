#!/usr/bin/env bash
# Service entrypoint: the API, job worker, reference-sync scheduler and static web app, on :8080.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.local/bin:$PATH"
cd "$REPO/apps/api"
exec node --env-file-if-exists=.env dist/main.js

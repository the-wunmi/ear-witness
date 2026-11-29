#!/usr/bin/env bash
# Uploads the three demo recordings to a running Ear Witness and prints each case URL.
# Usage: demo/run-demo.sh [base-url]     (default http://localhost:8080)
set -euo pipefail
BASE="${1:-http://localhost:8080}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/assets"

upload() {
  local file="$1" title="$2"
  shift 2
  local extra=()
  for kv in "$@"; do extra+=(--form-string "$kv"); done
  curl -fsS -X POST "$BASE/api/cases/upload" \
    --form-string "title=$title" \
    ${extra[@]+"${extra[@]}"} \
    -F "file=@$DIR/$file;type=audio/flac" |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const c=JSON.parse(s);console.log(`${process.argv[1]}/cases/${c.slug}`)})' "$BASE"
}

upload 01-kyiv-claim.flac 'Test signal: 60 Hz hum, claimed to be from Ukraine' claimPlace=UA
upload 02-interview-cut.flac 'Test signal: 12 minutes with a cut at 7:00, claimed unedited' \
  claimPlace=GB claimUnedited=true
upload 03-street-battery.flac 'Test signal: no mains hum'

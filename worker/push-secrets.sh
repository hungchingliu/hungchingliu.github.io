#!/usr/bin/env bash
set -euo pipefail

# Reads Spotify credentials from the repo's root .env and uploads them
# as encrypted Cloudflare Worker secrets without printing secret values.
ROOT_ENV="$(cd "$(dirname "$0")/.." && pwd)/.env"

if [[ ! -f "$ROOT_ENV" ]]; then
  echo "Error: $ROOT_ENV not found." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ROOT_ENV"
set +a

KEYS=(
  SPOTIFY_CLIENT_ID
  SPOTIFY_CLIENT_SECRET
  SPOTIFY_REFRESH_TOKEN
)

cd "$(dirname "$0")"

for key in "${KEYS[@]}"; do
  val="${!key:-}"
  if [[ -z "$val" ]]; then
    echo "Skipping $key (not set in .env)"
    continue
  fi
  echo "Uploading secret: $key"
  printf '%s' "$val" | npx wrangler secret put "$key" >/dev/null
done

echo "Done! All configured Spotify secrets uploaded to Cloudflare Worker."

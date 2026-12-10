#!/usr/bin/env bash
# Make sure postgres is healthy and both migration services have exited 0.
# Brings up only postgres + liquibase + impact-assessor-migration if needed.
# Exit 0 = ready. Non-zero = stop and tell the user (never rebuild a schema by hand).
set -euo pipefail
cd "$(dirname "$0")/../../../.."
if ! docker compose ps postgres --format '{{.Health}}' 2>/dev/null | grep -q healthy; then
  docker compose up -d --wait postgres liquibase impact-assessor-migration || true
fi
docker compose ps postgres --format '{{.Health}}' | grep -q healthy || { echo "postgres is not healthy" >&2; exit 1; }
for svc in liquibase impact-assessor-migration; do
  code=$(docker compose ps -a "$svc" --format '{{.ExitCode}}' | head -1)
  state=$(docker compose ps -a "$svc" --format '{{.State}}' | head -1)
  if [ "$state" != "exited" ] || [ "$code" != "0" ]; then
    echo "$svc: state=$state exit=$code (schema may be half-applied)" >&2; exit 1
  fi
done
echo "ready: postgres healthy, liquibase and impact-assessor-migration exited 0"

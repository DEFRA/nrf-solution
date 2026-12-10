#!/usr/bin/env bash
# Run SQL against the local-dev Postgres (one container hosting nrf_backend and nrf_impact).
# Usage: tools/db/psql.sh <database> "<sql>" [extra psql flags]
# Run from anywhere; it cds to the nrf-solution root. Output is pipe-separated, unaligned, no header
# separators (-t -A -F '|'), ready to split.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: psql.sh <nrf_backend|nrf_impact> \"<sql>\"" >&2; exit 2; }
db=$1; sql=$2; shift 2
cd "$(dirname "$0")/../../../.."
exec docker compose exec -T postgres psql -U postgres -d "$db" -t -A -F '|' -c "$sql" "$@"

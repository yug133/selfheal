#!/usr/bin/env bash
# Ground-truth availability watcher, independent of the self-healing system.
# Polls a URL 4 times a second and records the HTTP status code.
#   ./watch.sh http://192.168.122.11/ results/watch-node1.csv
set -uo pipefail
URL="${1:?usage: watch.sh <url> [out.csv]}"
OUT="${2:-$(dirname "$0")/results/watch-$(date +%Y%m%d-%H%M%S).csv}"
mkdir -p "$(dirname "$OUT")"
[[ -f "$OUT" ]] || echo "ts,code" > "$OUT"
echo "watching $URL -> $OUT (Ctrl+C to stop)"
while true; do
    ts="$(date -u +%Y-%m-%dT%H:%M:%S.%3N+00:00)"
    code="$(curl -s -o /dev/null -m 2 -w '%{http_code}' "$URL")"
    echo "$ts,$code" >> "$OUT"
    sleep 0.25
done

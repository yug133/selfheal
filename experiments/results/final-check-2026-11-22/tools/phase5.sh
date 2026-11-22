#!/usr/bin/env bash
# Phase 5 regression run into FC/phase5 (never the run-2 files).
set -euo pipefail
FC="$(cd "$(dirname "$0")/.." && pwd)"; P="$FC/phase5"; EXP="$FC/../.."
export INJECT_LOG="$P/injections.csv"
cd "$EXP"
python3 "$FC/tools/clock_offset.py" | tee "$P/clock-before.txt"
chronyc tracking | grep -E "System time|RMS" >> "$P/clock-before.txt" || true
./watch.sh http://192.168.122.11/ "$P/watch-node1.csv" > /dev/null & W1=$!
./watch.sh http://192.168.122.11/app/ "$P/watch-app-node1.csv" > /dev/null & W2=$!
trap 'kill $W1 $W2 2>/dev/null || true' EXIT
sleep 5
echo "== crash-nginx $(date -u +%T)"; ./run_trials.sh crash-nginx node1 5 110
echo "== hang-backend $(date -u +%T)"; ./run_trials.sh hang-backend node1 5 110
echo "== brute $(date -u +%T)"; ./run_trials.sh brute node1 3 60
echo "== cpu-spike $(date -u +%T)"; ./run_trials.sh cpu-spike node2 3 30
sleep 5
python3 "$FC/tools/clock_offset.py" | tee "$P/clock-after.txt"
chronyc tracking | grep -E "System time|RMS" >> "$P/clock-after.txt" || true
echo "== done $(date -u +%T)"

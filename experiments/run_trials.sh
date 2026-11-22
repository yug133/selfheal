#!/usr/bin/env bash
# Repeat one fault N times, resetting between trials.
#   ./run_trials.sh crash-nginx node1 10 90
#
# Spacing note: the circuit breaker opens after 3 automatic recoveries of the same target
# within 300 s. Keep spacing >= 110 s for repeatable recovery trials, or the 4th trial
# will (correctly) be escalated instead of recovered.
set -euo pipefail
FAULT="${1:?usage: run_trials.sh <fault> <node> <count> <spacing_s> [label]}"
NODE="${2:?}" COUNT="${3:?}" SPACING="${4:?}" LABEL="${5:-auto}"
DIR="$(cd "$(dirname "$0")" && pwd)"
for i in $(seq 1 "$COUNT"); do
    echo "--- trial $i/$COUNT"
    "$DIR/inject.sh" "$FAULT" "$NODE" "$LABEL"
    sleep "$SPACING"
    # For brute force, stop the attacker (node2) BEFORE unblocking it on the target,
    # otherwise its retries slip through the moment the block is removed.
    if [[ "$FAULT" == brute ]]; then "$DIR/reset.sh" node2 >/dev/null; fi
    "$DIR/reset.sh" "$NODE" >/dev/null
    sleep 5
done
echo "done. Analyse with: python3 $DIR/report.py"

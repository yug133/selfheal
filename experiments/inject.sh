#!/usr/bin/env bash
# Inject one fault and log the injection time (taken on the node itself, NTP-synced).
#
#   ./inject.sh <fault> [node] [label]
#
# faults: crash-nginx  stop-nginx  crash-backend  hang-backend  break-nginx
#         brute  stop-agent  cpu  cpu-spike
# label:  free text recorded with the trial, e.g. "auto" (default) or "manual" for the baseline runs
set -euo pipefail
FAULT="${1:?usage: inject.sh <fault> [node] [label]}"
NODE="${2:-node1}"
LABEL="${3:-auto}"
declare -A IP=([node1]=192.168.122.11 [node2]=192.168.122.12)
TARGET_IP="${IP[$NODE]:?unknown node $NODE}"
RUN_ON="$TARGET_IP"
DIR="$(cd "$(dirname "$0")" && pwd)"
# INJECT_LOG=/path/to/file.csv redirects the log (used to keep new runs away from the run-2 files)
LOG="${INJECT_LOG:-$DIR/results/injections.csv}"
mkdir -p "$(dirname "$LOG")"
[[ -f "$LOG" ]] || echo "fault,node,label,injected_at" > "$LOG"

STAMP='date -u +%Y-%m-%dT%H:%M:%S.%3N+00:00'
case "$FAULT" in
  crash-nginx)   CMD="$STAMP; sudo kill -9 \$(cat /run/nginx.pid)" ;;
  stop-nginx)    CMD="$STAMP; sudo systemctl stop nginx" ;;
  crash-backend) CMD="$STAMP; sudo kill -9 \$(systemctl show -p MainPID --value demo-backend)" ;;
  hang-backend)  CMD="$STAMP; sudo kill -STOP \$(systemctl show -p MainPID --value demo-backend)" ;;
  break-nginx)   CMD="echo 'this is not valid nginx config;' | sudo tee /etc/nginx/conf.d/zz-broken.conf >/dev/null; $STAMP; sudo kill -9 \$(cat /run/nginx.pid)" ;;
  stop-agent)    CMD="$STAMP; sudo systemctl stop selfheal-agent" ;;
  cpu)           CMD="$STAMP; nohup stress-ng --cpu 0 --timeout 60s >/dev/null 2>&1 </dev/null &" ;;
  cpu-spike)     CMD="$STAMP; stress-ng --cpu 0 --timeout 5s >/dev/null 2>&1" ;;
  brute)
    # The attack runs FROM node2 AGAINST $NODE (never from the laptop: the laptop must not get blocked).
    [[ "$NODE" != node2 ]] || { echo "brute: target must not be node2 (node2 is the attacker)" >&2; exit 1; }
    RUN_ON="${IP[node2]}"
    CMD="printf 'wrong-guess-%s\n' \$(seq 1 60) > /tmp/selfheal-pw.txt; $STAMP; nohup timeout 120 hydra -l yug -P /tmp/selfheal-pw.txt -t 4 -I ssh://$TARGET_IP >/dev/null 2>&1 </dev/null &" ;;
  *) echo "unknown fault: $FAULT" >&2; exit 1 ;;
esac

TS="$(ssh -o BatchMode=yes -o ConnectTimeout=5 "yug@$RUN_ON" "$CMD" | sed -n 1p)"
echo "$FAULT,$NODE,$LABEL,$TS" >> "$LOG"
echo "injected $FAULT on $NODE at $TS ($LABEL)"

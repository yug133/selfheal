#!/usr/bin/env bash
# Start the controller on the libvirt network address only (not exposed on Wi-Fi).
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -d .venv ]]; then
    python3 -m venv .venv
    .venv/bin/pip install -q -r requirements.txt
fi
if [[ ! -f config.json ]]; then
    echo "config.json missing: copy config.example.json to config.json and fill in the token hashes" >&2
    exit 1
fi
exec .venv/bin/uvicorn app:app --host "${HOST:-192.168.122.1}" --port "${PORT:-8001}" --no-access-log --timeout-graceful-shutdown 2

#!/usr/bin/env bash
# Put a node back into a clean, healthy state after an experiment. Safe to run any time.
#   ./reset.sh node1        ./reset.sh all        AGENT=off ./reset.sh node1
set -euo pipefail
declare -A IP=([node1]=192.168.122.11 [node2]=192.168.122.12)
NODES=("$@"); [[ ${#NODES[@]} -gt 0 && "${NODES[0]}" != all ]] || NODES=(node1 node2)

read -r -d '' CMD <<'EOF' || true
sudo rm -f /etc/nginx/conf.d/zz-broken.conf
pkill -f '[s]tress-ng' 2>/dev/null || true
pkill -f '[h]ydra' 2>/dev/null || true
if systemctl cat demo-backend >/dev/null 2>&1; then
    pid=$(systemctl show -p MainPID --value demo-backend)
    [ "${pid:-0}" -gt 0 ] && sudo kill -CONT "$pid" 2>/dev/null || true
    curl -s -m 2 -o /dev/null http://127.0.0.1:8080/ || sudo systemctl restart demo-backend
fi
systemctl is-active --quiet nginx || sudo systemctl restart nginx
for ip in $(sudo ufw status | awk '$1=="22/tcp" && $2=="DENY" {print $3}'); do
    sudo ufw delete deny from "$ip" to any port 22 proto tcp >/dev/null && echo "unblocked $ip"
done
sudo systemctl reset-failed 2>/dev/null || true
systemctl is-active --quiet selfheal-agent || sudo systemctl start selfheal-agent
echo "$(hostname): nginx=$(systemctl is-active nginx) agent=$(systemctl is-active selfheal-agent)"
EOF

# AGENT=off ./reset.sh node1   -> leave the agent stopped (used for the systemd / Monit baselines)
if [[ "${AGENT:-on}" == off ]]; then
    CMD="${CMD/systemctl is-active --quiet selfheal-agent || sudo systemctl start selfheal-agent/true}"
fi

for n in "${NODES[@]}"; do
    ssh -o BatchMode=yes -o ConnectTimeout=5 "yug@${IP[$n]:?unknown node $n}" "$CMD"
done

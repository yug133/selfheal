#!/usr/bin/env bash
# Install the self-healing agent on a managed node. Run from the copied agent/ folder:
#
#   sudo ./install.sh --node node1 --token <TOKEN> --services nginx,demo-backend --demo-backend --lab-operator yug
#   sudo ./install.sh --node node2 --token <TOKEN> --services nginx --lab-operator yug
#
# --demo-backend   also installs the demo backend + nginx /app/ proxy (node1)
# --lab-operator   gives that login user passwordless sudo for the fault-injection commands only
set -euo pipefail

NODE="" TOKEN="" SERVICES="nginx" DEMO=0 OPERATOR=""
CONTROLLER="http://192.168.122.1:8001"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --node) NODE="$2"; shift 2 ;;
        --token) TOKEN="$2"; shift 2 ;;
        --services) SERVICES="$2"; shift 2 ;;
        --controller) CONTROLLER="$2"; shift 2 ;;
        --demo-backend) DEMO=1; shift ;;
        --lab-operator) OPERATOR="$2"; shift 2 ;;
        *) echo "unknown option $1" >&2; exit 1 ;;
    esac
done
[[ $EUID -eq 0 ]] || { echo "run with sudo" >&2; exit 1; }
[[ -n "$NODE" && -n "$TOKEN" ]] || { echo "--node and --token are required" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
IFS=',' read -ra SVC <<< "$SERVICES"
for s in "${SVC[@]}"; do
    [[ "$s" =~ ^[A-Za-z0-9@._-]+$ ]] || { echo "bad service name: $s" >&2; exit 1; }
done
CONTROLLER_IP="$(echo "$CONTROLLER" | sed -E 's#^[a-z]+://([^:/]+).*#\1#')"

echo "==> packages"
apt-get install -y -q python3-psutil ufw >/dev/null

echo "==> service account 'selfheal' (no login shell, can read the journal)"
id selfheal >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin selfheal
usermod -aG systemd-journal selfheal

echo "==> files"
install -d -m 0755 /opt/selfheal-agent
install -m 0755 -o root -g root "$HERE/agent.py" /opt/selfheal-agent/agent.py
install -d -m 0750 -o root -g selfheal /etc/selfheal
python3 - "$NODE" "$CONTROLLER" "$TOKEN" "$SERVICES" "$CONTROLLER_IP" > /etc/selfheal/agent.json <<'PY'
import json, sys
node, controller, token, services, cip = sys.argv[1:]
svc = [s for s in services.split(",") if s]
print(json.dumps({"node": node, "controller": controller, "token": token,
                  "services": svc, "allowed_restart": svc, "never_block": [cip],
                  "report_interval_s": 3, "poll_interval_s": 2, "ssh_window_s": 60}, indent=2))
PY
chown root:selfheal /etc/selfheal/agent.json
chmod 0640 /etc/selfheal/agent.json          # token readable by root and the agent only
echo "$CONTROLLER_IP" > /etc/selfheal/never-block
chmod 0644 /etc/selfheal/never-block
install -m 0755 -o root -g root "$HERE/selfheal-block-ip" /usr/local/sbin/selfheal-block-ip

echo "==> sudoers: exactly these commands, nothing else"
TMP="$(mktemp)"
{
    echo "# Managed by selfheal install.sh. The agent may run exactly these commands as root."
    printf 'Cmnd_Alias SELFHEAL_RESTART = '
    first=1
    for s in "${SVC[@]}"; do
        [[ $first -eq 1 ]] || printf ', '
        printf '/usr/bin/systemctl restart %s' "$s"; first=0
    done
    echo
    echo "Cmnd_Alias SELFHEAL_BLOCK = /usr/local/sbin/selfheal-block-ip"
    echo "selfheal ALL=(root) NOPASSWD: SELFHEAL_RESTART, SELFHEAL_BLOCK"
} > "$TMP"
visudo -cf "$TMP" >/dev/null
install -m 0440 -o root -g root "$TMP" /etc/sudoers.d/selfheal-agent
rm -f "$TMP"

if [[ -n "$OPERATOR" ]]; then
    echo "==> lab operator '$OPERATOR': passwordless sudo for fault-injection commands only"
    TMP="$(mktemp)"
    cat > "$TMP" <<EOF
# Lab fault-injection harness (isolated lab only). Lets the experiment scripts run without a password prompt.
Cmnd_Alias LAB_FAULTS = /usr/bin/kill, /usr/bin/systemctl, /usr/sbin/ufw, \\
    /usr/bin/tee /etc/nginx/conf.d/zz-broken.conf, /usr/bin/rm -f /etc/nginx/conf.d/zz-broken.conf
$OPERATOR ALL=(root) NOPASSWD: LAB_FAULTS
EOF
    visudo -cf "$TMP" >/dev/null
    install -m 0440 -o root -g root "$TMP" /etc/sudoers.d/selfheal-lab-operator
    rm -f "$TMP"
fi

if [[ $DEMO -eq 1 ]]; then
    echo "==> demo backend + nginx /app/ proxy"
    install -d -m 0755 /srv/demo-backend
    echo "demo backend OK" > /srv/demo-backend/index.html
    install -m 0644 "$HERE/demo-backend.service" /etc/systemd/system/demo-backend.service
    install -m 0644 "$HERE/nginx-selfheal-demo.conf" /etc/nginx/sites-available/selfheal-demo
    ln -sf /etc/nginx/sites-available/selfheal-demo /etc/nginx/sites-enabled/selfheal-demo
    rm -f /etc/nginx/sites-enabled/default
    systemctl daemon-reload
    systemctl enable --now demo-backend
    nginx -t
    systemctl reload nginx
fi

echo "==> firewall: allow SSH and HTTP, deny everything else inbound"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw --force enable >/dev/null

echo "==> agent service"
install -m 0644 "$HERE/selfheal-agent.service" /etc/systemd/system/selfheal-agent.service
systemctl daemon-reload
systemctl enable selfheal-agent >/dev/null 2>&1
systemctl restart selfheal-agent
sleep 2
systemctl --no-pager --lines=5 status selfheal-agent || true

echo
echo "==> what the agent is allowed to run as root:"
sudo -u selfheal sudo -n -l 2>/dev/null | sed -n '/may run/,$p'
echo
echo "Done. Agent logs: journalctl -u selfheal-agent -f"

#!/usr/bin/env bash
# Steps of the final check that need the nodes' sudo password (run by hand, in a real terminal):
#   bash ~/selfheal/experiments/results/final-check-2026-11-22/tools/needs-sudo.sh
# One ssh session per node, so sudo asks once per node.
#   1. deploy the fixed agent/agent.py to /opt/selfheal-agent/ and restart selfheal-agent
#   2. Phase 4c: sudo -l -U selfheal
#   3. Phase 4d (node1 only): selfheal-block-ip as root with 192.168.122.1 (must refuse) and
#      192.168.122.12 (must block), then remove that block again.
set -euo pipefail
R="$HOME/selfheal/experiments/results/final-check-2026-11-22/phase4"
mkdir -p "$R"
AGENT="$HOME/selfheal/agent/agent.py"
WANT="$(md5sum < "$AGENT" | cut -d' ' -f1)"

read -r -d '' REMOTE <<'EOS' || true
set -u
sudo -v || exit 1
echo "--- deploy agent.py"
sudo install -m 0755 -o root -g root /tmp/agent.py.new /opt/selfheal-agent/agent.py && rm -f /tmp/agent.py.new
GOT=$(md5sum < /opt/selfheal-agent/agent.py | cut -d' ' -f1)
echo "installed md5 $GOT (expected $WANT): $([ "$GOT" = "$WANT" ] && echo OK || echo MISMATCH)"
sudo systemctl restart selfheal-agent; sleep 2
echo "selfheal-agent: $(systemctl is-active selfheal-agent) since $(systemctl show -p ActiveEnterTimestamp --value selfheal-agent)"
echo "--- 4c: sudo -l -U selfheal"
sudo -l -U selfheal
echo "--- 4c: sudoers files"
sudo ls -l /etc/sudoers.d/
sudo cat /etc/sudoers.d/selfheal-agent
echo "--- never-block file"
sudo cat /etc/selfheal/never-block
if [ "$NODE" = node1 ]; then
    B=/usr/local/sbin/selfheal-block-ip
    echo "--- 4d (as root via sudo)"
    out=$(sudo $B 192.168.122.1 2>&1); echo "192.168.122.1 (controller): exit $?  $out"
    out=$(sudo $B "1.2.3.4; id" 2>&1); echo "'1.2.3.4; id':             exit $?  $out"
    out=$(sudo $B 2>&1);               echo "no argument:               exit $?  $out"
    out=$(sudo $B ::1 2>&1);           echo "::1:                       exit $?  $out"
    out=$(sudo $B 192.168.122.12 2>&1); echo "192.168.122.12 (node2):    exit $?  $out"
    out=$(sudo $B 192.168.122.12 2>&1); echo "192.168.122.12 again:      exit $?  $out"
    echo "ufw 22/tcp rules now:"; sudo ufw status | grep -E '22/tcp' || echo "(none)"
    echo "--- cleanup"
    sudo ufw delete deny from 192.168.122.12 to any port 22 proto tcp
    echo "ufw 22/tcp DENY rules after cleanup: $(sudo ufw status | grep -cE '22/tcp +DENY' || true)"
fi
EOS

for n in node1:192.168.122.11 node2:192.168.122.12; do
    node="${n%%:*}" ip="${n#*:}"
    echo "=================== $node ($ip): enter the sudo password for yug on $node when asked"
    scp -q "$AGENT" "yug@$ip:/tmp/agent.py.new"
    # The remote script is passed as an argument, so sudo reads the password from this terminal.
    ssh -t "yug@$ip" "WANT=$WANT NODE=$node bash -c $(printf '%q' "$REMOTE")" 2>&1 | tr -d '\r' | tee "$R/needs-sudo-$node.txt"
done
echo; echo "Done. Output saved in $R/needs-sudo-node1.txt and needs-sudo-node2.txt"

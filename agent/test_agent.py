#!/usr/bin/env python3
"""Unit tests for the agent's local safety checks and job execution (no root, no network needed).

    python3 agent/test_agent.py
"""
import sys
import types
import unittest
from datetime import timedelta
from pathlib import Path
from unittest import mock

sys.modules.setdefault("psutil", types.ModuleType("psutil"))  # only used for metrics, not tested here
sys.path.insert(0, str(Path(__file__).resolve().parent))
import agent  # noqa: E402

CFG = {"node": "node1", "controller": "http://192.168.122.1:8001", "token": "t",
       "services": ["nginx", "demo-backend"], "never_block": ["192.168.122.1"]}


def job(action="restart_service", target="nginx", expires_in=30):
    return {"id": "0" * 32, "action": action, "target": target, "timeout_s": 30,
            "expires_at": agent.iso(agent.utcnow() + timedelta(seconds=expires_in))}


class Validate(unittest.TestCase):
    def setUp(self):
        self.a = agent.Agent(CFG)

    def test_allowlisted_restart_accepted(self):
        self.assertIsNone(self.a.validate(job(target="nginx")))
        self.assertIsNone(self.a.validate(job(target="demo-backend")))

    def test_restart_not_on_allowlist_refused(self):
        for t in ("ssh", "sshd", "nginx; id", "../nginx", "selfheal-agent", ""):
            self.assertIn("not in this node's restart allowlist", self.a.validate(job(target=t)), t)

    def test_unknown_action_refused(self):
        self.assertIn("unknown action", self.a.validate(job(action="run_command", target="id")))
        self.assertIn("unknown action", self.a.validate(job(action="stop_service", target="nginx")))

    def test_expired_job_refused(self):
        self.assertEqual(self.a.validate(job(expires_in=-1)), "job has expired")

    def test_missing_or_bad_expiry_refused(self):
        j = job(); del j["expires_at"]
        self.assertEqual(self.a.validate(j), "job has no valid expiry")
        self.assertEqual(self.a.validate(dict(job(), expires_at="tomorrow")), "job has no valid expiry")

    def test_block_ip_checks(self):
        self.assertIsNone(self.a.validate(job("block_ip", "192.168.122.12")))
        for bad in ("192.168.122.1", "127.0.0.1", "0.0.0.0"):
            self.assertIn("protected", self.a.validate(job("block_ip", bad)), bad)
        for bad in ("1.2.3.4; id", "::1", "fe80::1", "garbage", "", "192.168.122.300"):
            self.assertIn("not a valid IPv4", self.a.validate(job("block_ip", bad)), bad)

    def test_rejected_job_runs_nothing(self):
        with mock.patch.object(agent, "run") as run:
            res = self.a.execute(job(target="sshd"))
        self.assertEqual(res["status"], "rejected")
        run.assert_not_called()


class FailedRestartQuotesCause(unittest.TestCase):
    """A failed restart must carry the unit's own error (systemctl only says 'see journalctl')."""

    JOURNAL = ("2026/11/22 08:46:10 [emerg] 2234#2234: unknown directive \"this\" in "
               "/etc/nginx/conf.d/zz-broken.conf:1\nnginx: configuration file /etc/nginx/nginx.conf test failed")

    def fake_run(self, journal):
        def run(cmd, timeout):
            if cmd[:3] == [agent.SUDO, "-n", agent.SYSTEMCTL]:
                return 1, "Job for nginx.service failed because the control process exited with error code."
            if cmd[0] == agent.SYSTEMCTL:
                return 0, "ActiveState=failed\nSubState=failed\nResult=exit-code\nMainPID=0"
            if cmd[0] == agent.JOURNALCTL:
                self.assertIn("_SYSTEMD_UNIT=nginx.service", cmd)
                return 0, journal
            raise AssertionError(cmd)
        return run

    def test_failed_restart_ends_with_first_error_line(self):
        a = agent.Agent(CFG)
        with mock.patch.object(agent, "run", side_effect=self.fake_run(self.JOURNAL)):
            res = a.execute(job())
        self.assertEqual(res["status"], "failed")
        lines = res["output"].splitlines()
        self.assertIn("post-action state: failed/failed", lines)
        self.assertIn('[emerg] 2234#2234: unknown directive "this"', lines[-1])

    def test_failed_restart_without_journal_lines_is_unchanged(self):
        a = agent.Agent(CFG)
        with mock.patch.object(agent, "run", side_effect=self.fake_run("")), mock.patch.object(agent.time, "sleep"):
            res = a.execute(job())
        self.assertEqual(res["output"].splitlines()[-1], "post-action state: failed/failed")

    def test_successful_restart_does_not_read_journal(self):
        a = agent.Agent(CFG)

        def run(cmd, timeout):
            if cmd[0] == agent.JOURNALCTL:
                raise AssertionError("journal read on success")
            if cmd[:3] == [agent.SUDO, "-n", agent.SYSTEMCTL]:
                return 0, ""
            return 0, "ActiveState=active\nSubState=running\nResult=success\nMainPID=42"
        with mock.patch.object(agent, "run", side_effect=run):
            res = a.execute(job())
        self.assertEqual((res["status"], res["output"]), ("succeeded", "post-action state: active/running"))


if __name__ == "__main__":
    unittest.main(verbosity=2)

"""Configuration loading and node authentication helpers."""
import hashlib
import hmac
import json
import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = Path(os.environ.get("SELFHEAL_CONFIG", BASE_DIR / "config.json"))


def load_config(path: Path = CONFIG_PATH) -> dict:
    with open(path) as f:
        cfg = json.load(f)
    cfg.setdefault("database", "selfheal.db")
    cfg.setdefault("admin_hosts", ["127.0.0.1", "::1", "192.168.122.1"])
    cfg.setdefault("never_block", [])
    iv = cfg.setdefault("intervals", {})
    iv.setdefault("engine_tick_s", 1)
    iv.setdefault("probe_interval_s", 2)
    iv.setdefault("heartbeat_timeout_s", 12)
    iv.setdefault("job_ttl_s", 30)
    iv.setdefault("job_timeout_s", 30)
    iv.setdefault("sample_retention_h", 24)
    db = Path(cfg["database"])
    if not db.is_absolute():
        cfg["database"] = str(BASE_DIR / db)
    for name, node in cfg["nodes"].items():
        node.setdefault("services", [])
        node.setdefault("checks", [])
        if "token_sha256" not in node:
            raise ValueError(f"node {name}: token_sha256 missing")
    return cfg


def sha256_hex(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def node_for_token(cfg: dict, token: str | None) -> str | None:
    """Return the node name whose token matches, comparing hashes in constant time.

    The controller never stores the raw token, only its SHA-256, so a leaked
    config file does not let anyone impersonate a node.
    """
    if not token:
        return None
    presented = sha256_hex(token)
    match = None
    for name, node in cfg["nodes"].items():
        if hmac.compare_digest(presented, node["token_sha256"]):
            match = name
    return match

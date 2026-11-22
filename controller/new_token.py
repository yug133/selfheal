#!/usr/bin/env python3
"""Generate a node token.

The raw token goes into the node's /etc/selfheal/agent.json.
Only the SHA-256 goes into the controller's config.json.
"""
import hashlib
import secrets
import sys

name = sys.argv[1] if len(sys.argv) > 1 else "node"
token = secrets.token_urlsafe(32)
print(f"{name} token (agent side):       {token}")
print(f"{name} token_sha256 (controller): {hashlib.sha256(token.encode()).hexdigest()}")

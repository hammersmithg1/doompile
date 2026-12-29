"""A local Unix socket for dedicated Doompile device logins held in setec.
The legacy bridge and host pool have access. Workers see only a scoped proxy.
"""
import json
import os
from pathlib import Path
import re
import socketserver
import subprocess
import sys

RUNNER = Path.home() / ".agents/common/scripts/agent_secrets.py"
ID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\Z")
LIMIT = 48 * 1024
READ_SESSION = """
import base64,runpy,sys
client=runpy.run_path(sys.argv[1])
_,server=client['settings']()
item=client['request'](server,'get',{'Name':sys.argv[2]})
sys.stdout.buffer.write(base64.b64decode(item['Value'],validate=True))
"""

def checked_login(auth, provider="codex"):
    if not isinstance(auth, str) or len(auth.encode()) > LIMIT:
        raise ValueError()
    session = json.loads(auth)
    if provider == "claude":
        if not isinstance(session, dict) or set(session) != {"claudeAiOauth"}:
            raise ValueError()
        tokens = session["claudeAiOauth"]
        if (not isinstance(tokens, dict) or not isinstance(tokens.get("expiresAt"), int)
                or not all(isinstance(tokens.get(k), str) and tokens[k] for k in ("accessToken", "refreshToken"))):
            raise ValueError()
        return auth
    if not isinstance(session, dict) or session.get("auth_mode") != "chatgpt" or session.get("OPENAI_API_KEY"):
        raise ValueError()
    if set(session) - {"auth_mode", "OPENAI_API_KEY", "tokens", "last_refresh"}:
        raise ValueError()
    tokens = session.get("tokens")
    if not isinstance(tokens, dict) or not all(isinstance(tokens.get(k), str) and tokens[k] for k in (
            "id_token", "access_token", "refresh_token")):
        raise ValueError()
    return auth


def handle(stage, data):
    provider = data.get("provider", "codex")
    if provider not in ("codex", "claude"):
        raise ValueError()
    ident = data["id"]
    if not ID.fullmatch(ident) or stage not in ("prod", "staging"):
        raise ValueError()
    # A hyphenated final component keeps managed OAuth credentials out of the
    # general ENV exported to unrelated commands by the setec launcher.
    prefix = "claude" if provider == "claude" else "session"
    name = f"doompile-agents/{stage}/{prefix}-{ident}"
    action = data["action"]
    if action == "get":
        # stdout is a private pipe, never the service journal.
        result = subprocess.run(
            [sys.executable, RUNNER, "--name", name, "--", sys.executable, "-c", READ_SESSION, RUNNER, name],
            capture_output=True, timeout=25,
        )
        # A device flow can time out before any credential was issued. Return
        # an offline account in that case, and fail closed on network errors.
        if result.returncode == 1 and result.stderr.strip() == b"A requested secret is missing or inaccessible.":
            return {"ok": True, "auth": None}
        if result.returncode or len(result.stdout) > LIMIT:
            raise ValueError()
        return {"ok": True, "auth": checked_login(result.stdout.decode(), provider) if result.stdout != b"{}" else None}
    if action == "forget":
        auth = "{}"
    elif action == "save":
        auth = checked_login(data["auth"], provider)
    else:
        raise ValueError()
    subprocess.run(
        [sys.executable, RUNNER, "--put", name, "--category", "Doompile",
         "--description", "Doompile " + provider.title() + " device session (" + stage + ")"],
        input=auth.encode(), capture_output=True, timeout=25, check=True,
    )
    return {"ok": True}


class Session(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            self.request.settimeout(10)
            data = json.loads(self.rfile.readline(2 * LIMIT))
            response = handle(self.server.stage, data)
        except Exception:
            response = {"ok": False}
        self.wfile.write(json.dumps(response).encode() + b"\n")


def serve(stage):
    if stage not in ("prod", "staging"):
        raise ValueError()
    directory = Path("/run/doompile-vault-" + stage)
    path = directory / "vault.sock"
    os.umask(0o077)
    path.unlink(missing_ok=True)
    with socketserver.UnixStreamServer(str(path), Session) as server:
        server.stage = stage
        os.chown(path, 1000, 1000)
        os.chmod(path, 0o600)
        os.chown(directory, 0, 1000)
        os.chmod(directory, 0o710)
        server.serve_forever()


if __name__ == "__main__":
    serve(sys.argv[1])

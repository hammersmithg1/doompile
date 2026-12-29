import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from agent import vault


class VaultTests(unittest.TestCase):
    def setUp(self):
        self.ident = str(uuid4())
        self.session = json.dumps({
            "auth_mode":"chatgpt", "OPENAI_API_KEY": None,
            "tokens": {"access_token": "fixture", "id_token":"test", "refresh_token":"fixture"},
        })

    def test_only_a_dedicated_login_can_be_saved(self):
        with patch.object(vault.subprocess, "run") as run:
            for stage, ident, auth in [
                ("other", self.ident, self.session), ("prod", "bad/../path", self.session),
                ("staging", self.ident, "{}"), ("prod", self.ident, "x" * (vault.LIMIT + 1)),
                ("prod", self.ident, json.dumps({**json.loads(self.session), "OPENAI_API_KEY": "fixture"})),
            ]:
                with self.assertRaises(ValueError):
                    vault.handle(stage, {"action":"save", "id":ident, "auth":auth})
            run.assert_not_called()

    def test_session_is_never_an_environment_key_or_process_argument(self):
        with patch.object(vault.subprocess, "run") as run:
            keys = []
            for stage in ("prod", "staging"):
                result = vault.handle(stage, {"action":"save", "id":self.ident, "auth":self.session})
                self.assertEqual(result, {"ok":True})
                command = run.call_args.args[0]
                self.assertNotIn("fixture", " ".join(map(str, command)))
                self.assertEqual(run.call_args.kwargs["input"], self.session.encode())
                key = command[command.index("--put")+1]
                keys.append(key)
                self.assertRegex(key, rf"^doompile-agents/{stage}/session-{self.ident}$")
                self.assertNotRegex(key.split("/")[-1], r"^[A-Za-z_][A-Za-z0-9_]*$")
            self.assertNotEqual(*keys)
            vault.handle("staging", {"action":"forget", "id":self.ident})
            self.assertEqual(run.call_args.kwargs["input"], b"{}")

    def test_named_read_uses_the_launcher_and_the_private_pipe(self):
        with tempfile.TemporaryDirectory() as folder:
            runner = Path(folder) / "test_runner.py"
            runner.write_text("""
import base64, json, os, sys
def settings(): return None, "test"
def request(server, method, params):
    assert (server,method)==("test","get")
    assert params["Name"]==sys.argv[2]
    return {"Value":base64.b64encode(%r).decode()}
if __name__=="__main__":
    assert sys.argv[1]=="--name" and sys.argv[2]==sys.argv[-1] and sys.argv[3]=="--"
    os.execv(sys.argv[4],sys.argv[4:])
""" % self.session.encode())
            with patch.object(vault, "RUNNER", runner):
                result=vault.handle("prod", {"action":"get", "id":self.ident})
            self.assertEqual(result, {"ok": True,"auth": self.session})

    def test_expired_device_flow_is_offline_but_vault_outages_are_reported(self):
        read = {"action": "get", "id": self.ident}
        with patch.object(vault.subprocess, "run") as run:
            run.return_value.returncode = 1
            run.return_value.stderr = b"A requested secret is missing or inaccessible.\n"
            self.assertEqual(vault.handle("prod", read), {"ok": True, "auth": None})
            run.return_value.stderr = b"network unavailable\n"
            with self.assertRaises(ValueError):
                vault.handle("prod", read)

    def test_claude_subscription_is_distinct_from_codex(self):
        record = {"action": "save", "provider": "claude", "id": self.ident}
        oauth = {"accessToken": "fixture", "refreshToken": "rotation", "expiresAt": 1234}
        auth = json.dumps({"claudeAiOauth": oauth})
        with patch.object(vault.subprocess, "run") as run:
            for malformed in [self.session, "{}", json.dumps({"claudeAiOauth": {}}),
                              json.dumps({"claudeAiOauth": oauth, "apiKey": "fixture"})]:
                with self.assertRaises(ValueError):
                    vault.handle("staging", {**record, "auth": malformed})
            with self.assertRaises(ValueError):
                vault.handle("staging", {**record, "auth": auth, "provider": "web"})
            run.assert_not_called()
            self.assertEqual(vault.handle("staging", {**record, "auth": auth}), {"ok": True})
            command = run.call_args.args[0]
            self.assertIn("doompile-agents/staging/claude-" + self.ident, command)
            self.assertNotIn("fixture", " ".join(map(str, command)))
            self.assertEqual(run.call_args.kwargs["input"], auth.encode())

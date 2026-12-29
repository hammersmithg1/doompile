import json
from contextlib import nullcontext
import unittest
from unittest.mock import patch
from uuid import uuid4

from agent import pool


class PoolTests(unittest.TestCase):
    def setUp(self):
        self.ident = str(uuid4())
        self.job = {"id": self.ident, "provider": "codex", "method": "status"}

    def test_only_subscription_rpcs_reach_workers(self):
        self.assertEqual(pool.request(json.dumps(self.job)), (self.ident, "codex", "status"))
        for override in [
            {"id": "../other"}, {"provider": "web"}, {"method": "attach"}, {"method": "exec"}
        ]:
            with self.assertRaises(ValueError):
                pool.request(json.dumps({**self.job, **override}))

    def test_vault_socket_is_bound_to_login_and_provider(self):
        message = {"action": "get", "provider": "claude", "id": self.ident}
        def forward(raw):
            return pool.vault_request(raw, self.ident, "claude")

        self.assertEqual(json.loads(forward(json.dumps(message))), message)
        for override in [{"action": "list"}, {"id": str(uuid4())}, {"provider": "codex"}]:
            with self.assertRaises(ValueError):
                forward(json.dumps({**message, **override}))
        with self.assertRaises(ValueError):
            forward(json.dumps(message) + "\n" + json.dumps({**message, "id": str(uuid4())}))

    def test_image_comes_from_one_running_instance_in_same_environment(self):
        image = "sha256:" + "a" * 64
        app = "1" * 12
        with patch.object(pool, "docker", side_effect=[app, image]) as docker:
            self.assertEqual(pool.app_image("staging"), image)
            args = docker.call_args_list[0].args
            self.assertIn("label=com.docker.compose.project=doompile-staging", args)
            self.assertIn("label=com.docker.compose.service=app", args)
            self.assertEqual(docker.call_args_list[1].args[-1], app)
        for responses in [[""], [app + "\n" + "2"*12], [app, "mutable:tag"]]:
            with patch.object(pool, "docker", side_effect=responses):
                with self.assertRaises(ValueError):
                    pool.app_image("prod")

    def test_distinct_login_slots_switch_image_and_forget(self):
        class Fake:
            def __init__(self, stage, ident, provider, image):
                self.socket, self.provider, self.image = object(), provider, image
                self.refs, self.closed = 0, False
            def close(self):
                self.closed = True

        with patch.object(pool, "docker", return_value=""), patch.object(pool, "Worker", Fake), \
             patch.object(pool, "app_image", return_value="v1") as image, \
             patch.object(pool, "open_socket", side_effect=lambda path, _: nullcontext(path)):
            manager = pool.Pool("prod")
            def connect(ident=self.ident, provider="codex", method="run"):
                return manager.connect(ident, provider, method)
            with connect() as first:
                with connect() as same, connect(str(uuid4())) as other:
                    self.assertIs(first, same)
                    self.assertIsNot(first, other)
                with self.assertRaises(ValueError), connect(provider="claude"):
                    pass
            old = manager.slots[self.ident]
            self.assertEqual(old.refs, 0)
            image.return_value = "v2"
            with connect(method="forget") as replacement:
                self.assertIsNot(replacement, first)
                self.assertTrue(old.closed)
            self.assertNotIn(self.ident, manager.slots)
            self.assertEqual(len(manager.slots), 1)

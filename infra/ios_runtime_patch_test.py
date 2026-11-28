import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "patch_ios_runtime", ROOT / "apps/native/patch_ios_runtime.py"
)
patcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patcher)


class IOSRuntimePatchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        runtime = self.root / "node_modules/react-native"
        runtime.mkdir(parents=True)
        self.package = runtime / "package.json"
        self.package.write_text(json.dumps({"version": patcher.RUNTIME_VERSION}))
        self.source = runtime / patcher.SOURCE_PATH
        self.source.parent.mkdir(parents=True)
        installed = (ROOT / "node_modules/react-native" / patcher.SOURCE_PATH).read_bytes()
        if hashlib.sha256(installed).hexdigest() == patcher.PATCHED_SHA256:
            installed = installed.replace(patcher.NATIVE_ACKNOWLEDGEMENT, patcher.STATE_UPDATE, 1)
        self.assertEqual(hashlib.sha256(installed).hexdigest(), patcher.UPSTREAM_SHA256)
        self.original = installed
        self.source.write_bytes(installed)

    def test_native_ack_guard_is_pinned_and_idempotent(self):
        self.assertTrue(patcher.patch_ios_runtime(self.root))
        result = self.source.read_bytes()
        self.assertEqual(hashlib.sha256(result).hexdigest(), patcher.PATCHED_SHA256)
        # Only updateState changes; UIKit edits, JS commands, initial count setup
        # and Value-mode writes keep their original implementations.
        self.assertEqual(
            result.replace(patcher.NATIVE_ACKNOWLEDGEMENT, patcher.STATE_UPDATE, 1),
            self.original,
        )
        self.assertFalse(patcher.patch_ios_runtime(self.root))
        self.assertEqual(self.source.read_bytes(), result)

    def test_upstream_drift_is_rejected_without_writing(self):
        changed = self.original + b"// upstream change\n"
        self.source.write_bytes(changed)
        with self.assertRaisesRegex(RuntimeError, "differs from the pinned source"):
            patcher.patch_ios_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), changed)

    def test_version_drift_is_rejected_without_writing(self):
        self.package.write_text(json.dumps({"version": "0.84.0"}))
        with self.assertRaisesRegex(RuntimeError, "before using react-native 0.84.0"):
            patcher.patch_ios_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_changed_patched_source_is_rejected(self):
        patcher.patch_ios_runtime(self.root)
        changed = self.source.read_bytes() + b"// local change\n"
        self.source.write_bytes(changed)
        with self.assertRaisesRegex(RuntimeError, "differs from the pinned source"):
            patcher.patch_ios_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), changed)


if __name__ == "__main__":
    unittest.main()

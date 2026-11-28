import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location(
    "patch_macos_runtime", ROOT / "apps/native/patch_macos_runtime.py"
)
patcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patcher)


class MacOSRuntimePatchTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        runtime = self.root / "node_modules/react-native-macos"
        self.source = runtime / patcher.SOURCE_PATH
        self.source.parent.mkdir(parents=True)
        self.package = runtime / "package.json"
        self.package.write_text(json.dumps({"version": patcher.RUNTIME_VERSION}))
        installed = (ROOT / "node_modules/react-native-macos" / patcher.SOURCE_PATH).read_bytes()
        if hashlib.sha256(installed).hexdigest() == patcher.PATCHED_SHA256:
            installed = installed.replace(patcher.SCROLLER_SETUP, b"", 1)
            installed = installed.replace(patcher.HIDDEN_INITIAL_SCROLLER, patcher.INITIAL_SCROLLER, 1)
        elif hashlib.sha256(installed).hexdigest() == patcher.PREVIOUS_PATCHED_SHA256:
            installed = installed.replace(patcher.OVERLAY_LINE, b"", 1)
        self.assertEqual(hashlib.sha256(installed).hexdigest(), patcher.UPSTREAM_SHA256)
        self.original = installed
        self.source.write_bytes(installed)

    def test_pinned_source_patch_preserves_line_endings_and_is_idempotent(self):
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        result = self.source.read_bytes()
        self.assertEqual(hashlib.sha256(result).hexdigest(), patcher.PATCHED_SHA256)
        self.assertEqual(result.count(patcher.SCROLLER_SETUP), 1)
        self.assertEqual(result.count(patcher.HIDDEN_INITIAL_SCROLLER), 1)
        self.assertEqual(result.count(patcher.INITIAL_SCROLLER), 0)
        self.assertEqual(result.count(b"\r\n"), self.original.count(b"\r\n") + 2)
        self.assertFalse(patcher.patch_macos_runtime(self.root))
        self.assertEqual(self.source.read_bytes(), result)

    def test_previous_exact_patch_is_upgraded_once(self):
        previous = self.original.replace(patcher.INITIALIZER, patcher.INITIALIZER + patcher.OVERLAY_LINE, 1)
        self.assertEqual(hashlib.sha256(previous).hexdigest(), patcher.PREVIOUS_PATCHED_SHA256)
        self.source.write_bytes(previous)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(), patcher.PATCHED_SHA256)
        self.assertFalse(patcher.patch_macos_runtime(self.root))

    def test_modified_previous_patch_is_rejected(self):
        previous = self.original.replace(patcher.INITIALIZER, patcher.INITIALIZER + patcher.OVERLAY_LINE, 1)
        changed = previous + b"// local change\r\n"
        self.source.write_bytes(changed)
        with self.assertRaisesRegex(RuntimeError, "differs from the pinned source"):
            patcher.patch_macos_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), changed)

    def test_changed_source_is_rejected_without_writing(self):
        changed = self.original + b"// upstream change\r\n"
        self.source.write_bytes(changed)
        with self.assertRaisesRegex(RuntimeError, "differs from the pinned source"):
            patcher.patch_macos_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), changed)

    def test_changed_version_is_rejected_without_writing(self):
        self.package.write_text(json.dumps({"version": "0.84.0"}))
        with self.assertRaisesRegex(RuntimeError, "before using react-native-macos 0.84.0"):
            patcher.patch_macos_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_changed_already_patched_source_is_also_rejected(self):
        patcher.patch_macos_runtime(self.root)
        changed = self.source.read_bytes() + b"// local change\r\n"
        self.source.write_bytes(changed)
        with self.assertRaisesRegex(RuntimeError, "differs from the pinned source"):
            patcher.patch_macos_runtime(self.root)
        self.assertEqual(self.source.read_bytes(), changed)


if __name__ == "__main__":
    unittest.main()

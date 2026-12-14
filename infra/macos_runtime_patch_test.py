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
        self.package = runtime / "package.json"
        runtime.mkdir(parents=True)
        self.package.write_text(json.dumps({"version": patcher.RUNTIME_VERSION}))
        self.originals = {}
        for patch in patcher.PATCHES:
            source = runtime / patch["path"]
            source.parent.mkdir(parents=True, exist_ok=True)
            installed = (ROOT / "node_modules/react-native-macos" / patch["path"]).read_bytes()
            digest = hashlib.sha256(installed).hexdigest()
            if digest == patch["patched"]:
                for before, after in reversed(patch["replacements"]):
                    installed = installed.replace(after, before, 1)
            elif patch["path"] == patcher.SOURCE_PATH and digest == patcher.PREVIOUS_PATCHED_SHA256:
                installed = installed.replace(patcher.OVERLAY_LINE, b"", 1)
            elif digest in patch.get("previous", {}):
                for before, after in patch["previous"][digest]:
                    installed = installed.replace(before, after, 1)
            self.assertEqual(hashlib.sha256(installed).hexdigest(), patch["upstream"])
            self.originals[source] = installed
            source.write_bytes(installed)
        self.source = runtime / patcher.SOURCE_PATH
        self.original = self.originals[self.source]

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
        for patch in patcher.PATCHES:
            source = self.root / "node_modules/react-native-macos" / patch["path"]
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), patch["patched"])

    def test_drift_in_each_source_prevents_all_writes(self):
        for source, original in self.originals.items():
            with self.subTest(source=source.name):
                source.write_bytes(original + b"// upstream change\n")
                before = {path: path.read_bytes() for path in self.originals}
                with self.assertRaisesRegex(RuntimeError, "differs from the pinned source"):
                    patcher.patch_macos_runtime(self.root)
                self.assertEqual({path: path.read_bytes() for path in self.originals}, before)
                source.write_bytes(original)

    def test_previous_exact_patch_is_upgraded_once(self):
        previous = self.original.replace(patcher.INITIALIZER, patcher.INITIALIZER + patcher.OVERLAY_LINE, 1)
        self.assertEqual(hashlib.sha256(previous).hexdigest(), patcher.PREVIOUS_PATCHED_SHA256)
        self.source.write_bytes(previous)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertEqual(hashlib.sha256(self.source.read_bytes()).hexdigest(), patcher.PATCHED_SHA256)
        self.assertFalse(patcher.patch_macos_runtime(self.root))

    def test_previous_responder_patch_is_upgraded_once(self):
        patch = patcher.PATCHES[1]
        source = self.root / "node_modules/react-native-macos" / patch["path"]
        previous = self.originals[source].replace(patcher.ACCESSIBILITY_GETTER, patcher.RESPONDER_GETTER, 1)
        self.assertIn(hashlib.sha256(previous).hexdigest(), patch["previous"])
        source.write_bytes(previous)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), patch["patched"])
        self.assertFalse(patcher.patch_macos_runtime(self.root))

    def test_previous_editable_patch_is_upgraded_once(self):
        patch = patcher.PATCHES[1]
        source = self.root / "node_modules/react-native-macos" / patch["path"]
        previous = self.originals[source].replace(patcher.ACCESSIBILITY_GETTER, patcher.RESPONDER_GETTER, 1)
        previous = previous.replace(patcher.PROPS_UPDATE, patcher.EDITABLE_UPDATE, 1)
        self.assertIn(hashlib.sha256(previous).hexdigest(), patch["previous"])
        source.write_bytes(previous)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), patch["patched"])
        self.assertFalse(patcher.patch_macos_runtime(self.root))

    def test_image_changes_are_atomic_when_recycling_a_tinted_view(self):
        image = self.root / "node_modules/react-native-macos/ReactApple/Libraries/RCTUIKit/RCTUIImageView.m"
        # Start with the exact previous install as well as clean npm files.
        old = self.originals[image].replace(patcher.IMAGE_IMPLEMENTATION, patcher.TINT_IMPLEMENTATION, 1)
        old = old.replace(patcher.IMAGE_SETTER, patcher.REFRESHING_IMAGE_SETTER, 1)
        self.assertEqual(hashlib.sha256(old).hexdigest(),
                         "68dd587c6a69ec98dcc71688e8bd01b668c6943736de375ead978bf6e5ce9bec")
        image.write_bytes(old)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        result = image.read_bytes()
        setter = result.split(b"- (void)setImage:(RCTPlatformImage *)image", 1)[1].split(b"\n}", 1)[0]
        self.assertEqual(setter.count(b"[CATransaction begin]"), 1)
        self.assertEqual(setter.count(b"[CATransaction commit]"), 1)
        start = setter.index(b"[CATransaction setDisableActions:YES]")
        end = setter.index(b"[CATransaction commit]")
        self.assertLess(setter.index(b"[CATransaction begin]"), start)
        for action in (b"[self _updateTintColor]", b"[layer setContents:image]", b"[layer setContents:nil]"):
            self.assertLess(start, setter.index(action))
            self.assertLess(setter.index(action), end)
        self.assertIn(b"[self _updateTintColor]", result.split(b"- (void)setTintColor:", 1)[1].split(b"\n}", 1)[0])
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

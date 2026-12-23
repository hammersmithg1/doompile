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

    def test_fabric_single_line_fields_keep_the_caret_on_one_line(self):
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        field = self.root / "node_modules/react-native-macos" / patcher.SINGLE_LINE_FIELD
        body = field.read_bytes().split(b"- (instancetype)initWithFrame:", 1)[1].split(b"return self;", 1)[0]
        self.assertIn(b"self.cell.scrollable = YES;", body)
        self.assertIn(b"self.cell.usesSingleLineMode = YES;", body)
        self.assertNotIn(b"usesSingleLineMode", self.source.read_bytes())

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

    def test_multiline_accessibility_follows_the_current_responder_after_reuse(self):
        patch = patcher.PATCHES[1]
        source = self.root / "node_modules/react-native-macos" / patch["path"]
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        update = source.read_bytes().split(b"- (void)updateProps:", 1)[1].split(b"- (void)updateState:", 1)[0]
        calls = [
            b"[self _setMultiline:newTextInputProps.multiline]",
            b"[super updateProps:props oldProps:oldProps]",
            b"NSView *textResponder = (NSView *)_backedTextInputView.responder;",
            b"newTextInputProps.multiline && textResponder.accessibilityElement != newTextInputProps.accessible",
            b"textResponder.accessibilityElement = newTextInputProps.accessible;",
            b"textResponder.accessibilityEnabled =",
            b"_backedTextInputView.editable && !accessibilityState.disabled;",
        ]
        positions = [update.index(call) for call in calls]
        self.assertEqual(positions, sorted(positions))
        self.assertNotIn(b"textResponder.accessibilityRole =", update)
        self.assertNotIn(b"textResponder.accessibilityValue =", update)
        self.assertNotIn(b"textResponder.accessibilityElement = YES", update)
        self.assertIn(b"toTextInput.accessibilityElement = NO;", patcher.RESPONDER_COPY)

    def test_previous_measured_input_patch_is_upgraded_once(self):
        patch = patcher.PATCHES[1]
        source = self.root / "node_modules/react-native-macos" / patch["path"]
        previous = self.originals[source]
        for before, after in patcher.MEASURED_INPUT_REPLACEMENTS:
            previous = previous.replace(before, after, 1)
        self.assertEqual(hashlib.sha256(previous).hexdigest(),
                         "e7913e64113008a0c595a3852606eafdaf8567907673637a31b62dcc82a4ae11")
        source.write_bytes(previous)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), patch["patched"])
        self.assertFalse(patcher.patch_macos_runtime(self.root))

    def test_previous_multiline_responder_patch_is_upgraded_once(self):
        patch = patcher.PATCHES[1]
        source = self.root / "node_modules/react-native-macos" / patch["path"]
        previous = self.originals[source]
        for before, after in patcher.MEASURED_INPUT_REPLACEMENTS:
            previous = previous.replace(before, after, 1)
        previous = previous.replace(patcher.RESPONDER_ENABLED, patcher.RESPONDER_ACCESSIBILITY, 1)
        previous_hash = hashlib.sha256(previous).hexdigest()
        self.assertEqual(previous_hash, "542199287e0055c8ea5f43d46b4cd30fcffe6ece9041580279974844aa027da3")
        self.assertIn(previous_hash, patch["previous"])
        self.assertNotEqual(previous_hash, patch["patched"])
        source.write_bytes(previous)
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(), patch["patched"])
        self.assertFalse(patcher.patch_macos_runtime(self.root))

    def test_multiline_state_and_change_detection_share_one_immutable_snapshot(self):
        source = self.root / "node_modules/react-native-macos" / patcher.PATCHES[1]["path"]
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        patched = source.read_bytes()
        state = patched.split(b"- (void)_updateState\n", 1)[1].split(b"\n}", 1)[0]
        calls = [
            b"NSAttributedString *attributedString = _backedTextInputView.attributedText;",
            b"#if TARGET_OS_OSX",
            b"if (static_cast<const TextInputProps &>(*_props).multiline)",
            b"attributedString = [attributedString copy];",
            b"#endif",
            b"_lastStringStateWasUpdatedWith = attributedString;",
            b"data.attributedStringBox = RCTAttributedStringBoxFromNSAttributedString(attributedString);",
        ]
        for call in calls:
            self.assertIn(call, state)
        positions = [state.index(call) for call in calls]
        self.assertEqual(positions, sorted(positions))
        self.assertEqual(state.count(b" copy]"), 1)

        # A selection-only event (e.g. Cmd+A) after JS restores a draft must
        # not suppress the next real edit or its content size notification.
        restore = patched.split(b"- (void)_setAttributedString:", 1)[1].split(b"\n}", 1)[0]
        mac = restore.split(b"_backedTextInputView.attributedText = attributedString;", 1)[1].split(
            b"#else // [macOS", 1)[1].split(b"#endif", 1)[0]
        self.assertIn(b"if (static_cast<const TextInputProps &>(*_props).multiline)", mac)
        self.assertLess(mac.index(b"_lastStringStateWasUpdatedWith = [attributedString copy];"),
                        mac.index(b"setSelectedTextRange:"))
        self.assertIn(b"_ignoreNextTextInputCall = NO;", mac)
        appearance = patched.split(b"- (void)_updateDefaultTextAttributes", 1)[1].split(b"\n}", 1)[0]
        self.assertIn(b"if (props.multiline)", appearance)
        self.assertIn(b"_lastStringStateWasUpdatedWith = updated;", appearance)
        self.assertIn(b"_ignoreNextTextInputCall = NO;", appearance)
        self.assertNotIn(b" copy]", appearance)

    def test_recycled_controls_get_a_fresh_image_view_with_the_same_style(self):
        view = self.root / "node_modules/react-native-macos/React/Fabric/Mounting/ComponentViews/Image/RCTImageComponentView.mm"
        self.assertTrue(patcher.patch_macos_runtime(self.root))
        self.assertTrue(view.exists(), "Cover the Fabric component that reuses the NSImageView")
        patched = view.read_bytes()
        body = patched.split(b"- (void)prepareForRecycle", 1)[1].split(b"\n}", 1)[0]
        calls = [
            b"[super prepareForRecycle]",
            b"[self _setStateAndResubscribeImageResponseObserver:nullptr]",
            b"_imageView.image = nil",
            b"if (_imageView.tintColor)",
            b"[RCTUIImageViewAnimated new]",
            b"replacement.tintColor = _imageView.tintColor",
            b"_imageView = replacement",
            b"self.contentView = _imageView",
        ]
        positions = [body.index(call) for call in calls]
        self.assertEqual(positions, sorted(positions))
        for prop in (b"contentMode", b"clipsToBounds", b"layer.minificationFilter", b"layer.magnificationFilter"):
            self.assertIn(b"replacement." + prop + b" = _imageView." + prop, body)
        self.assertEqual(patched.count(b"_imageView.image = image;"), 1)
        self.assertNotIn(b"shouldBeRecycled", patched)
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

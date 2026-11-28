"""Repair the pinned macOS multiline input's scroller and accessibility.

React Native macOS 0.83.0 initializes RCTWrappedTextView with a legacy vertical
scroller. Fabric does not expose its hideVerticalScrollIndicator property, so
even an empty composer reserves a bright gutter outside the rounded content.
Start without a scroller and let the existing text-change handlers enable it
when content overflows. Auto-hiding overlay scrollers retain scrolling for long
drafts without leaving the empty input's bright gutter behind.

Fabric also addresses the multiline wrapper as its accessibility element. Route
metadata to the real text responder, retaining its native role, value and caret.
Synchronize actual editability and AX enabled state after backing-view changes.
Remove this compatibility patch when the pinned runtime supports the behavior.
"""

import hashlib
import json
from pathlib import Path


RUNTIME_VERSION = "0.83.0"
SOURCE_PATH = Path("Libraries/Text/TextInput/Multiline/RCTWrappedTextView.m")
UPSTREAM_SHA256 = "c3dd72873f93d7d714a4c15ad00ec3c435068e238c08e122097af9c7fea235f1"
PREVIOUS_PATCHED_SHA256 = "0725dfbdae942cc04679f8634dede24cc782e18c8b58d4f65deaf421036b96ce"
PATCHED_SHA256 = "6d8979bc39ed96af0eb70dc055059a27095929f90d94a087e8a482b108c88737"
INITIALIZER = b"    _scrollView = [[RCTUIScrollView alloc] initWithFrame:self.bounds];\r\n"
OVERLAY_LINE = b"    _scrollView.scrollerStyle = NSScrollerStyleOverlay;\r\n"
SCROLLER_SETUP = OVERLAY_LINE + b"    _scrollView.autohidesScrollers = YES;\r\n"
INITIAL_SCROLLER = b"    [_scrollView setHasVerticalScroller:YES];\r\n"
HIDDEN_INITIAL_SCROLLER = b"    [_scrollView setHasVerticalScroller:NO];\r\n"
ACCESSIBILITY_GETTER = b"""- (NSObject *)accessibilityElement
{
  return _backedTextInputView;
}"""
RESPONDER_GETTER = b"""- (NSObject *)accessibilityElement
{
#if TARGET_OS_OSX
  return _backedTextInputView.responder;
#else
  return _backedTextInputView;
#endif
}"""
PROPS_UPDATE = b"  [super updateProps:props oldProps:oldProps];\n"
EDITABLE_UPDATE = PROPS_UPDATE + b"""
#if TARGET_OS_OSX
  // Replacing the backing control can bypass the editable prop diff.
  // Keep actual editability and the exposed native AX state in agreement.
  if (_backedTextInputView.editable != newTextInputProps.traits.editable) {
    _backedTextInputView.editable = newTextInputProps.traits.editable;
  }
  const auto accessibilityState = newTextInputProps.accessibilityState.value_or(AccessibilityState{});
  ((NSView *)_backedTextInputView.responder).accessibilityEnabled =
      _backedTextInputView.editable && !accessibilityState.disabled;
#endif
"""
ACCESSIBILITY_COPY = b"""  toTextInput.accessibilityElement = fromTextInput.accessibilityElement;
  toTextInput.accessibilityHelp = fromTextInput.accessibilityHelp;
  toTextInput.accessibilityIdentifier = fromTextInput.accessibilityIdentifier;
  toTextInput.accessibilityLabel = fromTextInput.accessibilityLabel;
  toTextInput.accessibilityRole = fromTextInput.accessibilityRole;"""
RESPONDER_COPY = b"""  // Copy metadata to the editable controls, not the multiline wrapper.
  // Keep the target's native role so NSTextView remains an editable text area.
  NSView *fromAccessibility = (NSView *)fromTextInput.responder;
  NSView *toAccessibility = (NSView *)toTextInput.responder;
  toAccessibility.accessibilityElement = fromAccessibility.accessibilityElement;
  toAccessibility.accessibilityHelp = fromAccessibility.accessibilityHelp;
  toAccessibility.accessibilityIdentifier = fromAccessibility.accessibilityIdentifier;
  toAccessibility.accessibilityLabel = fromAccessibility.accessibilityLabel;
  if (toTextInput != toAccessibility) {
    toTextInput.accessibilityElement = NO;
  }"""
PATCHES = (
    {
        "path": SOURCE_PATH,
        "upstream": UPSTREAM_SHA256,
        "patched": PATCHED_SHA256,
        "replacements": (
            (INITIALIZER, INITIALIZER + SCROLLER_SETUP),
            (INITIAL_SCROLLER, HIDDEN_INITIAL_SCROLLER),
        ),
    },
    {
        "path": Path("React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm"),
        "upstream": "527967ac0c3b2ef44e493b859db83595208a8171eed696db46d2f4de21711506",
        "patched": "8f15c2037adf3de4234c5132b22e0704921395e6a77c41a9a5aeff19f0f577e3",
        "previous": {
            "c5a5c183e9b913838a2c7a642d8d6f010a40e285fff4856b9421e066a0376a77":
                ((RESPONDER_GETTER, ACCESSIBILITY_GETTER),),
        },
        "replacements": (
            (ACCESSIBILITY_GETTER, RESPONDER_GETTER),
            (PROPS_UPDATE, EDITABLE_UPDATE),
        ),
    },
    {
        "path": Path("React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputUtils.mm"),
        "upstream": "4003d9359875975ea47ceaed0385ecdf1364b510a740301afe365e923cee230b",
        "patched": "4570871c902f38ce7ebb83e4203c23c3902a54df3262b844fa040f3c48cb660d",
        "replacements": ((ACCESSIBILITY_COPY, RESPONDER_COPY),),
    },
)


def patch_macos_runtime(root: Path) -> bool:
    """Patch exactly the pinned source; return False when already applied."""
    runtime = root / "node_modules/react-native-macos"
    version = json.loads((runtime / "package.json").read_text())["version"]
    if version != RUNTIME_VERSION:
        raise RuntimeError(
            "Review the macOS input scroller compatibility patch before "
            f"using react-native-macos {version}."
        )
    pending = []
    # Validate every input and output before writing any of the pinned files.
    for patch in PATCHES:
        source = runtime / patch["path"]
        original = source.read_bytes()
        digest = hashlib.sha256(original).hexdigest()
        if digest == patch["patched"]:
            continue
        if patch["path"] == SOURCE_PATH and digest == PREVIOUS_PATCHED_SHA256:
            original = original.replace(OVERLAY_LINE, b"", 1)
        for before, after in patch.get("previous", {}).get(digest, ()):
            original = original.replace(before, after, 1)
        if hashlib.sha256(original).hexdigest() != patch["upstream"]:
            raise RuntimeError(
                f"{source.name} differs from the pinned source; review the "
                "macOS input compatibility patch before building."
            )
        patched = original
        for before, after in patch["replacements"]:
            if patched.count(before) != 1:
                raise RuntimeError(f"Unexpected macOS input patch match in {source.name}.")
            patched = patched.replace(before, after, 1)
        if hashlib.sha256(patched).hexdigest() != patch["patched"]:
            raise RuntimeError(f"Unexpected macOS input patch output in {source.name}.")
        pending.append((source, patched))
    for source, patched in pending:
        source.write_bytes(patched)
    return bool(pending)


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    applied = patch_macos_runtime(root)
    print("Applied macOS input compatibility patches." if applied else
          "macOS input compatibility patches are already applied.")

"""Keep the pinned macOS multiline input scroller inside its content bounds.

React Native macOS 0.83.0 initializes RCTWrappedTextView with a legacy vertical
scroller. Fabric does not expose its hideVerticalScrollIndicator property, so
even an empty composer reserves a bright gutter outside the rounded content.
Start without a scroller and let the existing text-change handlers enable it
when content overflows. Auto-hiding overlay scrollers retain scrolling for long
drafts without leaving the empty input's bright gutter behind.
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


def patch_macos_runtime(root: Path) -> bool:
    """Patch exactly the pinned source; return False when already applied."""
    runtime = root / "node_modules/react-native-macos"
    version = json.loads((runtime / "package.json").read_text())["version"]
    if version != RUNTIME_VERSION:
        raise RuntimeError(
            "Review the macOS input scroller compatibility patch before "
            f"using react-native-macos {version}."
        )
    source = runtime / SOURCE_PATH
    original = source.read_bytes()
    digest = hashlib.sha256(original).hexdigest()
    if digest == PATCHED_SHA256:
        return False
    if digest == PREVIOUS_PATCHED_SHA256:
        original = original.replace(OVERLAY_LINE, b"", 1)
    if (hashlib.sha256(original).hexdigest() != UPSTREAM_SHA256 or
            original.count(INITIALIZER) != 1 or original.count(INITIAL_SCROLLER) != 1):
        raise RuntimeError(
            "RCTWrappedTextView.m differs from the pinned source; review the "
            "macOS input scroller compatibility patch before building."
        )
    patched = original.replace(INITIALIZER, INITIALIZER + SCROLLER_SETUP, 1)
    patched = patched.replace(INITIAL_SCROLLER, HIDDEN_INITIAL_SCROLLER, 1)
    if hashlib.sha256(patched).hexdigest() != PATCHED_SHA256:
        raise RuntimeError("Unexpected macOS input scroller patch output.")
    source.write_bytes(patched)
    return True


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    applied = patch_macos_runtime(root)
    print("Applied macOS overlay input scroller patch." if applied else
          "macOS overlay input scroller patch is already applied.")

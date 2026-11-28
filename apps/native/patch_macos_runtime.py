"""Keep the pinned macOS multiline input scroller inside its content bounds.

React Native macOS 0.83.0 initializes RCTWrappedTextView with a legacy vertical
scroller. Fabric does not expose its hideVerticalScrollIndicator property, so
even an empty composer reserves a bright gutter outside the rounded content.
Overlay scrollers retain scrolling for long drafts without reserving that space.
Remove this compatibility patch when the pinned runtime supports the behavior.
"""

import hashlib
import json
from pathlib import Path


RUNTIME_VERSION = "0.83.0"
SOURCE_PATH = Path("Libraries/Text/TextInput/Multiline/RCTWrappedTextView.m")
UPSTREAM_SHA256 = "c3dd72873f93d7d714a4c15ad00ec3c435068e238c08e122097af9c7fea235f1"
PATCHED_SHA256 = "0725dfbdae942cc04679f8634dede24cc782e18c8b58d4f65deaf421036b96ce"
INITIALIZER = b"    _scrollView = [[RCTUIScrollView alloc] initWithFrame:self.bounds];\r\n"
OVERLAY_LINE = b"    _scrollView.scrollerStyle = NSScrollerStyleOverlay;\r\n"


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
    if digest != UPSTREAM_SHA256 or original.count(INITIALIZER) != 1:
        raise RuntimeError(
            "RCTWrappedTextView.m differs from the pinned source; review the "
            "macOS input scroller compatibility patch before building."
        )
    patched = original.replace(INITIALIZER, INITIALIZER + OVERLAY_LINE, 1)
    if hashlib.sha256(patched).hexdigest() != PATCHED_SHA256:
        raise RuntimeError("Unexpected macOS input scroller patch output.")
    source.write_bytes(patched)
    return True


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    applied = patch_macos_runtime(root)
    print("Applied macOS overlay input scroller patch." if applied else
          "macOS overlay input scroller patch is already applied.")

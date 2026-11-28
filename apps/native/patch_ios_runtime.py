"""Preserve native text while Fabric acknowledges the pinned iOS input state.

React Native 0.83.10 reflects each native edit as an OpaquePointer state box.
Reassigning that same state to UIKit can reenter input processing inside the
attributedText setter and overwrite the newer keystrokes when it returns.
Only native acknowledgements are skipped: initial state restoration, Value-mode
JS text/style updates, and explicit text/selection commands retain their paths.
Remove this compatibility patch once the pinned runtime handles the case.
"""

import hashlib
import json
from pathlib import Path


RUNTIME_VERSION = "0.83.10"
SOURCE_PATH = Path("React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputComponentView.mm")
UPSTREAM_SHA256 = "c4fb3c8b25420339188bd99fa1e3669b62a2c5278b06a45e511555a149043a33"
PATCHED_SHA256 = "235bad2d3fd7a2cfaa6fac7c07b6fae378284d32aa11ed7811d8697591f78e61"
STATE_UPDATE = b"""  if (!oldState) {
    _mostRecentEventCount = _state->getData().mostRecentEventCount;
  }

  if (_mostRecentEventCount == _state->getData().mostRecentEventCount) {"""
NATIVE_ACKNOWLEDGEMENT = b"""  if (!oldState) {
    _mostRecentEventCount = _state->getData().mostRecentEventCount;
  }

  // Native edits are already applied to UIKit. Reflecting their opaque state
  // can reenter attributedText assignment and overwrite newer keystrokes.
  // Initial restoration and Value-mode JS text/style updates still apply.
  if (oldState && data.attributedStringBox.getMode() == AttributedStringBox::Mode::OpaquePointer) {
    return;
  }

  if (_mostRecentEventCount == _state->getData().mostRecentEventCount) {"""


def patch_ios_runtime(root: Path) -> bool:
    """Patch exactly the pinned iOS source; return False when already applied."""
    runtime = root / "node_modules/react-native"
    version = json.loads((runtime / "package.json").read_text())["version"]
    if version != RUNTIME_VERSION:
        raise RuntimeError(
            "Review the iOS native input acknowledgement patch before "
            f"using react-native {version}."
        )
    source = runtime / SOURCE_PATH
    original = source.read_bytes()
    digest = hashlib.sha256(original).hexdigest()
    if digest == PATCHED_SHA256:
        return False
    if digest != UPSTREAM_SHA256:
        raise RuntimeError(
            f"{source.name} differs from the pinned source; review the "
            "iOS input acknowledgement patch before building."
        )
    if original.count(STATE_UPDATE) != 1:
        raise RuntimeError(f"Unexpected iOS input patch match in {source.name}.")
    patched = original.replace(STATE_UPDATE, NATIVE_ACKNOWLEDGEMENT, 1)
    if hashlib.sha256(patched).hexdigest() != PATCHED_SHA256:
        raise RuntimeError(f"Unexpected iOS input patch output in {source.name}.")
    source.write_bytes(patched)
    return True


if __name__ == "__main__":
    applied = patch_ios_runtime(Path(__file__).resolve().parents[2])
    print("Applied iOS input acknowledgement patch." if applied else
          "iOS input acknowledgement patch is already applied.")

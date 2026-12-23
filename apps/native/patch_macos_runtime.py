"""Repair the pinned macOS text inputs and image rendering.

Fabric constructs RCTUITextField directly, bypassing RCTSinglelineTextInputView.
Apply the same two single-line settings at construction so long search queries
scroll with the caret instead of wrapping in a fixed-height field.

React Native macOS 0.83.0 initializes RCTWrappedTextView with a legacy vertical
scroller. Fabric does not expose its hideVerticalScrollIndicator property, so
even an empty composer reserves a bright gutter outside the rounded content.
Start without a scroller and let the existing text-change handlers enable it
when content overflows. Auto-hiding overlay scrollers retain scrolling for long
drafts without leaving the empty input's bright gutter behind.

Fabric also addresses the multiline wrapper as its accessibility element. Route
metadata to the real text responder, retaining its native role, value and caret.
Synchronize editability and AX state after backing-view changes. A recycled
multiline input can inherit an ignored responder even when both React inputs
are accessible, so the usual prop comparison skips the needed update.
Snapshot AppKit's mutable text storage when publishing multiline edits. Fabric
compares the last published value with the live text to coalesce selection and
edit events. Aliasing those values can swallow the first edit after Select All.
Report measured glyph bounds when text changes, including padding and the final
empty line, so a height-controlled composer can grow and shrink. Refresh native
image tint layers when tintColor changes without replacing the source image.
When Fabric recycles a tinted control, discard its old AppKit image surface.
Otherwise one control can briefly display a different control's previous icon.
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
RESPONDER_ENABLED = b"  ((NSView *)_backedTextInputView.responder).accessibilityEnabled ="
RESPONDER_ACCESSIBILITY = b"""  NSView *textResponder = (NSView *)_backedTextInputView.responder;
  // Fabric can reuse the same host when switching from a search field to
  // a multiline input. Check the actual NSTextView after the prop diff.
  if (newTextInputProps.multiline && textResponder.accessibilityElement != newTextInputProps.accessible) {
    textResponder.accessibilityElement = newTextInputProps.accessible;
  }
  textResponder.accessibilityEnabled ="""
INPUT_STATE_TEXT = b"  NSAttributedString *attributedString = _backedTextInputView.attributedText;"
SNAPSHOT_STATE_TEXT = INPUT_STATE_TEXT + b"""
#if TARGET_OS_OSX
  // NSTextView mutates the same NSTextStorage on every edit. Share one
  // immutable snapshot between change detection and the Fabric state.
  if (static_cast<const TextInputProps &>(*_props).multiline) {
    attributedString = [attributedString copy];
  }
#endif"""
RESTORE_SELECTION = b"""#else // [macOS
  if (selectedRange.length == 0) {"""
RESTORE_TEXT_AND_SELECTION = b"""#else // [macOS
  // A selection in a restored draft can precede its first actual edit.
  if (static_cast<const TextInputProps &>(*_props).multiline) {
    _lastStringStateWasUpdatedWith = [attributedString copy];
    _ignoreNextTextInputCall = NO;
  }
  if (selectedRange.length == 0) {"""
APPEARANCE_TEXT = b"    _backedTextInputView.attributedText = updated;"
APPEARANCE_SNAPSHOT = APPEARANCE_TEXT + b"""
#if TARGET_OS_OSX
    // Appearance changes already supply an immutable attributed string.
    if (props.multiline) {
      _lastStringStateWasUpdatedWith = updated;
      _ignoreNextTextInputCall = NO;
    }
#endif"""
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
TEXT_INPUT_INTERFACE = b"""@interface RCTTextInputComponentView () <RCTBackedTextInputDelegate, RCTTextInputViewProtocol>
@end"""
TEXT_INPUT_MEASUREMENT_INTERFACE = b"""@interface RCTTextInputComponentView () <RCTBackedTextInputDelegate, RCTTextInputViewProtocol>
- (void)_updateContentSizeIfNeeded;
@end"""
LAYOUT_SIZE_EVENT = b"""  if (!CGSizeEqualToSize(_previousContentSize, _backedTextInputView.contentSize) && _eventEmitter) {
    _previousContentSize = _backedTextInputView.contentSize;
    static_cast<const TextInputEventEmitter &>(*_eventEmitter).onContentSizeChange([self _textInputMetrics]);
  }"""
MEASURED_LAYOUT_SIZE_EVENT = b"""#if TARGET_OS_OSX
  [self _updateContentSizeIfNeeded];
#else
  if (!CGSizeEqualToSize(_previousContentSize, _backedTextInputView.contentSize) && _eventEmitter) {
    _previousContentSize = _backedTextInputView.contentSize;
    static_cast<const TextInputEventEmitter &>(*_eventEmitter).onContentSizeChange([self _textInputMetrics]);
  }
#endif"""
MEASUREMENT_HELPER = b"""#if TARGET_OS_OSX
- (void)_updateContentSizeIfNeeded
{
  if (!_eventEmitter) {
    return;
  }
  CGSize contentSize = _backedTextInputView.contentSize;
  if (CGSizeEqualToSize(_previousContentSize, contentSize)) {
    return;
  }
  // Store before emitting: the host can synchronously schedule another layout.
  _previousContentSize = contentSize;
  auto metrics = [self _textInputMetrics];
  metrics.contentSize = RCTSizeFromCGSize(contentSize);
  static_cast<const TextInputEventEmitter &>(*_eventEmitter).onContentSizeChange(metrics);
}
#endif

- (void)prepareForRecycle"""
TEXT_CHANGE_EVENT = b"""    textInputEventEmitter.onChange([self _textInputMetrics]);
  }
}"""
MEASURED_TEXT_CHANGE_EVENT = b"""    textInputEventEmitter.onChange([self _textInputMetrics]);
  }
#if TARGET_OS_OSX
  [self _updateContentSizeIfNeeded];
#endif
}"""
PROGRAMMATIC_CHANGE_END = b"""  }
#endif // macOS]
}

// Ensure that newly typed text will inherit any custom attributes."""
MEASURED_PROGRAMMATIC_CHANGE_END = b"""  }
  [self _updateContentSizeIfNeeded];
#endif // macOS]
}

// Ensure that newly typed text will inherit any custom attributes."""
DEFAULT_ATTRIBUTES_END = b"""    _comingFromJS = NO;
  }
}
// macOS]"""
MEASURED_DEFAULT_ATTRIBUTES_END = b"""    _comingFromJS = NO;
  }
#if TARGET_OS_OSX
  [self _updateContentSizeIfNeeded];
#endif
}
// macOS]"""
INTRINSIC_CONTENT_SIZE = b"  CGSize contentSize = super.intrinsicContentSize;"
MEASURED_CONTENT_SIZE = b"  CGSize contentSize = [self sizeThatFits:CGSizeMake(self.bounds.size.width, CGFLOAT_MAX)];"
GLYPH_SIZE = b"""  [self.layoutManager glyphRangeForTextContainer:self.textContainer];
  NSRect rect = [self.layoutManager usedRectForTextContainer:self.textContainer];
  CGSize textSize = CGSizeMake(MIN(rect.size.width, size.width), rect.size.height);"""
PADDED_GLYPH_SIZE = b"""  NSTextContainer *container = self.textContainer;
  NSLayoutManager *manager = self.layoutManager;
  UIEdgeInsets insets = self.textContainerInsets;
  // AppKit may defer width tracking until layout; measure the current viewport.
  if (container.widthTracksTextView && self.bounds.size.width > 0) {
    NSSize containerSize = container.containerSize;
    CGFloat width = MAX(0, self.bounds.size.width - insets.left - insets.right);
    if (containerSize.width != width) {
      containerSize.width = width;
      container.containerSize = containerSize;
    }
  }
  [manager ensureLayoutForTextContainer:container];
  NSRect used = [manager usedRectForTextContainer:container];
  CGFloat width = NSMaxX(used);
  CGFloat height = NSMaxY(used);
  if (manager.extraLineFragmentTextContainer == container) {
    NSRect extra = manager.extraLineFragmentUsedRect;
    width = MAX(width, NSMaxX(extra));
    height = MAX(height, NSMaxY(extra));
  }
  CGSize textSize = CGSizeMake(
      MIN(RCTCeilPixelValue(width + insets.left + insets.right), size.width),
      RCTCeilPixelValue(height + insets.top + insets.bottom));"""
PREVIOUS_PADDED_GLYPH_SIZE = PADDED_GLYPH_SIZE.replace(
    b"  UIEdgeInsets insets = self.textContainerInsets;\n", b"", 1
).replace(
    b"self.bounds.size.width - insets.left - insets.right",
    b"self.bounds.size.width - 2 * self.textContainerInset.width",
    1,
).replace(
    b"  CGSize textSize = CGSizeMake(",
    b"  UIEdgeInsets insets = self.textContainerInsets;\n  CGSize textSize = CGSizeMake(",
    1,
)
IMAGE_IMPLEMENTATION = b"""@implementation RCTUIImageView {
  CALayer *_tintingLayer;
}"""
TINT_IMPLEMENTATION = b"""@interface RCTUIImageView ()
- (void)_updateTintColor;
@end

@implementation RCTUIImageView {
  CALayer *_tintingLayer;
}
@synthesize tintColor = _tintColor;"""
IMAGE_SETTER = b"""- (void)setImage:(RCTPlatformImage *)image
{
  CALayer *layer = [self layer];
\x20\x20
  if ([layer contents] != image || [layer backgroundColor] != nil) {
    if (_tintColor) {
      if (!_tintingLayer) {
        _tintingLayer = [CALayer new];
        [_tintingLayer setFrame:self.bounds];
        [_tintingLayer setAutoresizingMask:kCALayerWidthSizable | kCALayerHeightSizable];
        [_tintingLayer setZPosition:1.0];
        CIFilter *sourceInCompositingFilter = [CIFilter filterWithName:@"CISourceInCompositing"];
        [sourceInCompositingFilter setDefaults];
        [_tintingLayer setCompositingFilter:sourceInCompositingFilter];
        [layer addSublayer:_tintingLayer];
      }
      [_tintingLayer setBackgroundColor:_tintColor.CGColor];
    } else {
      [_tintingLayer removeFromSuperlayer];
      _tintingLayer = nil;
    }
\x20\x20\x20\x20
    if (image != nil && [image resizingMode] == NSImageResizingModeTile) {
      [layer setContents:nil];
      [layer setBackgroundColor:[NSColor colorWithPatternImage:image].CGColor];
    } else {
      [layer setContents:image];
      [layer setBackgroundColor:nil];
    }
  }
}"""
REFRESHING_IMAGE_SETTER = b"""- (void)setTintColor:(RCTPlatformColor *)tintColor
{
  _tintColor = tintColor;
  [self _updateTintColor];
}

- (void)_updateTintColor
{
  CALayer *layer = [self layer];
  if (_tintColor) {
    if (!_tintingLayer) {
      _tintingLayer = [CALayer new];
      [_tintingLayer setFrame:self.bounds];
      [_tintingLayer setAutoresizingMask:kCALayerWidthSizable | kCALayerHeightSizable];
      [_tintingLayer setZPosition:1.0];
      CIFilter *sourceInCompositingFilter = [CIFilter filterWithName:@"CISourceInCompositing"];
      [sourceInCompositingFilter setDefaults];
      [_tintingLayer setCompositingFilter:sourceInCompositingFilter];
      [layer addSublayer:_tintingLayer];
    }
    [_tintingLayer setBackgroundColor:_tintColor.CGColor];
  } else {
    [_tintingLayer removeFromSuperlayer];
    _tintingLayer = nil;
  }
}

- (void)setImage:(RCTPlatformImage *)image
{
  CALayer *layer = [self layer];
  [self _updateTintColor];
  if ([layer contents] != image || [layer backgroundColor] != nil) {
    if (image != nil && [image resizingMode] == NSImageResizingModeTile) {
      [layer setContents:nil];
      [layer setBackgroundColor:[NSColor colorWithPatternImage:image].CGColor];
    } else {
      [layer setContents:image];
      [layer setBackgroundColor:nil];
    }
  }
}"""
RECYCLE_IMAGE = b"""  [self _setStateAndResubscribeImageResponseObserver:nullptr];
  _imageView.image = nil;"""
RECYCLE_ICON = RECYCLE_IMAGE + b"""
#if TARGET_OS_OSX
  // Clearing the image does not clear the presentation of a reused NSImageView.
  // Keep the Fabric host and the image cache. Preserve style because updateProps
  // only writes properties that differ from those of the previous control.
  if (_imageView.tintColor) {
    RCTUIImageViewAnimated *replacement = [RCTUIImageViewAnimated new];
    replacement.contentMode = _imageView.contentMode;
    replacement.clipsToBounds = _imageView.clipsToBounds;
    replacement.layer.minificationFilter = _imageView.layer.minificationFilter;
    replacement.layer.magnificationFilter = _imageView.layer.magnificationFilter;
    replacement.tintColor = _imageView.tintColor;
    _imageView = replacement;
    self.contentView = _imageView;
  }
#endif"""

MEASURED_INPUT_REPLACEMENTS = (
    (ACCESSIBILITY_GETTER, RESPONDER_GETTER),
    (PROPS_UPDATE, EDITABLE_UPDATE),
    (TEXT_INPUT_INTERFACE, TEXT_INPUT_MEASUREMENT_INTERFACE),
    (LAYOUT_SIZE_EVENT, MEASURED_LAYOUT_SIZE_EVENT),
    (b"- (void)prepareForRecycle", MEASUREMENT_HELPER),
    (TEXT_CHANGE_EVENT, MEASURED_TEXT_CHANGE_EVENT),
    (PROGRAMMATIC_CHANGE_END, MEASURED_PROGRAMMATIC_CHANGE_END),
    (DEFAULT_ATTRIBUTES_END, MEASURED_DEFAULT_ATTRIBUTES_END),
)
ACCESSIBLE_INPUT_REPLACEMENTS = (
    *MEASURED_INPUT_REPLACEMENTS,
    (RESPONDER_ENABLED, RESPONDER_ACCESSIBILITY),
)

SINGLE_LINE_FIELD = Path("Libraries/Text/TextInput/Singleline/RCTUITextField.mm")
FIELD_BORDER = b"    [self setBordered:NO];"
SINGLE_LINE_SETUP = b"""
    self.cell.scrollable = YES;
    self.cell.usesSingleLineMode = YES;"""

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
        "patched": "6202d3b3591a31250eb51c879466427cf483842d020ee25d5e43efcbcad5aebd",
        "previous": {
            "c5a5c183e9b913838a2c7a642d8d6f010a40e285fff4856b9421e066a0376a77":
                ((RESPONDER_GETTER, ACCESSIBILITY_GETTER),),
            "8f15c2037adf3de4234c5132b22e0704921395e6a77c41a9a5aeff19f0f577e3": (
                (RESPONDER_GETTER, ACCESSIBILITY_GETTER),
                (EDITABLE_UPDATE, PROPS_UPDATE),
            ),
            "e7913e64113008a0c595a3852606eafdaf8567907673637a31b62dcc82a4ae11":
                tuple((after, before) for before, after in reversed(MEASURED_INPUT_REPLACEMENTS)),
            "542199287e0055c8ea5f43d46b4cd30fcffe6ece9041580279974844aa027da3":
                tuple((after, before) for before, after in reversed(ACCESSIBLE_INPUT_REPLACEMENTS)),
        },
        "replacements": (
            *ACCESSIBLE_INPUT_REPLACEMENTS,
            (INPUT_STATE_TEXT, SNAPSHOT_STATE_TEXT),
            (RESTORE_SELECTION, RESTORE_TEXT_AND_SELECTION),
            (APPEARANCE_TEXT, APPEARANCE_SNAPSHOT),
        ),
    },
    {
        "path": Path("React/Fabric/Mounting/ComponentViews/TextInput/RCTTextInputUtils.mm"),
        "upstream": "4003d9359875975ea47ceaed0385ecdf1364b510a740301afe365e923cee230b",
        "patched": "4570871c902f38ce7ebb83e4203c23c3902a54df3262b844fa040f3c48cb660d",
        "replacements": ((ACCESSIBILITY_COPY, RESPONDER_COPY),),
    },
    {
        "path": Path("Libraries/Text/TextInput/Multiline/RCTUITextView.mm"),
        "upstream": "8243c1293891f66d26341da397af6707b367769a80ad47ea556200172375b393",
        "patched": "9f8183c364ec0ffa252f2c9fe6f35aa5b43159910291d1cfe1aacfbae15109ce",
        "previous": {
            "0d5daab502e1d6985fd7f5e3f8ca60a31a97a17d701183642769b44c1490e829": (
                (MEASURED_CONTENT_SIZE, INTRINSIC_CONTENT_SIZE),
                (PREVIOUS_PADDED_GLYPH_SIZE, GLYPH_SIZE),
            ),
        },
        "replacements": (
            (INTRINSIC_CONTENT_SIZE, MEASURED_CONTENT_SIZE),
            (GLYPH_SIZE, PADDED_GLYPH_SIZE),
        ),
    },
    {
        "path": Path("ReactApple/Libraries/RCTUIKit/RCTUIImageView.m"),
        "upstream": "fa28fbb2b3e6211ea40368e20a9438cc2fd7369ec4397d0fe65921a4cdeda7e9",
        "patched": "68dd587c6a69ec98dcc71688e8bd01b668c6943736de375ead978bf6e5ce9bec",
        "replacements": (
            (IMAGE_IMPLEMENTATION, TINT_IMPLEMENTATION),
            (IMAGE_SETTER, REFRESHING_IMAGE_SETTER),
        ),
    },
    {
        "path": Path("React/Fabric/Mounting/ComponentViews/Image/RCTImageComponentView.mm"),
        "upstream": "e6ee2fdef9b65ece5b9d31f7f617f24650673b1fe1a6079c0ab6259dec2e4cec",
        "patched": "daabc12323c59b3080fccdb6a72a17300a207308fd92d30b6981c9e8827eb840",
        "replacements": ((RECYCLE_IMAGE, RECYCLE_ICON),),
    },
    {
        "path": SINGLE_LINE_FIELD,
        "upstream": "13f53b25f22939897caf3138f763ee860aecd54094f3a3cef5406127c9b37622",
        "patched": "d501ce03c7aabb26750ac14096735f91055179be05311518d257e84508b823ac",
        "replacements": ((FIELD_BORDER, FIELD_BORDER + SINGLE_LINE_SETUP),),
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

import { requireNativeComponent, StyleSheet, View, type ViewProps } from "react-native";
import type { BackLayerProps } from "./BackLayer";
import { backSwipeEdge } from "./navigation";

const NativeLayer = requireNativeComponent<ViewProps & {
  swipeEnabled: boolean;
  edgeWidth: number;
  onBackSwipe: () => void;
}>("DPBackLayer");

/** Each route owns one keyed layer. Its predecessor remains visible underneath,
 * isolated from both touch and accessibility until the return is committed. */
export function BackLayer({ children, background, onBack, disabled, covered, inline }: BackLayerProps) {
  if (inline) return <>{children}</>;
  const enabled = !disabled && !covered;
  return (
    <NativeLayer style={StyleSheet.absoluteFill} swipeEnabled={enabled} edgeWidth={backSwipeEdge} onBackSwipe={onBack}
      pointerEvents={covered ? "none" : "auto"} accessibilityElementsHidden={covered}>
      <View collapsable={false} style={{ flex: 1, backgroundColor: background }}
        onAccessibilityEscape={enabled ? onBack : undefined}>
        {children}
      </View>
    </NativeLayer>
  );
}

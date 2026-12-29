import { createContext, createElement, forwardRef, memo, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { Image, Platform, Pressable as NativePressable, type PressableProps, StyleSheet, Text, View, NativeModules, type GestureResponderEvent, type ViewStyle } from "react-native";
import iconRegistry from "../../design/icons.json";
type IconName = keyof typeof iconRegistry.icons;
const iconNodes = iconRegistry.icons;
import type { AppColors } from "./theme";

// AppKit does not infer a hand cursor from the accessibility role. Style
// the actual hit target, also for icon-only buttons. Resizers and draggable
// rows can supply their more specific cursors in the regular style prop.
export const Pressable = Platform.OS === "macos"
  ? forwardRef<View, PressableProps>(function MacPressable({ style, ...props }, ref) {
      const cursor = !props.disabled && (props.onPress || props.onLongPress) && { cursor: "pointer" as const };
      return <NativePressable ref={ref} {...props} style={state => [
        cursor, typeof style === "function" ? style(state) : style,
      ]} />;
    })
  : NativePressable;

// The upstream RN types list the iOS subset. Fabric on Mac understands
// the CSS grab, grabbing and col-resize cursor names as well.
export function pointerStyle(cursor: "grab" | "grabbing" | "col-resize") {
  return { cursor } as unknown as ViewStyle;
}

export const commandKey = Platform.OS === "macos" ||
  (Platform.OS === "web" && typeof navigator !== "undefined" && /Mac/.test(navigator.platform)) ? "⌘" : "Ctrl";
export const dismissArea = Platform.OS === "web" ? { dataSet: { dismissArea: "" } } : {};
export const DismissPopover = createContext<React.RefObject<(() => void) | undefined> | null>(null);
// The Mac keeps its keyboard, pointer and desktop controls even in a small
// window. Each pane adapts to its own width, independently of this choice.
export const DesktopMode = createContext(Platform.OS === "macos");
export const useDesktop = () => useContext(DesktopMode);

export function useHover() {
  const [hovered, set] = useState(false);
  return { hovered, onHoverIn: () => set(true), onHoverOut: () => set(false) };
}

// RN Web filters the title prop on a Pressable. Set the native DOM tooltip
// on the actual button so focus and the hit target remain a single element.
export function hint(label: string) {
  if (Platform.OS === "web") return { ref: (node: View | null) => {
    (node as unknown as HTMLElement | null)?.setAttribute("title", label);
  } };
  return Platform.OS === "macos" ? { tooltip: label } : {};
}

export function CreateButton({ colors, label, testID, onPress, disabled, accessibleLabel }: {
  colors: AppColors; label: string; testID?: string; onPress: () => void;
  disabled?: boolean; accessibleLabel?: string;
}) {
  const { hovered, ...hover } = useHover();
  return (
    <Pressable {...hover} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibleLabel ?? label} testID={testID}
      onPress={onPress} style={({ pressed }) => ({
        flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 13,
        minHeight: 34, borderRadius: 9, backgroundColor: colors.lime,
        opacity: disabled ? .4 : pressed ? .65 : hovered ? .83 : 1,
      })}>
      <Icon name="plus" color={colors.onLime} size={16} />
      <Text style={{ color: colors.onLime, fontSize: 14, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

// RN Web exposes ARIA properties directly; native hosts use accessibilityState.
export function webA11y(state: {
  selected?: boolean;
  pressed?: boolean;
  checked?: boolean | "mixed";
  expanded?: boolean;
  disabled?: boolean;
  hidden?: boolean;
}) {
  if (Platform.OS !== "web") return {};
  return {
    "aria-selected": state.selected,
    "aria-pressed": state.pressed,
    "aria-checked": state.checked,
    "aria-expanded": state.expanded,
    "aria-disabled": state.disabled,
    "aria-hidden": state.hidden,
  };
}

export function haptic() {
  if (Platform.OS !== "web") NativeModules.DPEditor?.selectionHaptic?.();
}
/** A list row can keep its event handler across renders while opening the
 * current version of a message. Invoke only from user input after layout. */
export function useListAction<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
  const latest = useRef(callback);
  useLayoutEffect(() => {
    latest.current = callback;
  }, [callback]);
  return useCallback((...args: Args) => latest.current(...args), []);
}

export const Icon = memo(function Icon({
  name,
  color,
  size = 22,
  rotate = 0,
}: {
  name: IconName;
  color: string;
  size?: number;
  rotate?: number;
}) {
  const entry = iconNodes[name];
  if (Platform.OS === "web") {
    return createElement(
      "svg",
      {
        xmlns: "http://www.w3.org/2000/svg",
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: color,
        strokeWidth: 1.75,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
        focusable: false,
        style: {
          display: "block",
          flexShrink: 0,
          transform: `rotate(${rotate}deg)`,
        },
      },
      ...entry.nodes.map(([tag, attrs], index) =>
        createElement(tag as string, {
          ...Object.fromEntries(
            Object.entries(attrs).map(([key, value]) => [
              key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
              value,
            ]),
          ),
          key: index,
        }),
      ),
    );
  }
  return (
    <Image
      accessible={false}
      source={{ uri: `dp-${name}.png` }}
      style={{
        width: size,
        height: size,
        tintColor: color,
        transform: [{ rotate: `${rotate}deg` }],
      }}
    />
  );
});
export function IconButton({
  name,
  label,
  onPress,
  colors,
  iconColor,
  testID,
  keepTextFocus,
  active,
  disabled,
  style,
  compact,
  size,
}: {
  name: IconName;
  label: string;
  onPress?: (event: GestureResponderEvent) => void;
  colors: AppColors;
  iconColor?: string;
  testID?: string;
  keepTextFocus?: boolean;
  active?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
  compact?: boolean;
  size?: number;
}) {
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  return (
    <Pressable
      {...(desktop ? hover : {})}
      {...(desktop ? hint(label) : {})}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{
        disabled: Boolean(disabled),
        selected: Boolean(active),
      }}
      {...webA11y({ disabled: Boolean(disabled), pressed: active })}
      // Only suppress the browser's focus transfer. Cancelling pointerdown
      // would also suppress the tap that activates the button in WebKit.
      {...(Platform.OS === "web" && keepTextFocus
        ? {
            onMouseDown: (event: { button: number; preventDefault(): void }) => {
              if (event.button === 0) event.preventDefault();
            },
          }
        : {})}
      testID={testID}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        compact && { width: 30, height: 30, borderRadius: 7 },
        {
          opacity: disabled ? 0.4 : pressed ? 0.55 : 1,
          backgroundColor: active || (desktop && hovered && !disabled) ? colors.tool : "transparent",
        },
        style,
      ]}
    >
      <Icon name={name} size={size ?? (compact ? 17 : 22)} color={iconColor ?? colors.text} />
    </Pressable>
  );
}
export function Rule({ colors }: { colors: AppColors }) {
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.line }} />;
}
const styles = StyleSheet.create({
  button: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
});

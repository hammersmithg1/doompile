import { createElement, memo, useCallback, useLayoutEffect, useRef } from "react";
import { Image, Platform, Pressable, StyleSheet, View, NativeModules, type ViewStyle } from "react-native";
import iconRegistry from "../../design/icons.json";
type IconName = keyof typeof iconRegistry.icons;
const iconNodes = iconRegistry.icons;
import type { AppColors } from "./theme";

// RN Web exposes ARIA properties directly; native hosts use accessibilityState.
export function webA11y(state: {
  selected?: boolean;
  pressed?: boolean;
  checked?: boolean;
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
}: {
  name: IconName;
  label: string;
  onPress?: () => void;
  colors: AppColors;
  iconColor?: string;
  testID?: string;
  keepTextFocus?: boolean;
  active?: boolean;
  disabled?: boolean;
  style?: ViewStyle;
}) {
  return (
    <Pressable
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
        {
          opacity: disabled ? 0.4 : pressed ? 0.55 : 1,
          backgroundColor: active ? colors.tool : "transparent",
        },
        style,
      ]}
    >
      <Icon name={name} color={iconColor ?? colors.text} />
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

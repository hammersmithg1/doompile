import {
  Image,
  Platform,
  Pressable,
  StyleSheet,
  View,
  NativeModules,
  type ViewStyle,
} from "react-native";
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
export function Icon({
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
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">${entry.nodes
    .map(
      ([tag, attrs]) =>
        `<${tag} ${Object.entries(attrs)
          .map(([key, value]) => `${key}="${value}"`)
          .join(" ")}/>`,
    )
    .join("")}</svg>`;
  return (
    <Image
      accessible={false}
      source={{
        uri:
          Platform.OS === "web"
            ? `data:image/svg+xml;utf8,${svg}`
            : `dp-${name}.png`,
      }}
      style={{
        width: size,
        height: size,
        tintColor: Platform.OS === "web" ? undefined : color,
        transform: [{ rotate: `${rotate}deg` }],
      }}
    />
  );
}
export function IconButton({
  name,
  label,
  onPress,
  colors,
  iconColor,
  testID,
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
  return (
    <View
      style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.line }}
    />
  );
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

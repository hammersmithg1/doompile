import type { ComponentProps, ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { Pressable, Icon, useDesktop, useHover, webA11y } from "./Ui";
import type { AppColors } from "./theme";

export function SettingsGroup({ children, colors, title }: { children: ReactNode; colors: AppColors; title?: string }) {
  const desktop = useDesktop();
  return (
    <View style={{ gap: 8 }}>
      {title && (
        <Text accessibilityRole="header" style={[s.heading, { color: colors.muted }]}>{title}</Text>
      )}
      <View style={[s.group, { backgroundColor: colors.surface, borderColor: colors.line }, desktop && { borderWidth: 1 }]}>
        <View style={s.rows}>{children}</View>
      </View>
    </View>
  );
}

export function SettingsRow({
  colors, icon, label, value, valueID, detail, detailID, alert, action, testID, expanded, checked, disabled, onPress,
}: {
  colors: AppColors;
  icon?: ComponentProps<typeof Icon>["name"];
  label: string;
  value?: string;
  valueID?: string;
  detail?: string;
  detailID?: string;
  alert?: boolean;
  action?: ReactNode;
  testID?: string;
  expanded?: boolean;
  checked?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  const row = [s.row, desktop && s.desktopRow];
  const spoken = [label, value, detail].filter(Boolean).join(" · ");
  // AppKit doesn't expose a nested RN Text on its own. Give a read-only
  // status one named node. Interactive rows announce it on the button.
  const readStatus = Platform.OS === "macos" && !onPress && !!detail;
  const body = (
    <>
      <View style={[s.line, { backgroundColor: colors.line }, desktop && { left: 44 }, !icon && { left: 14 }]} />
      {icon && <Icon name={icon} color={checked ? colors.brand : colors.muted} size={desktop ? 18 : 20} />}
      <View style={s.name} {...(readStatus ? {
        accessible: true, accessibilityLabel: spoken, accessibilityLiveRegion: "polite" as const, testID: detailID,
      } : {})}>
        <Text style={{ color: colors.text, fontSize: desktop ? 15 : 16, fontWeight: checked ? "600" : "400" }}>{label}</Text>
        {!!detail && (
          <Text testID={readStatus ? undefined : detailID} accessibilityLiveRegion="polite"
            style={{ color: alert ? colors.danger : colors.muted, fontSize: 13, lineHeight: 18 }}>{detail}</Text>
        )}
      </View>
      {!!value && (
        <Text numberOfLines={1} testID={valueID} style={[s.value, { color: alert ? colors.danger : colors.muted }]}>
          {value}
        </Text>
      )}
      {action ?? (checked !== undefined
        ? checked && <View style={[s.check, { backgroundColor: colors.lime }]}><Icon name="check" size={16} color={colors.onLime} /></View>
        : onPress && <Icon name="chevron-right" size={17} color={colors.muted} rotate={expanded ? 90 : 0} />)}
    </>
  );
  return onPress ? (
    <Pressable
      testID={testID}
      {...(desktop ? hover : {})}
      accessibilityRole={checked === undefined ? "button" : "radio"}
      accessibilityLabel={spoken}
      accessibilityState={{ expanded, checked, disabled }}
      {...webA11y({ expanded, checked, disabled })}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [row, (pressed || hovered) && { backgroundColor: colors.tool }]}
    >
      {body}
    </Pressable>
  ) : (
    <View testID={testID} style={row}>{body}</View>
  );
}

const s = StyleSheet.create({
  heading: { fontWeight: "600", fontSize: 13, paddingHorizontal: 4 },
  group: { borderRadius: 14, overflow: "hidden" },
  // Clip just the first separator. Rows can come from independent platform adapters.
  rows: { marginTop: -StyleSheet.hairlineWidth },
  line: { position: "absolute", height: StyleSheet.hairlineWidth, left: 48, right: 14, top: 0 },
  row: {
    flexDirection: "row", alignItems: "center", gap: 10, minHeight: 51,
    paddingHorizontal: 14, paddingVertical: 10,
  },
  desktopRow: { minHeight: 46, paddingVertical: 8 },
  name: { flex: 1, minWidth: 0, gap: 2, marginLeft: 2 },
  value: { fontSize: 14, maxWidth: "42%", flexShrink: 1, textAlign: "right" },
  check: { width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
});

import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import tokens from "../../design/tokens.json";
import { Icon, webA11y } from "./Ui";
import type { AppColors } from "./theme";

const tiles = tokens.settings;

export function SettingsGroup({ children, colors }: { children: ReactNode; colors: AppColors }) {
  return (
    <View style={[s.group, { backgroundColor: colors.surface }]}>
      <View style={s.rows}>{children}</View>
    </View>
  );
}

export function SettingsRow({
  colors, icon, tile, label, value, valueID, detail, alert, action, testID, expanded, onPress,
}: {
  colors: AppColors;
  icon: ComponentProps<typeof Icon>["name"];
  tile: Exclude<keyof typeof tiles, "glyph">;
  label: string;
  value?: string;
  valueID?: string;
  detail?: ReactNode;
  alert?: boolean;
  action?: ReactNode;
  testID?: string;
  expanded?: boolean;
  onPress?: () => void;
}) {
  const body = (
    <>
      <View style={[s.line, { backgroundColor: colors.line }]} />
      <View style={[s.tile, { backgroundColor: tiles[tile] }]}>
        <Icon name={icon} color={tiles.glyph} size={19} />
      </View>
      <View style={s.name}>
        <Text style={{ color: colors.text, fontSize: 17, letterSpacing: -.2 }}>{label}</Text>
        {detail}
      </View>
      {!!value && (
        <Text numberOfLines={1} testID={valueID} style={[s.value, { color: alert ? colors.danger : colors.muted }]}>
          {value}
        </Text>
      )}
      {action ?? (onPress && <Icon name="chevron-right" size={18} color={colors.muted} rotate={expanded ? 90 : 0} />)}
    </>
  );
  return onPress ? (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={value ? label + " · " + value : detail ? undefined : label}
      accessibilityState={{ expanded }}
      {...webA11y({ expanded })}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: colors.tool }]}
    >
      {body}
    </Pressable>
  ) : (
    <View testID={testID} style={s.row}>{body}</View>
  );
}

const s = StyleSheet.create({
  group: { borderRadius: 22, overflow: "hidden" },
  // Clip just the first separator. Rows can come from independent platform
  // adapters and some are absent when the corresponding service isn't built.
  rows: { marginTop: -StyleSheet.hairlineWidth },
  line: { position: "absolute", height: StyleSheet.hairlineWidth, left: 60, right: 16, top: 0 },
  row: {
    flexDirection: "row", alignItems: "center", gap: 7, minHeight: 53,
    paddingLeft: 16, paddingRight: 13, paddingVertical: 9,
  },
  tile: {
    width: 30, height: 30, borderRadius: 8, justifyContent: "center", alignItems: "center", marginRight: 7,
  },
  name: { flex: 1, minWidth: 0, gap: 3 },
  value: { fontSize: 16, maxWidth: "43%", flexShrink: 1, textAlign: "right" },
});

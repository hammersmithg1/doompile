import type { ComponentProps, ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import tokens from "../../design/tokens.json";
import { Pressable, Icon, useDesktop, useHover, webA11y } from "./Ui";
import { desktopPanel, type AppColors } from "./theme";

const tiles = tokens.settings;

export function SettingsGroup({ children, colors, title }: { children: ReactNode; colors: AppColors; title?: string }) {
  const desktop = useDesktop();
  return (
    <View style={{ gap: 8 }}>
      {desktop && title && (
        <Text accessibilityRole="header" style={{ color: colors.muted, fontWeight: "600", fontSize: 13 }}>{title}</Text>
      )}
      <View style={[s.group, { backgroundColor: desktop ? desktopPanel(colors) : colors.surface },
        desktop && { borderWidth: 1, borderColor: colors.line, borderRadius: 12 }]}>
        <View style={s.rows}>{children}</View>
      </View>
    </View>
  );
}

export function SettingsRow({
  colors, icon, tile, label, value, valueID, detail, detailID, alert, action, testID, expanded, onPress,
}: {
  colors: AppColors;
  icon: ComponentProps<typeof Icon>["name"];
  tile: Exclude<keyof typeof tiles, "glyph">;
  label: string;
  value?: string;
  valueID?: string;
  detail?: string;
  detailID?: string;
  alert?: boolean;
  action?: ReactNode;
  testID?: string;
  expanded?: boolean;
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
      <View style={[s.line, { backgroundColor: colors.line }, desktop && { left: 47 }]} />
      <View style={[s.tile, { backgroundColor: tiles[tile] }, desktop && s.desktopTile]}>
        <Icon name={icon} color={tiles.glyph} size={desktop ? 15 : 19} />
      </View>
      <View style={s.name} {...(readStatus ? {
        accessible: true, accessibilityLabel: spoken, accessibilityLiveRegion: "polite" as const, testID: detailID,
      } : {})}>
        <Text style={{ color: colors.text, fontSize: desktop ? 15 : 17, letterSpacing: -.2 }}>{label}</Text>
        {!!detail && (
          <Text testID={readStatus ? undefined : detailID} accessibilityLiveRegion="polite"
            style={{ color: alert ? colors.danger : colors.muted, fontSize: 13, lineHeight: 18 }}>{detail}</Text>
        )}
      </View>
      {!!value && (
        <Text numberOfLines={1} testID={valueID} style={[s.value, { color: alert ? colors.danger : colors.muted }, desktop && { fontSize: 14 }]}>
          {value}
        </Text>
      )}
      {action ?? (onPress && <Icon name="chevron-right" size={18} color={colors.muted} rotate={expanded ? 90 : 0} />)}
    </>
  );
  return onPress ? (
    <Pressable
      testID={testID}
      {...(desktop ? hover : {})}
      accessibilityRole="button"
      accessibilityLabel={spoken}
      accessibilityState={{ expanded }}
      {...webA11y({ expanded })}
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
  desktopTile: { width: 24, height: 24, borderRadius: 6, marginRight: 4 },
  desktopRow: { minHeight: 44, paddingLeft: 12, paddingVertical: 6 },
  name: { flex: 1, minWidth: 0, gap: 3 },
  value: { fontSize: 16, maxWidth: "43%", flexShrink: 1, textAlign: "right" },
});

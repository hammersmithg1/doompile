import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from "react-native";
import { Icon, useDesktop, useHover } from "./Ui";
import { appColors } from "./theme";
import { modes, statusLabel, type AgentStatus, type Mode } from "./agents";

export const AgentPalette = createContext(appColors(false));
export const usePalette = () => useContext(AgentPalette);
type Glyph = ComponentProps<typeof Icon>["name"];
export function Button({
  label,
  press,
  icon,
  selected,
  primary,
  danger,
  disabled,
  testID,
  quiet = false,
  grow = false,
}: {
  label: string;
  press: () => void;
  icon?: Glyph;
  selected?: boolean;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  testID?: string;
  quiet?: boolean;
  grow?: boolean;
}) {
  const c = usePalette(),
    desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  const color = primary ? c.onLime : danger ? c.danger : selected ? c.accent : c.text;
  return (
    <Pressable
      {...(desktop ? hover : {})}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, selected: !!selected }}
      disabled={disabled}
      onPress={press}
      testID={testID}
      style={({ pressed }) => [
        s.button,
        {
          minHeight: desktop ? 32 : 44,
          flexGrow: grow ? 1 : 0,
          opacity: disabled ? 0.46 : pressed ? 0.68 : 1,
          backgroundColor: primary
            ? c.lime
            : selected
              ? c.limeSoft
              : hovered
                ? c.line
                : quiet
                  ? "transparent"
                  : c.tool,
        },
      ]}
    >
      {icon && <Icon name={icon} color={color} size={16} />}
      <Text
        style={{
          color,
          fontSize: desktop ? 13 : 15,
          fontWeight: primary || selected ? "600" : "500",
          flexShrink: 1,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
export function Line({
  label,
  detail,
  icon,
  press,
  last,
  aside,
  testID,
  selected,
  alert,
}: {
  label: string;
  detail?: string;
  icon?: Glyph;
  press?: () => void;
  last?: boolean;
  aside?: ReactNode;
  testID?: string;
  selected?: boolean;
  alert?: boolean;
}) {
  const c = usePalette(),
    desktop = useDesktop();
  const { hovered, ...hover } = useHover();
  const body = (
    <>
      {icon && <Icon name={icon} color={alert ? c.danger : selected ? c.accent : c.muted} size={18} />}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text
          style={{
            color: alert ? c.danger : c.text,
            fontSize: desktop ? 14 : 16,
            fontWeight: selected ? "600" : "500",
            lineHeight: 20,
          }}
          numberOfLines={2}
        >
          {label}
        </Text>
        {!!detail && (
          <Text style={{ color: c.muted, fontSize: 13, lineHeight: 17 }} numberOfLines={3}>
            {detail}
          </Text>
        )}
      </View>
      {aside ??
        (press && (
          <Icon name={selected ? "check" : "chevron-right"} size={16} color={selected ? c.accent : c.muted} />
        ))}
    </>
  );
  const style = [
    s.line,
    { minHeight: desktop ? 43 : 53, borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth, borderColor: c.line },
  ];
  return press ? (
    <Pressable
      {...(desktop ? hover : {})}
      accessible
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      accessibilityLabel={[label, detail].filter(Boolean).join(" · ")}
      onPress={press}
      testID={testID}
      style={({ pressed }) => [
        style,
        { backgroundColor: pressed || hovered ? c.tool : selected ? c.limeSoft : "transparent" },
      ]}
    >
      {body}
    </Pressable>
  ) : (
    <View style={style} testID={testID}>
      {body}
    </View>
  );
}
export function Hint({
  children,
  alert,
  selectable = false,
  emphasis = false,
}: {
  children: ReactNode;
  alert?: boolean;
  selectable?: boolean;
  emphasis?: boolean;
}) {
  const c = usePalette();
  return (
    <Text
      selectable={selectable}
      style={{ color: alert ? c.danger : emphasis ? c.text : c.muted, fontSize: 13, lineHeight: 18 }}
    >
      {children}
    </Text>
  );
}
export function Heading({ children, big }: { children: ReactNode; big?: boolean }) {
  const c = usePalette();
  return (
    <Text
      accessibilityRole="header"
      style={{
        color: big ? c.text : c.muted,
        fontSize: big ? 22 : 13,
        lineHeight: big ? 28 : 18,
        letterSpacing: big ? -0.55 : 0,
        fontWeight: "600",
      }}
    >
      {children}
    </Text>
  );
}
export function Section({
  children,
  title,
  plain = false,
}: {
  children: ReactNode;
  title?: string;
  plain?: boolean;
}) {
  const c = usePalette();
  return (
    <View style={{ gap: 8 }}>
      {!!title && <Heading>{title}</Heading>}
      <View style={plain ? { gap: 9 } : [s.group, { backgroundColor: c.surface, borderColor: c.line }]}>
        {children}
      </View>
    </View>
  );
}
export function Field({ label, style, ...input }: TextInputProps & { label: string }) {
  const c = usePalette(),
    desktop = useDesktop();
  const [focus, setFocus] = useState(false);
  return (
    <TextInput
      accessibilityLabel={label}
      placeholderTextColor={c.muted}
      {...input}
      onFocus={(e) => {
        setFocus(true);
        input.onFocus?.(e);
      }}
      onBlur={(e) => {
        setFocus(false);
        input.onBlur?.(e);
      }}
      style={[
        s.field,
        {
          borderColor: focus ? c.accent : c.line,
          backgroundColor: c.surface,
          color: c.text,
          fontSize: desktop ? 14 : 16,
          minHeight: input.multiline ? 90 : desktop ? 38 : 46,
        },
        input.multiline && { textAlignVertical: "top", lineHeight: 21 },
        Platform.OS === "web" && { outlineWidth: 0 },
        style,
      ]}
    />
  );
}
export function ModePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Mode;
  onChange: (m: Mode) => void;
}) {
  const c = usePalette(),
    desktop = useDesktop();
  return (
    <View style={{ gap: 7, paddingHorizontal: 12, paddingVertical: 10 }}>
      <Text style={{ color: c.text, fontSize: desktop ? 14 : 16 }}>{label}</Text>
      <View style={[s.inline, { backgroundColor: c.tool, borderRadius: 9, padding: 3, gap: 2 }]}>
        {(["deny", "ask", "allow"] as Mode[]).map((mode) => (
          <Pressable
            key={mode}
            accessibilityRole="button"
            accessibilityLabel={label + " · " + modes[mode]}
            accessibilityState={{ selected: mode === value }}
            onPress={() => onChange(mode)}
            style={({ pressed }) => ({
              flex: 1,
              paddingHorizontal: 3,
              borderRadius: 7,
              alignItems: "center",
              justifyContent: "center",
              minHeight: desktop ? 28 : 40,
              backgroundColor: mode === value ? c.surface : "transparent",
              opacity: pressed ? 0.6 : 1,
            })}
          >
            <Text
              style={{
                color: mode === value ? c.text : c.muted,
                fontWeight: mode === value ? "600" : "400",
                fontSize: desktop ? 12 : 13,
              }}
            >
              {modes[mode]}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}
export function State({ value, label }: { value: AgentStatus; label?: string }) {
  const c = usePalette();
  const color =
    value === "failed"
      ? c.danger
      : value === "waiting"
        ? c.link
        : value === "running" || value === "queued"
          ? c.accent
          : c.muted;
  return (
    <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }} accessibilityLiveRegion="polite">
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} />
      <Text style={{ fontWeight: "500", fontSize: 12, color }}>{label ?? statusLabel[value]}</Text>
    </View>
  );
}
export const s = StyleSheet.create({
  inline: { flexDirection: "row", alignItems: "center", gap: 7 },
  wrap: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  group: { borderRadius: 13, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  line: { flexDirection: "row", paddingHorizontal: 13, paddingVertical: 10, gap: 11, alignItems: "center" },
  field: { borderRadius: 11, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 9, minWidth: 0 },
  button: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 9,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    flexShrink: 1,
  },
  fill: { flex: 1, minHeight: 0, minWidth: 0 },
  body: { padding: 17, paddingBottom: 30, gap: 21 },
  inset: { padding: 13, gap: 10 },
});

import { Image, Keyboard, Platform, Text, View } from "react-native";
import { Pressable, hint, useDesktop, useHover, webA11y } from "./Ui";
import type { AgentControls } from "./agent-client";
import { defaultIdentity, type AgentQuota, type VoidIdentity } from "./agents";
import { voidAvatarSource } from "./branding";
import type { AppColors } from "./theme";

export function AgentAvatar({
  identity = defaultIdentity,
  size = 30,
}: {
  identity?: VoidIdentity;
  size?: number;
}) {
  const uri = identity.avatar;
  if (uri && !uri.startsWith("data:image/"))
    return (
      <Text
        accessible={false}
        numberOfLines={1}
        style={{ textAlign: "center", fontSize: size * 0.76, width: size, lineHeight: size }}
      >
        {uri}
      </Text>
    );
  return (
    <Image
      accessible={false}
      resizeMode={uri ? "cover" : "contain"}
      style={{ width: size, height: size, borderRadius: uri ? size / 2 : 0 }}
      source={uri ? { uri } : voidAvatarSource()}
    />
  );
}
export function AgentButton({
  control,
  colors,
  compact = false,
  tab,
  disabled = false,
}: {
  control: AgentControls;
  colors: AppColors;
  compact?: boolean;
  tab?: number;
  disabled?: boolean;
}) {
  const desktop = useDesktop(),
    { hovered, ...hover } = useHover();
  const { waiting, active, unread } = control.badge;
  const count = waiting || active || unread;
  const status = waiting ? "Ждут решения" : active ? "В работе" : "Новые";
  const label = control.identity.name + (count ? " · " + status + " " + count : "");
  const selected = !!control.panel;
  const button = (
    <Pressable
      {...(desktop ? hover : {})}
      {...(compact ? hint(label) : {})}
      testID="open-agents"
      // Route the entire tab, including the avatar and live activity dot,
      // to the same responder throughout the gesture.
      pointerEvents={Platform.OS === "ios" ? "box-only" : undefined}
      accessibilityRole={tab && Platform.OS === "web" ? "tab" : "button"}
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      {...(tab ? webA11y({ selected, disabled }) : {})}
      disabled={disabled}
      onPress={() => {
        Keyboard.dismiss();
        if (selected && desktop) control.close();
        else if (!selected) control.show();
      }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: tab ? 26 : 8,
        minHeight: tab ? 48 : desktop ? 35 : 44,
        minWidth: tab ?? (desktop ? 34 : 44),
        gap: 8,
        paddingHorizontal: compact ? 0 : 8,
        opacity: pressed ? 0.65 : 1,
        backgroundColor: tab
          ? selected
            ? colors.limeSoft
            : colors.surface
          : selected
            ? colors.surface
            : hovered
              ? colors.tool
              : "transparent",
      })}
    >
      <AgentAvatar identity={control.identity} size={tab ? 34 : desktop ? 26 : 31} />
      {!compact && (
        <Text
          numberOfLines={1}
          style={{ flex: 1, fontSize: 14, color: colors.text, fontWeight: selected ? "600" : "500" }}
        >
          {control.identity.name}
        </Text>
      )}
      {!!count &&
        (compact ? (
          <View
            style={{
              position: "absolute",
              top: 3,
              right: 2,
              width: 9,
              height: 9,
              borderRadius: 8,
              backgroundColor: waiting ? colors.danger : colors.accent,
              borderWidth: 1,
              borderColor: colors.surface,
            }}
          />
        ) : (
          <Text
            style={{
              fontWeight: "600",
              fontSize: 12,
              paddingVertical: 2,
              paddingHorizontal: 7,
              borderRadius: 9,
              overflow: "hidden",
              backgroundColor: waiting ? colors.lime : colors.limeSoft,
              color: waiting ? colors.onLime : colors.accent,
            }}
          >
            {count}
          </Text>
        ))}
    </Pressable>
  );
  return tab ? (
    <View testID="nav-agent" style={{ width: tab, height: 48 }}>
      {button}
    </View>
  ) : (
    button
  );
}
export function quotaRows(quota?: AgentQuota) {
  const now = Date.now();
  if (!quota || quota.checkedAt < now - 15 * 60000) return [];
  return quota.windows
    .filter((w) => !w.resetsAt || w.resetsAt > now)
    .map((w) => {
      const title =
        w.minutes === 10080
          ? "Неделя"
          : w.minutes % 1440 === 0
            ? w.minutes / 1440 + " дн."
            : w.minutes % 60 === 0
              ? w.minutes / 60 + " ч"
              : w.minutes + " мин";
      const reset = w.resetsAt && new Date(w.resetsAt);
      const detail = reset
        ? (reset.toDateString() === new Date().toDateString()
            ? ""
            : reset.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) + " ") +
          reset.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
        : "";
      const left = Math.round(100 - w.used);
      return { title, detail, left };
    });
}
export function Quota({
  quota,
  colors: c,
  detail = false,
}: {
  quota?: AgentQuota;
  colors: AppColors;
  detail?: boolean;
}) {
  const items = quotaRows(quota);
  if (!items.length)
    return <Text style={{ fontSize: detail ? 14 : 12, color: c.muted }}>Нет данных о лимитах</Text>;
  return (
    <View style={{ gap: detail ? 9 : 5 }}>
      {items.map(({ title, left, detail: reset }, index) => (
        <View key={index} style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
          <Text
            numberOfLines={1}
            style={{ fontSize: detail ? 14 : 12, color: c.muted, width: detail ? 62 : 51 }}
          >
            {title}
          </Text>
          <View style={{ flex: 1, height: 4, overflow: "hidden", borderRadius: 4, backgroundColor: c.line }}>
            <View
              style={{
                height: 4,
                borderRadius: 4,
                width: `${left}%`,
                backgroundColor: left < 10 ? c.danger : c.accent,
              }}
            />
          </View>
          <Text
            style={{
              fontSize: detail ? 14 : 12,
              color: c.text,
              minWidth: 39,
              textAlign: "right",
              fontVariant: ["tabular-nums"],
            }}
          >
            {left}%
          </Text>
          {detail && !!reset && <Text style={{ fontSize: 12, color: c.muted }}>до {reset}</Text>}
        </View>
      ))}
    </View>
  );
}
export function LimitMeter({
  control,
  colors: c,
  compact,
}: {
  control: AgentControls;
  colors: AppColors;
  compact?: boolean;
}) {
  const { hovered, ...hover } = useHover();
  const current = control.subscription;
  if (!current) return null;
  const rows = quotaRows(current.quota);
  const label =
    current.name +
    " · Осталось " +
    (rows.map((w) => w.title + " · " + w.left + "%" + (w.detail ? " до " + w.detail : "")).join(", ") ||
      "данные пока недоступны");
  return (
    <Pressable
      {...hint(label)}
      {...hover}
      testID="agent-quota"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => control.show("connect")}
      style={({ pressed }) => ({
        paddingVertical: 9,
        paddingHorizontal: compact ? 0 : 9,
        borderRadius: 9,
        gap: 6,
        backgroundColor: pressed || hovered ? c.tool : "transparent",
      })}
    >
      {compact ? (
        <Text style={{ fontSize: 11, fontWeight: "600", color: c.muted, textAlign: "center" }}>
          {rows.length ? Math.min(...rows.map((w) => w.left)) + "%" : "—"}
        </Text>
      ) : (
        <>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Text numberOfLines={1} style={{ flex: 1, fontWeight: "500", fontSize: 13, color: c.text }}>
              {current.name}
            </Text>
            {!!rows.length && <Text style={{ color: c.muted, fontSize: 12 }}>Осталось</Text>}
          </View>
          <Quota quota={current.quota} colors={c} />
        </>
      )}
    </Pressable>
  );
}

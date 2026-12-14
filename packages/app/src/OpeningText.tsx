import type { JSONContent } from "@tiptap/core";
import { useState } from "react";
import { Platform, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { audioTime } from "./recording-types";
import { appColors } from "./theme";
import { Icon, webA11y } from "./Ui";

const face = Platform.OS === "web" ? { fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif' } : {};

// A spontaneous meeting starts with a single card, often with no text yet.
// Reserve the same space as editor.css. The recording bar stays live while
// WebKit starts, so this layer never duplicates its timer or controls.
function OpeningMeeting({ node, dark, width, live }: {
  node: JSONContent;
  dark: boolean;
  width: number;
  live: boolean;
}) {
  const colors = appColors(dark);
  const phone = width <= 600;
  const narrow = width <= 370;
  const titleSize = narrow ? 16 : width <= 450 ? 17 : 18;
  const title = String(node.attrs?.title ?? "Встреча").slice(0, 180);
  const started = Date.parse(node.attrs?.startedAt);
  const when = Number.isFinite(started)
    ? new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(started)
    : "";
  const first = node.content?.[0];
  const parts = first?.content?.slice(0, 12) ?? [];
  const plain = first?.type === "paragraph" && !first.attrs?.indent && parts.every((part) => part.type === "text");
  const empty = plain && !parts.length && node.content?.length === 1;
  const text = plain ? parts.map((part) => part.text).join("").slice(0, 500) : "";
  const padding = narrow ? 10 : phone ? 12 : 15;
  const glyph = narrow || (phone && live) ? 18 : 22;
  const gap = narrow && live ? 5 : phone ? 7 : 9;
  const saved = !!node.attrs?.audioId;
  const controls = width <= 450 || saved ? 44 : live ? 134 : 106;
  return (
    <View style={{ marginTop: 18, borderWidth: 1, borderRadius: 14, borderColor: colors.line, backgroundColor: colors.surface }}>
      <View style={{ paddingHorizontal: padding, paddingVertical: phone ? padding : 13 }}>
        <View style={{ minHeight: 44, gap: phone ? 1 : 2, justifyContent: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap, marginRight: controls + gap }}>
            <View style={{ width: glyph }}>
              <Icon name="calendar" size={narrow ? 18 : 22} color={colors.muted} />
            </View>
            <Text allowFontScaling={false} numberOfLines={3} style={{
              ...face, flex: 1, color: title ? colors.text : colors.muted, fontSize: titleSize, fontWeight: "600",
              letterSpacing: -0.25, lineHeight: titleSize * 1.35, paddingVertical: 2,
            }}>{title || "Название встречи"}</Text>
          </View>
          <Text allowFontScaling={false} numberOfLines={1} style={{
            ...face, marginLeft: glyph + gap, color: colors.muted, fontSize: phone ? 11 : 12, lineHeight: phone ? 16.5 : 18,
          }}>{when}</Text>
        </View>
      </View>
      {node.attrs?.status === "interrupted" && !live && (
        <Text allowFontScaling={false} style={{
          ...face, paddingHorizontal: padding, paddingBottom: phone ? 10 : 12, fontSize: 13, lineHeight: 19, color: colors.danger,
        }}>Запись прервана · сохранена доступная часть</Text>
      )}
      {saved && (
        <View style={{ height: 64, flexDirection: "row", alignItems: "center", gap: phone ? 9 : 12, paddingHorizontal: phone ? 12 : 16 }}>
          <View style={{ flex: 1, height: 4, marginLeft: 52, borderRadius: 2, backgroundColor: colors.line }} />
          <Text allowFontScaling={false} style={{ ...face, minWidth: 32, textAlign: "right", color: colors.muted, fontSize: phone ? 11 : 12 }}>
            {audioTime(Number(node.attrs?.durationMs) || 0)}
          </Text>
        </View>
      )}
      <View style={{ minHeight: 96, padding: phone ? 14 : 16, borderTopWidth: 1, borderTopColor: colors.line }}>
        <Text allowFontScaling={false} numberOfLines={5} style={{
          ...face, color: empty ? colors.muted : colors.text, fontSize: 17, lineHeight: 29,
        }}>{empty ? "Повестка, мысли и договорённости…" : text}</Text>
      </View>
    </View>
  );
}

// The host is transparent until WebKit paints. Draw the opening portion of the
// actual document behind it. The editor owns hit testing and accessibility
// throughout, even if its first ready event is delayed.
export function OpeningText({ content, dark, continuing, revealPath, recordingId }: {
  content: JSONContent;
  dark: boolean;
  continuing: boolean;
  revealPath?: readonly number[];
  recordingId?: string;
}) {
  const viewport = useWindowDimensions();
  const [width, setWidth] = useState(viewport.width);
  const phone = width <= 600;
  const color = appColors(dark).text;
  const blocks = content.content ?? [];
  // A filed message ends the note, usually followed by the editor's
  // empty paragraph. Keep that line under the real reveal without taking
  // focus, including when a link to this fragment is opened again.
  const tail = blocks.at(-1);
  const last = blocks.length - (tail?.type === "paragraph" && !tail.content?.length ? 2 : 1);
  const filed = revealPath?.length === 1 && revealPath[0] === last ? blocks[last] : undefined;
  const followEnd = continuing || (filed?.type === "paragraph" && !!filed.attrs?.captureId &&
    filed.content?.length === 1 && filed.content[0].type === "text");
  const lines = [];
  let remaining = 2000;
  // Match simple text in editor.css. Stop at a complex block so we never
  // substitute the next paragraph for a photo, task or meeting.
  for (let i = 0; i < Math.min(blocks.length, 32) && remaining; i++) {
    const index = followEnd ? blocks.length - i - 1 : i;
    const block = blocks[index];
    const title = index === 0 && block.type === "heading" && block.attrs?.level === 1;
    if ((!title && block.type !== "paragraph") || block.attrs?.indent) break;
    const value = block.content ?? [];
    if (value.length > 1 || (value.length && value[0].type !== "text")) break;
    const raw = value[0]?.text ?? "";
    const text = followEnd ? raw.slice(-remaining) : raw.slice(0, remaining);
    remaining -= text.length;
    lines.push(
      <Text
        key={index}
        allowFontScaling={false}
        style={[
          { color },
          face,
          title ? {
            fontWeight: "700",
            fontSize: phone ? 29 : 34, lineHeight: phone ? 36 : 43,
            letterSpacing: phone ? -0.8 : -1, marginBottom: phone ? 22 : 25,
          } : { fontSize: 17, lineHeight: 29, marginBottom: 9 },
        ]}
      >{text || " "}</Text>,
    );
  }
  const first = blocks[0];
  const meeting = !followEnd && !revealPath?.length && first?.type === "meeting" ? first : null;
  if (!meeting && remaining === 2000) return null;
  const tools = width >= 800 ? 74 : 64;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      {...webA11y({ hidden: true })}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      style={[StyleSheet.absoluteFillObject, {
        bottom: tools, overflow: "hidden", alignItems: "center",
        justifyContent: followEnd ? "flex-end" : "flex-start",
      }]}
    >
      <View
        testID="opening-text"
        style={{
          width: "100%", maxWidth: 820, paddingTop: phone ? 34 : width >= 800 ? 54 : 42,
          paddingLeft: phone || Platform.OS === "ios" ? 52 : 48, paddingRight: phone ? 20 : 34,
          paddingBottom: phone ? 56 : 120,
        }}
      >
        {meeting ? (
          <OpeningMeeting node={meeting} dark={dark} width={width} live={!!recordingId && recordingId === meeting.attrs?.id} />
        ) : followEnd ? lines.reverse() : lines}
      </View>
      {followEnd && <View style={{ flex: 1 }} />}
    </View>
  );
}

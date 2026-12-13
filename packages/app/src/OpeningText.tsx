import type { JSONContent } from "@tiptap/core";
import { useState } from "react";
import { Platform, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { appColors } from "./theme";
import { webA11y } from "./Ui";

// The host is transparent until WebKit paints. Draw the visible end of the
// actual document behind it. The editor owns hit testing and accessibility
// throughout, even if its first ready event is delayed.
export function OpeningText({ content, dark, continuing, revealPath }: {
  content: JSONContent;
  dark: boolean;
  continuing: boolean;
  revealPath?: readonly number[];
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
          Platform.OS === "web" && { fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif' },
          title ? {
            fontWeight: "700",
            fontSize: phone ? 29 : 34, lineHeight: phone ? 36 : 43,
            letterSpacing: phone ? -0.8 : -1, marginBottom: phone ? 22 : 25,
          } : { fontSize: 17, lineHeight: 29, marginBottom: 9 },
        ]}
      >{text || " "}</Text>,
    );
  }
  if (remaining === 2000) return null;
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
        {followEnd ? lines.reverse() : lines}
      </View>
      {followEnd && <View style={{ flex: 1 }} />}
    </View>
  );
}

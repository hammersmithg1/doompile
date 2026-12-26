import type { JSONContent } from "@tiptap/core";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Platform, StyleSheet, Text, View, useWindowDimensions, type TextStyle } from "react-native";
import { openingBlocks, opensAtEnd } from "./opening-content";
import { NaturalPhoto } from "./PhotoViews";
import { audioTime, type EditorMediaState } from "./recording-types";
import { appColors, type AppColors } from "./theme";
import { Icon, useDesktop, webA11y } from "./Ui";

const face = Platform.OS === "web" ? { fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif' } : {};

function dateLabel(value: string) {
  const started = Date.parse(value);
  return Number.isFinite(started)
    ? new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(started)
    : "";
}

function OpeningPlayer({ duration, phone, colors }: { duration: number; phone: boolean; colors: AppColors }) {
  return (
    <View style={{ height: 64, flexDirection: "row", alignItems: "center", gap: phone ? 9 : 12, paddingHorizontal: phone ? 12 : 16 }}>
      <View style={{ flex: 1, height: 4, marginLeft: 52, borderRadius: 2, backgroundColor: colors.line }} />
      <Text allowFontScaling={false} style={{ ...face, minWidth: 32, textAlign: "right", color: colors.muted, fontSize: phone ? 11 : 12 }}>
        {audioTime(duration)}
      </Text>
    </View>
  );
}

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
  const when = dateLabel(node.attrs?.startedAt);
  const first = node.content?.[0];
  const parts = first?.content?.slice(0, 12) ?? [];
  const plain = first?.type === "paragraph" && !first.attrs?.indent && parts.every((part) => part.type === "text");
  const empty = plain && !parts.length && node.content?.length === 1;
  const text = plain ? parts.map((part) => part.text?.slice(0, 500)).join("").slice(0, 500) : "";
  const padding = narrow ? 10 : phone ? 12 : 15;
  const glyph = narrow ? 18 : 22;
  const gap = phone ? 7 : 9;
  const saved = !!node.attrs?.audioId;
  return (
    <View style={{ borderWidth: 1, borderRadius: 14, borderColor: colors.line, backgroundColor: colors.surface }}>
      <View style={{ paddingHorizontal: padding, paddingVertical: phone ? padding : 13 }}>
        <View style={{ minHeight: 44, gap: phone ? 1 : 2, justifyContent: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap }}>
            <View style={{ width: glyph }}>
              <Icon name="calendar" size={glyph} color={colors.muted} />
            </View>
            <Text allowFontScaling={false} numberOfLines={3} style={{
              ...face, flex: 1, color: title ? colors.text : colors.muted, fontSize: titleSize, fontWeight: "600",
              letterSpacing: -0.25, lineHeight: titleSize * 1.35, paddingVertical: 2,
            }}>{title || "Название встречи"}</Text>
            {/* Match the editor grid. The global recording bar leaves the last
                column empty. Otherwise size the button to the current font. */}
            {live || saved || width <= 450 ? (
              <View style={{ width: live ? 0 : 44 }} />
            ) : (
              <Text allowFontScaling={false} numberOfLines={1} style={{
                ...face, opacity: 0, fontSize: phone ? 12 : 13, fontWeight: "600",
                paddingLeft: 18 + 6 + 2 * (phone ? 9 : 12),
              }}>Записать</Text>
            )}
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
      {saved && <OpeningPlayer duration={Number(node.attrs?.durationMs) || 0} phone={phone} colors={colors} />}
      <View style={{ minHeight: 96, padding: phone ? 14 : 16, borderTopWidth: 1, borderTopColor: colors.line }}>
        <Text allowFontScaling={false} numberOfLines={5} style={{
          ...face, color: empty ? colors.muted : colors.text, fontSize: 17, lineHeight: 29,
        }}>{empty ? "Повестка, мысли и договорённости…" : text}</Text>
      </View>
    </View>
  );
}

type OpeningProps = Pick<EditorMediaState, "photos" | "noteLinks"> & {
  content: JSONContent;
  dark: boolean;
  continuing: boolean;
  revealPath?: readonly number[];
  recordingId?: string;
  hasParent?: boolean;
};

function OpeningPhoto({ data, caption, colors, maxHeight }: {
  data?: string | null; caption: string; colors: AppColors; maxHeight: number;
}) {
  // PhotoEditor resolves the identifier in the active account's media store.
  return (
    <View>
      {data && /^data:image\/(png|jpeg);base64,/.test(data) ? (
        <NaturalPhoto data={data} colors={colors} maxHeight={maxHeight} />
      ) : (
        <Text allowFontScaling={false} style={{ ...face, color: colors.muted, fontSize: 14, lineHeight: 29 }}>
          {data === null ? "Фотография пока недоступна" : "Загружаем фото…"}
        </Text>
      )}
      <Text allowFontScaling={false} numberOfLines={10} style={{
        ...face, fontSize: 15, lineHeight: 21, paddingHorizontal: 3, paddingVertical: 9, color: caption ? colors.text : colors.muted,
      }}>{caption || "Добавить подпись"}</Text>
    </View>
  );
}

function OpeningCard({ node, colors, phone, linked }: {
  node: JSONContent; colors: AppColors; phone: boolean; linked?: { title: string; available: boolean };
}) {
  const voice = node.type === "audio";
  const note = node.type === "noteLink";
  const when = dateLabel(node.attrs?.startedAt);
  const duration = Number(node.attrs?.durationMs) || 0;
  const title = voice ? "Голосовое сообщение" : linked?.title || String(node.attrs?.title || (note ? "Заметка" : "Встреча")).slice(0, 180);
  const detail = linked?.available === false ? "Заметка недоступна" :
    [when, !voice && !note ? audioTime(duration) : ""].filter(Boolean).join(" · ");
  return (
    <View style={{ borderWidth: 1, borderRadius: 14, borderColor: colors.line, backgroundColor: colors.surface }}>
      <View style={{
        flexDirection: "row", alignItems: "center", gap: voice && phone ? 9 : 12,
        minHeight: voice ? undefined : 70, paddingHorizontal: phone && voice ? 14 : 16,
        paddingTop: !phone && voice ? 16 : 14, paddingBottom: voice ? 2 : 14,
      }}>
        <Icon name={voice ? "mic" : note ? "file" : "calendar"} size={22} color={colors.muted} />
        <View style={{ flexDirection: voice && !phone ? "row" : "column", flex: 1, gap: voice ? (phone ? 4 : 10) : 3 }}>
          <Text allowFontScaling={false} style={{
            ...face, flexGrow: 1, fontSize: voice ? 14 : 15, lineHeight: voice && phone ? 23 : 21, fontWeight: "600",
            color: linked?.available === false ? colors.muted : colors.text,
          }}>{title}</Text>
          <Text allowFontScaling={false} style={{ ...face, fontSize: phone && voice ? 11 : 12, lineHeight: 17, color: colors.muted }}>{detail}</Text>
        </View>
      </View>
      {voice && <OpeningPlayer duration={duration} phone={phone} colors={colors} />}
    </View>
  );
}

const mono = Platform.select({ web: "ui-monospace,Menlo,monospace", default: "Menlo" });

function renderInline(part: JSONContent, i: number, colors: AppColors) {
  if (part.type === "hardBreak") return "\n";
  if (!part.marks?.length) return part.text;
  const has = (type: string) => part.marks!.some((mark) => mark.type === type);
  const underline = has("underline") || has("link");
  const strike = has("strike");
  return (
    <Text key={i} style={{
      ...(has("bold") && { fontWeight: "700" }),
      ...(has("italic") && { fontStyle: "italic" }),
      ...(has("link") && { color: colors.link }),
      ...(has("code") && { fontFamily: mono, backgroundColor: colors.tool, fontSize: 15 }),
      textDecorationLine: underline && strike ? "underline line-through" : underline ? "underline" : strike ? "line-through" : undefined,
    }}>{part.text}</Text>
  );
}

// CSS collapses neighboring block margins. Yoga adds them. Keep the larger
// gap, including the space before the first list and after its last item.
function margins(block: JSONContent, first: boolean, phone: boolean, parent?: string) {
  switch (block.type) {
    case "heading":
      if (block.attrs?.level === 1) return first ? [0, phone ? 22 : 25] : [28, 14];
      return block.attrs?.level === 2 ? [24, 10] : [18, 8];
    case "paragraph": return [0, parent === "blockquote" ? 0 : parent ? 4 : phone ? 5 : 9];
    case "taskList": case "bulletList": case "orderedList": return parent === "listItem" ? [4, 8] : [8, 14];
    case "photo": return [14, 14];
    case "meeting": return [first && phone ? 0 : 18, 18];
    case "codeBlock": case "blockquote": return [16, 16];
    case "horizontalRule": return [26, 26];
    default: return [18, 18];
  }
}

function openingLines(props: OpeningProps, width: number, height: number, followEnd: boolean) {
  const { dark, photos, noteLinks, recordingId } = props;
  const { blocks, first, visible, photoId } = openingBlocks(props.content, followEnd);
  if (!visible) return null;
  const phone = width <= 600;
  const colors = appColors(dark);
  const rows = (items: JSONContent[], parent?: string, done = false, lastItem = false): ReactNode => {
    let previous = 0;
    return items.map((block, i) => {
      const start = !parent && first + i === 0;
      const [before, after] = margins(block, start, phone, parent);
      const space = {
        marginLeft: Math.min(6, Math.max(0, Number(block.attrs?.indent) || 0)) * (phone ? 18 : 28),
        marginTop: Math.max(0, before - previous),
        // A normal list's last paragraph collapses into the list margin.
        marginBottom: parent === "listItem" && lastItem && i === items.length - 1 ? 0 : after,
      };
      previous = after;
      const content = block.content ?? [];
      if (block.type === "paragraph" || block.type === "heading" || block.type === "codeBlock") {
        const level = block.type === "heading" && block.attrs?.level;
        const checked = done && block.type === "paragraph";
        const font: TextStyle = level === 1 ? {
          fontWeight: "700", fontSize: phone ? 29 : 34, lineHeight: phone ? 36 : 43, letterSpacing: phone ? -0.8 : -1,
        } : level === 2 ? {
          fontWeight: "600", fontSize: phone ? 24 : 25, lineHeight: phone ? 34 : 35, letterSpacing: -0.4,
        } : level === 3 ? { fontWeight: "700", fontSize: 20, lineHeight: 29 }
          : block.type === "codeBlock" ? {
            fontFamily: mono, fontSize: 14, lineHeight: 23, padding: 16,
            borderWidth: 1, borderColor: colors.line, backgroundColor: colors.tool, borderRadius: 8,
          } : { fontSize: 17, lineHeight: 28.9 };
        return (
          <Text key={i} allowFontScaling={false} style={[
            face, space, font, block.attrs?.captureId && block.type === "paragraph" && {
              paddingLeft: 9, borderLeftWidth: 2, borderLeftColor: colors.line,
            }, checked ? { color: colors.muted, textDecorationLine: "line-through" } : { color: colors.text },
          ]}>{content.length ? content.map((part, index) => renderInline(part, index, colors)) : " "}</Text>
        );
      }
      if (block.type === "taskList" || block.type === "bulletList" || block.type === "orderedList") {
        const task = block.type === "taskList";
        return (
          <View key={i} style={space}>
            {content.map((item, index) => {
              const checked = task && !!item.attrs?.checked;
              return (
                <View key={index} style={{ flexDirection: "row" }}>
                  {task ? (
                    <View style={{ width: 24, height: 29, marginRight: 10, alignItems: "center", justifyContent: "center" }}>
                      <View style={{
                        width: 17, height: 17, borderRadius: item.attrs?.checkOnly ? 4 : 9, alignItems: "center", justifyContent: "center",
                        borderWidth: 1, borderColor: checked ? colors.accent : colors.muted,
                        backgroundColor: checked ? colors.accent : "transparent",
                      }}>{checked && <Icon name="check" size={13} color={colors.background} />}</View>
                    </View>
                  ) : (
                    <Text allowFontScaling={false} style={{ ...face, textAlign: "right", width: 27, paddingRight: 6, color: colors.text, fontSize: 17, lineHeight: 29 }}>
                      {block.type === "orderedList" ? String((block.attrs?.start ?? 1) + index) + "." : "•"}
                    </Text>
                  )}
                  <View style={{ flex: 1 }}>{rows(item.content ?? [], item.type, checked, index === content.length - 1)}</View>
                </View>
              );
            })}
          </View>
        );
      }
      if (block.type === "blockquote")
        return <View key={i} style={[space, { borderLeftWidth: 3, borderLeftColor: colors.accent, paddingVertical: 1, paddingLeft: 18 }]}>{rows(content, block.type)}</View>;
      if (block.type === "horizontalRule")
        return <View key={i} style={[space, { height: 1, backgroundColor: colors.line }]} />;
      if (!["meeting", "photo", "noteLink", "meetingLink", "audio"].includes(block.type ?? "")) return null;
      return (
        <View key={i} style={[space, phone && !parent && block.type === "meeting" && { marginLeft: space.marginLeft - 12, marginRight: 12 }]}>
          {block.type === "meeting" ? (
            <OpeningMeeting node={block} dark={dark} width={width} live={!!recordingId && recordingId === block.attrs?.id} />
          ) : block.type === "photo" ? (
            <OpeningPhoto
              maxHeight={height * 0.7}
              data={photoId && photoId === block.attrs?.photoId ? photos?.[photoId] : undefined}
              caption={String(block.attrs?.caption ?? "").slice(0, 500)}
              colors={colors}
            />
          ) : (
            <OpeningCard node={block} colors={colors} phone={phone} linked={noteLinks?.[block.attrs?.noteId]} />
          )}
        </View>
      );
    });
  };
  return rows(blocks);
}

// The Mac window includes chrome and a variable sidebar. Use the actual pane
// for the first frame and keep measuring this editor as its bounds change.
export const DocumentPaneSize = createContext<{ width: number; height: number } | undefined>(undefined);

// On a date switch the opaque WebKit document covers this first line when
// it paints. The backdrop never owns a tap, selection or accessibility focus.
export function OpeningDailyLine({ content, dark, placeholder }: {
  content: JSONContent;
  dark: boolean;
  placeholder?: string;
}) {
  const first = content.content?.[0];
  if (first?.type !== "paragraph" || first.attrs?.indent) return null;
  const parts = first.content?.slice(0, 16) ?? [];
  if (parts.some(part => part.type !== "text" && part.type !== "hardBreak")) return null;
  if (!parts.length && (content.content?.length !== 1 || !placeholder)) return null;
  const colors = appColors(dark);
  const mac = Platform.OS === "macos";
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ position: "absolute", left: 28, right: 4, top: mac ? 10 : 8 }}>
      <Text allowFontScaling={false} numberOfLines={1} style={{
        color: parts.length ? colors.text : colors.muted, fontSize: mac ? 15 : 17, lineHeight: mac ? 23 : 27,
      }}>
        {parts.length ? parts.map((part, i) => renderInline({ ...part, text: part.text?.slice(0, 180) }, i, colors)) : placeholder}
      </Text>
    </View>
  );
}

// The host is transparent until WebKit paints. Draw the opening portion of the
// actual document behind it. The editor owns hit testing and accessibility
// throughout, even if its first ready event is delayed.
export function OpeningText(props: OpeningProps) {
  const { content, continuing, revealPath, dark, recordingId, photos, noteLinks } = props;
  const viewport = useWindowDimensions();
  const desktop = useDesktop();
  const pane = useContext(DocumentPaneSize);
  const [{ width, height }, setArea] = useState(pane ?? { width: viewport.width, height: viewport.height });
  const phone = width <= 600;
  const touch = Platform.OS === "ios" ||
    (Platform.OS === "web" && typeof matchMedia === "function" && matchMedia("(pointer:coarse)").matches);
  const followEnd = opensAtEnd(content, continuing, revealPath);
  const lines = useMemo(
    () => openingLines({ content, continuing, dark, recordingId, photos, noteLinks }, width, height, followEnd),
    [content, continuing, dark, recordingId, photos, noteLinks, width, height, followEnd],
  );
  if (!lines) return null;
  // Match the live editor's stage exactly, including the space for a parent
  // link. Only a touch editor reserves a toolbar below the document.
  const tools = desktop ? 0 : width >= 800 ? 74 : 64;
  const paddingTop = props.hasParent ? desktop ? 52 : 56 : desktop || phone ? 34 : width >= 800 ? 54 : 42;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      {...webA11y({ hidden: true })}
      onLayout={(e) => {
        const area = e.nativeEvent.layout;
        const height = area.height + tools;
        setArea((prev) => prev.width === area.width && prev.height === height ? prev : { width: area.width, height });
      }}
      style={[StyleSheet.absoluteFillObject, {
        bottom: tools, overflow: "hidden", alignItems: "center",
        justifyContent: followEnd ? "flex-end" : "flex-start",
      }]}
    >
      <View
        testID="opening-text"
        style={{
          width: "100%", maxWidth: 820, paddingTop,
          paddingLeft: desktop ? 64 : phone || touch ? 44 : 48, paddingRight: phone ? 20 : 34,
          paddingBottom: phone ? 56 : 120,
        }}
      >
        {lines}
      </View>
      {followEnd && <View style={{ flex: 1 }} />}
    </View>
  );
}

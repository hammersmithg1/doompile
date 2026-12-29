import { memo, useMemo, type ReactNode } from "react";
import { Linking, Platform, ScrollView, Text, View } from "react-native";
import { webLink } from "../../editor/src/external-links";
import { uuidPattern } from "./daily";
import { useDesktop } from "./Ui";
import { usePalette } from "./AgentUI";

type Block =
  | { kind: "text" | "bullet" | "title" | "code" | "quote"; text: string; prefix?: string }
  | { kind: "table"; rows: string[][] };
function blocks(text: string) {
  const lines = text.replace(/\r/g, "").split("\n"),
    parts: Block[] = [];
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((c) => c.trim());
  let i = 0;
  while (i < lines.length) {
    const row = lines[i++],
      line = row.trim();
    if (!line) continue;
    if (parts.length >= 120) {
      parts.push({ kind: "text", text: lines.slice(i - 1).join("\n") });
      break;
    }
    if (line.startsWith("```")) {
      const content = [];
      while (i < lines.length && !lines[i].trim().startsWith("```")) content.push(lines[i++]);
      i++;
      parts.push({ kind: "code", text: content.join("\n") });
    } else if (
      line.includes("|") &&
      lines[i]?.includes("|") &&
      cells(lines[i]).every((c) => /^:?-{2,}:?$/.test(c)) &&
      cells(line).length <= 12
    ) {
      const rows = [cells(line)];
      i++;
      while (i < lines.length && lines[i].includes("|") && rows.length < 32) {
        const next = cells(lines[i]);
        if (next.length !== rows[0].length) break;
        rows.push(next);
        i++;
      }
      parts.push({ kind: "table", rows });
    } else {
      const bullet = line.match(/^([-+*]|\d{1,4}[.)])\s+(?:\[([ xX])\]\s+)?(.+)$/);
      if (/^#{1,6}\s/.test(line)) parts.push({ kind: "title", text: line.replace(/^#{1,6}\s+/, "") });
      else if (bullet)
        parts.push({
          kind: "bullet",
          prefix: bullet[2] ? (bullet[2] === " " ? "□" : "✓") : bullet[1].length > 1 ? bullet[1] : "•",
          text: bullet[3],
        });
      else if (/^> /.test(line)) parts.push({ kind: "quote", text: line.slice(2) });
      else parts.push({ kind: "text", text: row });
    }
  }
  return parts;
}
const font = Platform.OS === "web" ? "monospace" : "Menlo";
type Props = { text: string; open: (id: string) => void; origin: string; small?: boolean };
// Plain native text only. Never load arbitrary markup, remote images or a
// provider-supplied deep link. External destinations always show their host.
export const Reply = memo(function Reply({ text, open, origin, small }: Props) {
  const c = usePalette(),
    desktop = useDesktop();
  const parts = useMemo(() => blocks(text), [text]);
  const size = small ? (desktop ? 13 : 14) : desktop ? 15 : 16;
  const inline = (value: string) => {
    const children: ReactNode[] = [];
    const pattern =
      /\*\*([^*\n]{1,600})\*\*|`([^`\n]{1,700})`|\[([^\]\n]{1,256})\]\(([^)\s]{1,2048})\)|(https?:\/\/[^\s<>]{1,2048})/gi;
    let pos = 0,
      match;
    while ((match = pattern.exec(value)) && children.length < 120) {
      const [raw, bold, code, label, link, literal] = match;
      const k = match.index;
      if (k > pos) children.push(value.slice(pos, k));
      if (bold)
        children.push(
          <Text key={k} style={{ fontWeight: "600", color: c.text }}>
            {bold}
          </Text>,
        );
      else if (code)
        children.push(
          <Text key={k} style={{ fontFamily: font, fontSize: size - 1, backgroundColor: c.tool }}>
            {code}
          </Text>,
        );
      else {
        const href = (link || literal).replace(/[.,;!]+$/, "");
        const id = href.startsWith(origin + "/notes/") ? href.slice(origin.length + 7).split(/[?#]/)[0] : "";
        const local = uuidPattern.test(id);
        const remote = webLink(href);
        if (local || remote)
          children.push(
            <Text
              key={k}
              accessibilityRole="link"
              style={{ color: c.link, fontWeight: "500" }}
              onPress={() => (local ? open(id) : void Linking.openURL(href).catch(() => {}))}
            >
              {local ? label || "К заметке" : label ? label + " ↗ " + remote?.hostname : href}
            </Text>,
          );
        else children.push(raw);
      }
      pos = k + raw.length;
    }
    if (pos < value.length) children.push(value.slice(pos));
    return children;
  };
  return (
    <View style={{ gap: small ? 5 : 7 }}>
      {parts.map((part, i) => {
        if (part.kind === "code")
          return (
            <View key={i} style={{ backgroundColor: c.tool, padding: 12, borderRadius: 10 }}>
              <Text
                selectable
                style={{ fontSize: size - 2, lineHeight: size + 4, fontFamily: font, color: c.text }}
              >
                {part.text}
              </Text>
            </View>
          );
        if (part.kind === "table")
          return (
            <ScrollView key={i} horizontal style={{ flexGrow: 0 }}>
              <View style={{ borderRadius: 9, borderColor: c.line, borderWidth: 1, overflow: "hidden" }}>
                {part.rows.map((row, j) => (
                  <View
                    key={j}
                    style={{
                      flexDirection: "row",
                      backgroundColor: j ? c.surface : c.tool,
                      borderTopWidth: j ? 1 : 0,
                      borderColor: c.line,
                    }}
                  >
                    {row.map((cell, k) => (
                      <View
                        key={k}
                        style={{ width: 136, padding: 9, borderLeftWidth: k ? 1 : 0, borderColor: c.line }}
                      >
                        <Text
                          selectable
                          style={{
                            color: c.text,
                            fontSize: size - 1,
                            fontWeight: j ? "400" : "600",
                            lineHeight: size + 5,
                          }}
                        >
                          {inline(cell)}
                        </Text>
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          );
        const title = part.kind === "title",
          quote = part.kind === "quote";
        return (
          <View
            key={i}
            style={{
              flexDirection: "row",
              gap: 6,
              marginTop: title && i ? 7 : 0,
              ...(quote && { paddingLeft: 10, borderLeftWidth: 2, borderColor: c.accent }),
            }}
          >
            {!!part.prefix && (
              <Text style={{ color: c.muted, fontSize: size, lineHeight: size + 7, minWidth: 14 }}>
                {part.prefix}
              </Text>
            )}
            <Text
              selectable
              style={{
                minWidth: 0,
                flexShrink: 1,
                fontSize: title ? size + 1 : size,
                lineHeight: size + (small ? 6 : 7),
                fontWeight: title ? "600" : "400",
                color: small || quote ? c.muted : c.text,
              }}
            >
              {inline(part.text)}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

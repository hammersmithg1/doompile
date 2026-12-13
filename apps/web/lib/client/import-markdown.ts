import type { JSONContent } from "@tiptap/core";
import { marked, type Token, type Tokens } from "marked";
import { heading, paragraph } from "../../../../packages/app/src/agenda";

type Attributes = NonNullable<JSONContent["marks"]>;
type Options = {
  title: string;
  image: (path: string, caption: string) => JSONContent | null;
  page: (path: string, title: string) => JSONContent | null;
  warn: (reason: string) => void;
};

const safeHref = (href: string) => /^(?:https?:\/\/|mailto:)/i.test(href) && href.length <= 2048;
function words(text: string, marks: Attributes = []): JSONContent[] {
  return text
    .replace(/\r/g, "")
    .split("\n")
    .flatMap((line, i) => [
      ...(i ? [{ type: "hardBreak" }] : []),
      ...(line ? [{ type: "text", text: line, ...(marks.length ? { marks } : {}) }] : []),
    ]);
}
function textOnly(html: string) {
  return html
    .replace(/<\/?(?:br|p|div|aside|li)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** Decode the export as data. No HTML is mounted, and no external media are fetched. */
export function markdownBlocks(source: string, options: Options): JSONContent[] {
  const tokens = marked.lexer(source, { gfm: true });
  let count = 0;
  function check(depth: number) {
    if (++count > 16000 || depth > 25) throw new Error("Слишком много вложенных блоков");
  }
  function rich(tokens: Token[], depth: number, marks: Attributes = []): JSONContent[] {
    const out: JSONContent[] = [];
    for (const token of tokens) {
      check(depth);
      const mark =
        token.type === "strong"
          ? "bold"
          : token.type === "em"
            ? "italic"
            : token.type === "del"
              ? "strike"
              : null;
      if (mark && "tokens" in token && token.tokens)
        out.push(...rich(token.tokens ?? [], depth + 1, [...marks, { type: mark }]));
      else if (token.type === "br") out.push({ type: "hardBreak" });
      else if (token.type === "codespan") out.push(...words(token.text, [{ type: "code" }]));
      else if (token.type === "link") {
        if (safeHref(token.href))
          out.push(
            ...rich(token.tokens ?? [], depth + 1, [...marks, { type: "link", attrs: { href: token.href } }]),
          );
        else out.push(...rich(token.tokens ?? [], depth + 1, marks));
      } else if (token.type === "html") out.push(...words(textOnly(token.raw), marks));
      else if (token.type === "image") out.push(...words(token.text || token.href, marks));
      else if (token.type === "text" && token.tokens) out.push(...rich(token.tokens ?? [], depth + 1, marks));
      else if (token.type !== "space" && token.type !== "def")
        out.push(...words("text" in token ? token.text : token.raw, marks));
    }
    return out;
  }

  function blocks(tokens: Token[], depth = 0): JSONContent[] {
    const result: JSONContent[] = [];
    for (const token of tokens) {
      check(depth);
      if (token.type === "space" || token.type === "def") continue;
      if (token.type === "heading") {
        result.push({
          type: "heading",
          attrs: { level: Math.min(3, token.depth) },
          content: rich(token.tokens ?? [], depth + 1),
        });
      } else if (token.type === "hr") result.push({ type: "horizontalRule" });
      else if (token.type === "code")
        result.push({
          type: "codeBlock",
          ...(token.text ? { content: [{ type: "text", text: token.text }] } : {}),
        });
      else if (token.type === "blockquote") {
        const content = blocks(token.tokens ?? [], depth + 1);
        result.push({ type: "blockquote", content: content.length ? content : [paragraph()] });
      } else if (token.type === "list") {
        const list = token as Tokens.List;
        let group: JSONContent | undefined;
        for (const item of list.items) {
          const type = item.task ? "taskList" : list.ordered ? "orderedList" : "bulletList";
          if (!group || group.type !== type) {
            group = {
              type,
              content: [],
              ...(list.ordered && !item.task ? { attrs: { start: list.start || 1 } } : {}),
            };
            result.push(group);
          }
          const content = blocks(item.tokens, depth + 1);
          if (content[0]?.type !== "paragraph") content.unshift(paragraph());
          group.content!.push({
            type: item.task ? "taskItem" : "listItem",
            ...(item.task ? { attrs: { checked: Boolean(item.checked) } } : {}),
            content,
          });
        }
      } else if (token.type === "table") {
        const table = token as Tokens.Table;
        for (const row of [table.header, ...table.rows])
          result.push(paragraph(row.map((c) => c.text).join("  ·  ")));
        options.warn("Таблица станет текстом");
      } else if (token.type === "html") {
        const text = textOnly(token.raw).trim();
        if (text) result.push({ type: "paragraph", content: words(text) });
        options.warn("HTML сохранится как текст");
      } else if (token.type === "paragraph" || token.type === "text") {
        const inline = token.tokens || [token];
        let pending: Token[] = [];
        const flush = () => {
          if (!pending.length) return;
          const content = rich(pending, depth + 1);
          if (content.length) result.push({ type: "paragraph", content });
          pending = [];
        };
        for (const part of inline) {
          if (part.type === "image") {
            flush();
            const photo = options.image(part.href, part.text);
            if (photo) result.push(photo);
            else {
              options.warn("Изображение без локального файла");
              result.push({
                type: "paragraph",
                content: words(
                  part.text || part.href || "Изображение",
                  safeHref(part.href) ? [{ type: "link", attrs: { href: part.href } }] : [],
                ),
              });
            }
          } else if (part.type === "link" && !safeHref(part.href)) {
            const target = options.page(part.href, part.text);
            if (target) {
              flush();
              result.push(target);
            } else {
              options.warn("Локальная ссылка без страницы");
              pending.push(part);
            }
          } else pending.push(part);
        }
        flush();
      } else if (token.raw.trim()) result.push(paragraph(token.raw.trim()));
    }
    return result;
  }
  const doc = blocks(tokens);
  if (doc[0]?.type !== "heading" || doc[0].attrs?.level !== 1) doc.unshift(heading(options.title, 1));
  if (doc.length === 1) doc.push(paragraph());
  return doc;
}

export function csvBlocks(raw: string, title: string) {
  const rows: string[][] = [];
  let row: string[] = [],
    value = "",
    quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"' && quoted && raw[i + 1] === '"') {
      value += '"';
      i++;
    } else if (c === '"' && (quoted || value === "")) quoted = !quoted;
    else if (!quoted && (c === "," || c === "\n" || c === "\r")) {
      row.push(value);
      value = "";
      if (c !== ",") {
        if (row.some(Boolean)) rows.push(row);
        row = [];
        if (c === "\r" && raw[i + 1] === "\n") i++;
      }
    } else value += c;
    if (rows.length > 5000 || row.length > 500) throw new Error("Таблица слишком велика");
  }
  if (quoted) throw new Error("Повреждён CSV");
  row.push(value);
  if (row.some(Boolean)) rows.push(row);
  return [
    heading(title, 1),
    ...rows.map((values) => ({ type: "paragraph", content: words(values.join("  ·  ")) })),
  ];
}

import { randomUUID } from "node:crypto";
import type { JSONContent } from "@tiptap/core";
import { documentText, documentTitle, noteDocument } from "../../../../packages/editor/src/content";
import { webLink } from "../../../../packages/editor/src/external-links";
import type { Note } from "./notes";
import { RequestError } from "./http";
import { equal } from "../../../../packages/app/src/merge";
import { inlineStatus } from "../../../../packages/app/src/task-pages";
import { noteProperties } from "../../../../packages/app/src/properties";
import { noteParentId } from "../../../../packages/app/src/daily";
import { activity } from "../../../../packages/app/src/activity";
import type { Mode } from "../../../../packages/app/src/agents";

const internalId = /(?:doompile:\/\/notes?\/|\/notes\/)([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})/i;
const hidden = "‹закрытая ссылка›";
const sanitize = (visible: (id: string) => boolean) => (value: string) =>
  value.replace(
    /(?:https?:\/\/[^\s/]+\/notes\/|doompile:\/\/notes?\/)([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})[^\s]*/gi,
    (url, id) => (visible(id.toLowerCase()) ? url : hidden),
  );
export function projectActivity(note: Note, visible: (id: string) => boolean, media: Mode, offset: number) {
  const safe = sanitize(visible);
  const all = activity(note.content);
  const end = Math.max(0, all.length - offset);
  const entries = all
    .slice(Math.max(0, end - 5), end)
    .reverse()
    .map((entry) => {
      const author = {
        at: entry.at,
        author: entry.author,
        name: entry.name && safe(entry.name),
        kind: entry.kind,
      };
      if (entry.kind === "status") return { ...author, from: entry.from, to: entry.to };
      return {
        ...author,
        text: safe(entry.text),
        attachments:
          media === "deny"
            ? []
            : (entry.files?.map((file) => ({
                id: file.fileId,
                kind: file.photo ? "image" : "file",
                ...(media === "allow" && { name: safe(file.name), size: file.size }),
              })) ?? []),
      };
    });
  return { id: note.id, revision: note.revision, entries, next: end > 5 ? offset + 5 : null };
}
export function projectNote(note: Note, visible: (id: string) => boolean, media: Mode) {
  const safe = sanitize(visible);
  const links = new Set<string>();
  const files: { id: string; kind: string; name?: string; size?: number }[] = [];
  const tasks: { item: string; text: string; status: string; deadline?: string; pageId?: string }[] = [];
  function visit(node: JSONContent, path: number[]): JSONContent {
    const attrs = node.attrs ?? {};
    if (node.type === "noteLink" || node.type === "meetingLink") {
      if (!visible(attrs.noteId)) return { type: "text", text: hidden };
      links.add(attrs.noteId);
    }
    if (node.type === "text") {
      for (const mark of node.marks ?? [])
        if (mark.type === "link") {
          const url = String(mark.attrs?.href ?? "");
          const target = url.match(internalId)?.[1]?.toLowerCase();
          if (target && !visible(target)) return { type: "text", text: hidden };
          if (target || webLink(url)) links.add(target ?? url);
        }
      return { type: "text", text: safe(node.text ?? "") };
    }
    if (node.type === "attachment") {
      if (media !== "deny")
        files.push({
          id: attrs.fileId,
          kind: "file",
          ...(media === "allow" && { name: safe(attrs.name), size: attrs.size }),
        });
      if (media !== "allow") return { type: "text", text: "‹вложение›" };
    }
    if (node.type === "photo" || node.type === "audio" || node.type === "meeting") {
      const file = attrs.photoId ?? attrs.audioId;
      if (media !== "deny" && file) files.push({ id: file, kind: node.type === "photo" ? "image" : "audio" });
      if (media !== "allow" && node.type === "photo") return { type: "text", text: "‹фото›" };
    }
    const result = { ...node, content: node.content?.map((child, i) => visit(child, [...path, i])) };
    if (node.type === "taskItem" && tasks.length < 200)
      tasks.push({
        item: path.join("."),
        text: safe(documentText(result)).slice(0, 500),
        ...(attrs.checkOnly
          ? { checklist: true }
          : attrs.taskId && visible(attrs.taskId)
            ? { pageId: attrs.taskId }
            : {}),
        status: inlineStatus(node),
        deadline: attrs.dueDate,
      });
    return result;
  }
  const doc = visit(noteDocument(note), []);
  const attrs = note.content.attrs ?? {};
  const parent = noteParentId(note) ?? attrs.taskSourceId;
  return {
    id: note.id,
    title: safe(documentTitle(doc)) || "Без названия",
    revision: note.revision,
    updatedAt: note.updatedAt,
    parentId: parent && visible(parent) ? parent : null,
    text: safe(documentText(doc)),
    tasks,
    status: attrs.taskStatus,
    activityCount: attrs.taskStatus ? activity(note.content).length : undefined,
    deadline: attrs.taskDeadline,
    day: attrs.dailyDate,
    meeting: attrs.eventDate
      ? { date: attrs.eventDate, time: attrs.eventTime, minutes: attrs.eventMinutes, repeat: attrs.repeat }
      : undefined,
    properties: noteProperties(note).flatMap((field) =>
      field.kind === "note" && field.value && !visible(field.value)
        ? []
        : [
            {
              name: safe(field.name),
              kind: field.kind,
              value: typeof field.value === "string" ? safe(field.value) : field.value,
            },
          ],
    ),
    links: [...links].slice(0, 100),
    attachments: files.slice(0, 100),
  };
}
export function bodyBlocks(body: string, visible: (id: string) => boolean): JSONContent[] {
  const blocks: JSONContent[] = [];
  const inline = (value: string) => {
    const nodes: JSONContent[] = [];
    let at = 0;
    for (const m of value.matchAll(/\[([^\]\n]{1,500})\]\((https?:\/\/[^\s)]+)\)/g)) {
      if (!webLink(m[2])) continue;
      const linkId = m[2].match(internalId)?.[1]?.toLowerCase();
      if (linkId && !visible(linkId)) throw new RequestError("Цель ссылки недоступна.", 403);
      if (m.index > at) nodes.push({ type: "text", text: value.slice(at, m.index) });
      nodes.push({ type: "text", text: m[1], marks: [{ type: "link", attrs: { href: m[2] } }] });
      at = m.index + m[0].length;
    }
    if (at < value.length) nodes.push({ type: "text", text: value.slice(at) });
    return nodes;
  };
  for (const line of body.split(/\r?\n/)) {
    const check = /^[-*] \[([ xX])\] (.+)$/.exec(line);
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (check) {
      if (blocks.at(-1)?.type !== "taskList") blocks.push({ type: "taskList", content: [] });
      blocks.at(-1)!.content!.push({
        type: "taskItem",
        attrs: { checked: check[1] !== " ", taskId: randomUUID() },
        content: [{ type: "paragraph", content: inline(check[2]) }],
      });
    } else
      blocks.push(
        heading
          ? { type: "heading", attrs: { level: heading[1].length }, content: inline(heading[2]) }
          : { type: "paragraph", content: inline(line) },
      );
  }
  return blocks;
}

export const stale = () => new RequestError("Текст изменился. Сравни варианты или выбери фрагмент заново.", 409);
const lines = (text: string, marks?: JSONContent["marks"]) =>
  text
    .split(/\r?\n/)
    .flatMap((t, i) => [
      ...(i ? [{ type: "hardBreak" }] : []),
      ...(t ? [{ type: "text", text: t, ...(marks?.length ? { marks } : {}) }] : []),
    ]);
function spliceBlock(block: JSONContent, start: number, end: number, value: string) {
  const nodes: JSONContent[] = [];
  let at = 0,
    inserted = false;
  for (const node of block.content ?? []) {
    const size = node.type === "hardBreak" ? 1 : (node.text ?? "").length;
    if (at + size <= start || at >= end) nodes.push(node);
    else {
      if (at < start && node.text) nodes.push({ ...node, text: node.text.slice(0, start - at) });
      if (!inserted) {
        const marks = node.marks?.filter((m) => m.type !== "link" || (start >= at && end <= at + size));
        nodes.push(...lines(value, marks));
        inserted = true;
      }
      if (at + size > end && node.text) nodes.push({ ...node, text: node.text.slice(end - at) });
    }
    at += size;
  }
  if (!inserted) throw stale();
  const compact: JSONContent[] = [];
  for (const node of nodes) {
    const prev = compact.at(-1);
    if (
      node.type === "text" &&
      prev?.type === "text" &&
      JSON.stringify(prev.marks) === JSON.stringify(node.marks)
    ) {
      prev.text = String(prev.text ?? "") + node.text;
    } else compact.push(node);
  }
  block.content = compact;
}

/** Replace an exact contiguous selection in text blocks. Keep everything
 * outside it, including list identities, media, links and subsequent input. */
export function replaceQuote(note: Note, quote: string, replacement: string, occurrence?: number, from?: number) {
  if (!quote || quote === replacement) throw new RequestError("Нужен изменённый текст.");
  const content = structuredClone(noteDocument(note));
  const blocks: { block: JSONContent; start: number; end: number; pos: number; group: number }[] = [];
  let value = "",
    group = 0;
  function walk(node: JSONContent, pos: number): number {
    if (["heading", "paragraph", "codeBlock"].includes(node.type ?? "")) {
      const text = documentText(node);
      if (blocks.length) value += "\n";
      const start = value.length;
      value += text;
      blocks.push({ block: node, start, end: value.length, pos: pos + 1, group });
      return pos + 2 + text.length;
    }
    if (!node.content) {
      group++;
      return pos + 1;
    }
    let at = node.type === "doc" ? pos : pos + 1;
    for (const child of node.content) at = walk(child, at);
    return at + 1;
  }
  walk(content, 0);
  let index = value.indexOf(quote);
  if (occurrence !== undefined) {
    for (let i = 0; i < occurrence && index >= 0; i++) index = value.indexOf(quote, index + quote.length);
  } else if (index >= 0 && value.indexOf(quote, index + 1) >= 0) {
    const b = blocks.find((b) => from !== undefined && from >= b.pos && from < b.pos + b.end - b.start);
    if (!b || from === undefined) throw stale();
    index = b.start + from - b.pos;
    if (!value.startsWith(quote, index)) throw stale();
  }
  if (index < 0) throw stale();
  const end = index + quote.length;
  const affected = blocks.filter((b) => b.end > index && b.start < end);
  if (!affected.length || affected.some((b) => b.group !== affected[0].group)) throw stale();
  const parts = affected.length === 1 ? [replacement] : replacement.split("\n");
  if (parts.length !== affected.length)
    throw new RequestError("Для разных блоков сохрани число строк или предложи правки по одной.", 409);
  affected.forEach(({ block, start, end: limit }, i) => {
    const a = Math.max(start, index) - start,
      b = Math.min(end, limit) - start;
    if (a === b && !parts[i]) return;
    if (block.type === "codeBlock") {
      const text = documentText(block);
      const next = text.slice(0, a) + parts[i] + text.slice(b);
      block.content = next ? [{ type: "text", text: next }] : [];
    } else spliceBlock(block, a, b, parts[i]);
  });
  return { ...note, content };
}

/** In a newer revision restore only text blocks which still match the
 * agent's exact output, including marks. Never search the whole note for a
 * matching phrase: it could now belong to another paragraph or list. */
export function undoText(current: Note, before: Note, written: Note) {
  function restore(live: JSONContent | undefined, old: JSONContent, saved: JSONContent): JSONContent {
    if (!live || old.type !== saved.type || live.type !== saved.type) throw stale();
    if (["heading", "paragraph", "codeBlock"].includes(saved.type ?? "")) {
      if (!equal(live, saved)) throw stale();
      return old;
    }
    const items = [...(live.content ?? [])];
    if (
      old.content?.length !== saved.content?.length ||
      !equal(live.attrs?.taskId, saved.attrs?.taskId) ||
      !equal(live.attrs?.id, saved.attrs?.id)
    )
      throw stale();
    saved.content?.forEach((item, i) => {
      const previous = old.content![i];
      if (!equal(item, previous)) {
        if (items.some((other, j) => i !== j && equal(other, item))) throw stale();
        items[i] = restore(items[i], previous, item);
      }
    });
    return { ...live, content: items };
  }
  return { ...current, content: restore(noteDocument(current), noteDocument(before), noteDocument(written)) };
}

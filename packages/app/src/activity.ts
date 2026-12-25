import type { JSONContent } from "@tiptap/core";
import { maxBatch, validAttachment, type Attachment } from "../../editor/src/attachments";
import { uuidPattern } from "./daily";
import { taskStatus, type TaskStatus } from "./task-pages";
import { uuid } from "./model";

export type ActivityEntry = {
  id: string;
  at: string;
  author: "me" | "agent";
  name?: string;
} & (
  | { kind: "comment" | "result"; text: string; files?: Attachment[] }
  | { kind: "status"; from: TaskStatus; to: TaskStatus }
);
export const activityTextLimit = 8000;
// Leave space in a sync request for the document and its base revision.
export const activityLimit = 2000;
export function activity(doc: JSONContent): ActivityEntry[] {
  return Array.isArray(doc.attrs?.activity) ? doc.attrs.activity : [];
}
export function validActivity(value: unknown): value is ActivityEntry[] {
  if (!Array.isArray(value) || value.length > activityLimit) return false;
  const ids = new Set<string>();
  const common = ["id", "at", "author", "name", "kind"];
  const valid = value.every(entry => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const { id, at, author, name, kind, from, to, text, files } = entry;
    if (typeof id !== "string" || !uuidPattern.test(id) || ids.has(id) ||
        typeof at !== "string" || !Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at ||
        (author !== "me" && author !== "agent") ||
        (name !== undefined && (typeof name !== "string" || !name.trim() || name.length > 80))) return false;
    ids.add(id);
    if (kind === "status") return taskStatus(from) && taskStatus(to) && from !== to &&
      Object.keys(entry).every(key => common.includes(key) || key === "from" || key === "to");
    if (kind !== "result" && kind !== "comment" || typeof text !== "string" || text.length > activityTextLimit ||
        !Object.keys(entry).every(key => common.includes(key) || key === "text" || key === "files")) return false;
    return (files === undefined || Array.isArray(files) && files.length <= maxBatch &&
      files.every(file => validAttachment(file) && Object.keys(file).every(k => ["fileId", "name", "size", "photo"].includes(k)))) &&
      !!(text.trim() || files?.length);
  });
  if (!valid) return false;
  let bytes = 0;
  for (const char of JSON.stringify(value)) {
    const n = char.codePointAt(0)!;
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    if (bytes > 512 * 1024) return false;
  }
  return true;
}

export function withActivity(doc: JSONContent, entry: ActivityEntry): JSONContent | undefined {
  const entries = [...activity(doc), entry];
  if (!validActivity(entries)) return;
  return { ...doc, attrs: { ...doc.attrs, activity: entries } };
}

// Status changes belong to the same mutation as the page. A sync retry,
// opening a source or a title edit must never produce a second event.
export function logStatus(previous: JSONContent, next: JSONContent) {
  const from = previous.attrs?.taskStatus;
  const to = next.attrs?.taskStatus;
  if (!taskStatus(from) || !taskStatus(to) || from === to) return next;
  return withActivity(next, { id: uuid(), at: new Date().toISOString(), kind: "status", author: "me", from, to }) ?? next;
}

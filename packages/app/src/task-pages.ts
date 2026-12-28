import type { JSONContent } from "@tiptap/core";
import { documentText, noteDocument } from "../../editor/src/content";
import { webLink } from "../../editor/src/external-links";
import { uuidPattern, validDateKey } from "./daily";
import type { Task, TaskPatch } from "./library";
import type { Note } from "./model";
import { validRank } from "./board-order";

export const taskStates = {
  todo: "К выполнению",
  doing: "В работе",
  done: "Готово",
} as const;
export type TaskStatus = keyof typeof taskStates;
export function taskStatus(value: unknown): value is TaskStatus {
  return value === "todo" || value === "doing" || value === "done";
}

export function inlineStatus(node: JSONContent): TaskStatus {
  return node.attrs?.checked === true ? "done" : node.attrs?.inProgress === true ? "doing" : "todo";
}

export function statusAfter(task: Task, change: TaskPatch): TaskStatus {
  if (change.status) return change.status;
  if (change.checked !== undefined) return change.checked ? "done" : "todo";
  return task.status;
}

export function isTaskNote(note: Note) {
  return taskStatus(note.content.attrs?.taskStatus);
}

export function pageTask(note: Note): Task | undefined {
  const attrs = note.content.attrs;
  if (!attrs || !taskStatus(attrs.taskStatus)) return;
  const [first] = noteDocument(note).content ?? [];
  const link = webLink(attrs.taskUrl);
  return {
    key: note.id,
    noteId: note.id,
    pageId: note.id,
    path: "",
    status: attrs.taskStatus,
    ...(validRank(attrs.boardRank) && { boardRank: attrs.boardRank }),
    text: note.title.trim() || "Без названия",
    checked: attrs.taskStatus === "done",
    pinned: attrs.taskPinned === true,
    date: validDateKey(attrs.taskDeadline) ? attrs.taskDeadline : null,
    daily: false,
    source: link?.hostname ?? "",
    sourceUrl: link?.href,
    sourceDay: null,
    canRename:
      !!first &&
      (first.type === "heading" || first.type === "paragraph") &&
      documentText(first).trim() === note.title.trim() &&
      (first.content ?? []).every((n) => n.type === "text" && !n.marks?.length),
  };
}

export function taskOriginKey(note: Note): string | undefined {
  const attrs = note.content.attrs;
  if (attrs && uuidPattern.test(attrs.taskSourceId) && uuidPattern.test(attrs.taskSourceItem))
    return attrs.taskSourceId + "/" + attrs.taskSourceItem;
}

/** Before checkboxes had IDs, two devices could each open the same row for the
 * first time offline. Derive the initial ID from its source and original path.
 * After the first save, the ID stays on the item through moves and renames. */
export function legacyItemId(task: Task) {
  let hash = 0x811c9dc5;
  const value = task.noteId + "/" + task.path + "/" + task.text;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, "0") + task.noteId.slice(8, 14) + "8" + task.noteId.slice(15);
}

export function pageDocument(text: string, attrs: Record<string, unknown> = {}): JSONContent {
  return {
    type: "doc",
    attrs: { editorVersion: 2, taskStatus: "todo", ...attrs },
    content: [
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: text.trim() }] },
      { type: "paragraph" },
    ],
  };
}

/** The same starting page is used by the local editor and by a first
 * authorized log entry for an inline card. The source keeps its rich row. */
export function inlineDocument(task: Task, id: string): JSONContent {
  return pageDocument(task.text.replace(/\s*\n\s*/g, " "), {
    taskStatus: task.status, taskDeadline: task.date, taskPinned: task.pinned, taskOnly: true,
    taskSourceId: task.noteId, taskSourceItem: id,
  });
}

export function pageChanges(note: Note, patch: TaskPatch): JSONContent | null {
  const task = pageTask(note);
  if (
    !task ||
    (patch.date && !validDateKey(patch.date)) ||
    (patch.boardRank !== undefined && !validRank(patch.boardRank)) ||
    (patch.sourceUrl && !webLink(patch.sourceUrl)) ||
    (patch.status && !taskStatus(patch.status))
  )
    return null;
  const doc = noteDocument(note);
  const attrs = {
    ...doc.attrs,
    taskStatus: statusAfter(task, patch),
    ...(patch.boardRank && { boardRank: patch.boardRank }),
    taskDeadline: patch.date !== undefined ? patch.date : task.date,
    taskPinned: patch.pinned ?? task.pinned,
    taskUrl: patch.sourceUrl !== undefined ? patch.sourceUrl || null : (task.sourceUrl ?? null),
  };
  if (patch.text === undefined || patch.text === task.text) return { ...doc, attrs };
  const text = patch.text.trim();
  if (!task.canRename || !text || text.length > 500 || /[\r\n]/.test(text)) return null;
  const [heading, ...rest] = doc.content!;
  return { ...doc, attrs, content: [{ ...heading, content: [{ type: "text", text }] }, ...rest] };
}

export function currentTask(a: Task, b: Task) {
  return (
    a.text === b.text &&
    a.status === b.status &&
    a.checked === b.checked &&
    a.date === b.date &&
    a.pinned === b.pinned &&
    a.sourceUrl === b.sourceUrl
  );
}

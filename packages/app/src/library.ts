import { currentTask, inlineStatus, pageChanges, pageTask, statusAfter, taskOriginKey, taskStates, type TaskStatus } from "./task-pages";
import { inTrash } from "./trash";
import { compareTree } from "./note-order";
import type { JSONContent } from "@tiptap/core";
import { mentionTitle } from "../../editor/src/note-context";
import {
  dailyNoteDate,
  dateFromKey,
  isDailyTaskList,
  noteIsFavorite,
  noteParentId,
  validDateKey,
} from "./daily";
import { documentText, type Note } from "./model";
import type { NoteSummary } from "./types";
import { eventForNote } from "./agenda";
import { isBlockDocument, noteDocument } from "../../editor/src/content";
import { noteProperties, type NoteProperty } from "./properties";
import { comparePeople, isPerson, personAliases, type Assignment } from "./person-model";

export type Task = {
  key: string;
  taskId?: string;
  pageId?: string;
  boardRank?: string;
  status: TaskStatus;
  sourceUrl?: string;
  relation?: string;
  parentId?: string;
  excerpt?: string;
  noteId: string;
  path: string;
  text: string;
  checked: boolean;
  date: string | null;
  source: string;
  daily: boolean;
  pinned: boolean;
  canRename: boolean;
  sourceDay: string | null;
};
export type TaskPatch = { boardRank?: string; status?: TaskStatus; sourceUrl?: string | null; text?: string; checked?: boolean; date?: string | null; pinned?: boolean; assignment?: Assignment };
export type Scope = "all" | "notes" | "days" | "meetings" | "tasks" | "photos" | "voice" | "favorites" | "people";
export const scopes: Record<Scope, string> = {
  all: "Все",
  notes: "Заметки",
  people: "Люди",
  days: "Дни",
  tasks: "Задачи",
  meetings: "Встречи",
  photos: "Фото",
  voice: "Аудио",
  favorites: "Избранное",
};
const shortDate = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", year: "numeric" });
export const dayLabel = (date: string) => shortDate.format(dateFromKey(date)).replace(/\s*г\.$/, "");
export const sourceLabel = (note: Note) => {
  const day = dailyNoteDate(note);
  return day ? dayLabel(day) : note.title.trim() || "Без названия";
};
export const normalize = (text: string) => text.toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();
export const termsFor = (text: string) => normalize(text).split(" ").filter(Boolean);
export function propertyText(field: NoteProperty, notes?: ReadonlyMap<string, Note>) {
  if (field.value === null) return "";
  if (field.kind === "note") {
    const target = notes?.get(field.value);
    return target && !target.deletedAt && !inTrash(target) ? sourceLabel(target) : "";
  }
  if (field.kind === "checkbox") return field.value ? "Да" : "Нет";
  return String(field.value);
}
const propertySearch = (note: Note, notes?: ReadonlyMap<string, Note>) =>
  noteProperties(note).map((field) => {
    const target = field.kind === "note" && field.value ? notes?.get(field.value) : undefined;
    return [field.name, propertyText(field, notes), ...(target ? personAliases(target) : [])].join(" ");
  }).join(" ");
const ownText = (node: JSONContent) =>
  documentText({
    ...node,
    content: node.content?.filter((child) => child.type !== "taskList"),
  }).trim();
export type Source = { task: Pick<Task, "path" | "text" | "taskId"> } | { query: string } | { captureId: string } | { assetId: string } | { meetingId: string };
export type OpenSource = (id: string, source?: Source) => void;

/** Locate blocks against the document that the editor actually opens. For
 * older notes that includes an extra title, without migrating them on read.
 * Only the path and an opaque request ID enter the embedded editor. */
export function sourcePath(note: Note, source: Source): number[] | undefined {
  const doc = noteDocument(note);
  if ("task" in source) {
    const path = source.task.path.split(".").map(Number);
    if (!isBlockDocument(note.content) && note.title) path[0]++;
    let item: JSONContent | undefined = doc;
    for (const i of path) item = item?.content?.[i];
    const id = source.task.taskId;
    if (item?.type === "taskItem" && (id ? item.attrs?.taskId === id : ownText(item) === source.task.text))
      return path;
    // A concurrent edit may have moved the task. Avoid pointing to the wrong
    // item when its new position cannot be identified uniquely.
    const candidates = library([note]).tasks.filter((t) => t.path && (id ? t.taskId === id : t.text === source.task.text));
    if (candidates.length !== 1) return;
    const updated = candidates[0].path.split(".").map(Number);
    if (!isBlockDocument(note.content) && note.title) updated[0]++;
    return updated;
  }
  const terms = "query" in source ? termsFor(source.query).slice(0, 24) : [];
  if ("query" in source && !terms.length) return;
  let found: number[] | undefined;
  let score = 0;
  function walk(node: JSONContent, path: number[]) {
    if ("meetingId" in source) {
      if (node.type === "meeting" && node.attrs?.id === source.meetingId) {
        found = path;
        return;
      }
    } else if ("captureId" in source || "assetId" in source) {
      if ("captureId" in source ? node.attrs?.captureId === source.captureId :
        node.attrs?.photoId === source.assetId || node.attrs?.audioId === source.assetId || node.attrs?.fileId === source.assetId) {
        found = path;
        return;
      }
    } else if (node.type !== "text") {
      const leaf = ["paragraph", "heading", "codeBlock"].includes(node.type || "");
      // Match the exact body, including text split by marks, only on the
      // smallest readable block. A list itself can be many screens long.
      const content = leaf ? documentText(node) : String(node.attrs?.title || node.attrs?.caption || node.attrs?.name || "");
      const links =
        node.content?.flatMap((child) => child.marks?.map((mark) => mark.attrs?.href) || []) || [];
      const value = normalize(content + " " + links.join(" "));
      const count = terms.filter((term) => value.includes(term)).length;
      if (count > score) {
        score = count;
        found = path;
      }
    }
    const children = node.content ?? [];
    for (let i = 0; i < children.length; i++) {
      if (found && score === terms.length) return;
      if (children[i].type !== "text") walk(children[i], [...path, i]);
    }
  }
  walk(doc, []);
  return found?.length ? found : undefined;
}

function canRenameTask(node: JSONContent) {
  const [first, ...rest] = node.content ?? [];
  return (
    first?.type === "paragraph" &&
    first.content?.length === 1 &&
    first.content[0].type === "text" &&
    !first.content[0].marks?.length &&
    rest.every((n) => n.type === "taskList")
  );
}
function taskDate(node: JSONContent, fallback: string | null) {
  // An explicit empty string unschedules a task without moving its source.
  return node.attrs?.dueDate === ""
    ? null
    : validDateKey(node.attrs?.dueDate)
      ? node.attrs.dueDate
      : fallback;
}

function indexNote(note: Note) {
  const day = dailyNoteDate(note);
  const event = eventForNote(note);
  const source = sourceLabel(note);
  const page = pageTask(note);
  const tasks: Task[] = page ? [page] : [];
  const types = new Set<Scope>([day ? "days" : "notes"]);
  if (isPerson(note)) types.add("people");
  if (page) {
    types.add("tasks");
    if (note.content.attrs?.taskOnly === true) types.delete("notes");
  }
  if (noteIsFavorite(note)) types.add("favorites");
  if (event) types.add("meetings");
  const extra: string[] = [];
  const mentions = new Set<string>();
  function visit(node: JSONContent, path: string, daily: boolean) {
    if (node.type === "meeting") types.add("meetings");
    if (node.type === "audio" || (node.type === "meeting" && node.attrs?.audioId)) types.add("voice");
    if (node.type === "photo") types.add("photos");
    for (const mark of node.marks ?? []) {
      if (mark.type !== "link" || typeof mark.attrs?.href !== "string") continue;
      if (mark.attrs.title === mentionTitle) mentions.add(mark.attrs.href);
      else extra.push(mark.attrs.href);
    }
    if (node.type === "taskItem" && !node.attrs?.checkOnly) {
      const text = ownText(node);
      if (text)
        tasks.push({
          key: note.id + "/" + (node.attrs?.taskId ?? path),
          taskId: node.attrs?.taskId ?? undefined,
          noteId: note.id,
          path,
          text,
          daily,
          status: inlineStatus(node),
          source,
          sourceDay: day,
          canRename: canRenameTask(node),
          checked: node.attrs?.checked === true,
          pinned: node.attrs?.priority === true,
          date: taskDate(node, day),
        });
    }
    node.content?.forEach((child, i) => visit(child, path + "." + i, daily));
  }
  note.content.content?.forEach((node, i) => visit(node, String(i), Boolean(day && isDailyTaskList(node))));
  const full = [documentText(note.content), ...extra].join(" ").replace(/\s+/g, " ").trim();
  // Titles and the empty meeting template already have their own UI.
  // Keep the full index for lookup, but show useful supporting text.
  const text = event
    ? (note.content.content ?? [])
        .map((node) => {
          if (node.type === "heading" && ["Итоги", "К следующей встрече"].includes(documentText(node)))
            return "";
          return documentText(node);
        })
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    : full;
  const preview = text === source || text.startsWith(source + " ") ? text.slice(source.length).trim() : text;
  return {
    note,
    title: source,
    body: full,
    mentions,
    preview,
    titleKey: normalize(source),
    bodyKey: normalize(full),
    meta: normalize([day, event?.date, event?.time].filter(Boolean).join(" ")),
    types,
    tasks,
  };
}
export type IndexedNote = ReturnType<typeof indexNote>;
const cached = new WeakMap<Note, IndexedNote>();
export function library(notes: Note[]) {
  const rows: IndexedNote[] = [];
  const tasks: Task[] = [];
  const pages = new Map<string, Task>();
  const linked = new Set<string>();
  let byId: Map<string, Note> | undefined;
  for (const note of notes) {
    if (note.deletedAt || inTrash(note)) continue;
    let item = cached.get(note);
    if (!item) {
      item = indexNote(note);
      cached.set(note, item);
    }
    // Keep references out of the WeakMap. A title can change on another
    // note while the referring document retains its object identity.
    if (note.content.attrs?.properties?.length) {
      byId ??= new Map(notes.map((n) => [n.id, n]));
      rows.push({ ...item, meta: normalize(item.meta + " " + propertySearch(note, byId)) });
    } else rows.push(item);
    const key = taskOriginKey(note);
    if (key && item.tasks[0]?.pageId) pages.set(key, item.tasks[0]);
  }
  // An inline checkbox and its rich page have one row. The original task
  // remains independently usable when the source document is unavailable.
  for (const { tasks: entries } of rows) {
    for (const task of entries) {
      const page = pages.get(task.key);
      const owner = byId?.get(task.pageId ?? page?.noteId ?? "");
      const links = owner && noteProperties(owner).flatMap((field) => {
        if (field.kind !== "note" || !field.value || field.value === noteParentId(owner)) return [];
        const title = propertyText(field, byId);
        return title ? [field.name + " · " + title] : [];
      });
      const row = links?.length ? { ...task, relation: links.join(" · ") } : task;
      if (page && !task.pageId && !linked.has(page.noteId)) {
        tasks.push({ ...row, pageId: page.noteId, sourceUrl: page.sourceUrl, boardRank: page.boardRank });
        linked.add(page.noteId);
      } else tasks.push(row);
    }
  }
  if (linked.size)
    return { rows, tasks: tasks.filter((task) => task.path || !linked.has(task.noteId)) };
  return { rows, tasks };
}

/** A checklist belongs to its source. A task page belongs to its parent.
 * Include the whole chain for filtering and search, but only one group per task. */
export function taskParents(task: Task, notes: ReadonlyMap<string, Note>) {
  const result: Note[] = [];
  const source = notes.get(task.noteId);
  let parent = source && (task.path ? source.id : noteParentId(source));
  const seen = new Set<string>();
  if (!task.path) seen.add(task.noteId);
  while (parent && !seen.has(parent)) {
    const note = notes.get(parent);
    if (!note || note.deletedAt || inTrash(note) || dailyNoteDate(note)) break;
    seen.add(parent);
    result.push(note);
    parent = noteParentId(note);
  }
  return result;
}

/** Task search uses the same content in the library and on the Tasks tab.
 * A checklist hit points at just that item, not every task in its parent. */
export function taskSearchHit(task: Task, terms: string[], folder?: string, page?: Note, notes?: ReadonlyMap<string, Note>): Task | undefined {
  if (!terms.length) return task;
  const fields = normalize([task.text, task.source, folder, task.sourceUrl, task.date, taskStates[task.status],
    notes && taskParents(task, notes).map(sourceLabel).join(" "),
    page && page.id === task.pageId ? propertySearch(page, notes) : ""].join(" "));
  const missing = terms.filter((term) => !fields.includes(term));
  if (!missing.length) return task;
  if (!page || page.id !== task.pageId) return;
  const row = cached.get(page) ?? indexNote(page);
  if (!missing.every((term) => row.bodyKey.includes(term))) return;
  const preview = normalize(row.preview);
  const usePreview = missing.every((term) => preview.includes(term));
  const body = usePreview ? row.preview : row.body;
  const key = usePreview ? preview : row.bodyKey;
  const start = Math.max(0, key.indexOf(missing[0]) - 32);
  const excerpt = (start ? "…" : "") + body.slice(start, start + 130) + (body.length > start + 130 ? "…" : "");
  return { ...task, excerpt };
}

export function searchNotes(rows: IndexedNote[], query: string, scope: Scope = "all", contactHits?: ReadonlyMap<string, unknown>) {
  const terms = termsFor(query);
  const phrase = normalize(query);
  return rows
    .flatMap((row) => {
      if (scope !== "all" && !row.types.has(scope)) return [];
      if (!terms.length && (scope === "all" || scope === "notes") && row.types.has("people")) return [];
      if (
        !(scope === "people" && contactHits?.has(row.note.id)) && !terms.every(
          (term) => row.titleKey.includes(term) || row.bodyKey.includes(term) || row.meta.includes(term),
        )
      )
        return [];
      const previewKey = terms.length && row.preview !== row.body ? normalize(row.preview) : row.bodyKey;
      const full =
        terms.length &&
        !terms.every(
          (term) => row.titleKey.includes(term) || previewKey.includes(term) || row.meta.includes(term),
        );
      const body = full ? row.body : row.preview;
      const key = full ? row.bodyKey : previewKey;
      const positions = terms.map((term) => key.indexOf(term)).filter((n) => n >= 0);
      const start = positions.length ? Math.max(0, Math.min(...positions) - 48) : 0;
      const excerpt =
        (start ? "…" : "") + body.slice(start, start + 188) + (body.length > start + 188 ? "…" : "");
      const score =
        (phrase && row.titleKey === phrase
          ? 12
          : phrase && row.titleKey.startsWith(phrase)
            ? 8
            : phrase && row.titleKey.includes(phrase)
              ? 6
              : phrase && row.bodyKey.includes(phrase)
                ? 3
                : 0) + (row.types.has("favorites") ? 1 : 0);
      return [{ ...row, score, excerpt: excerpt === row.title ? "" : excerpt }];
    })
    .sort((a, b) => b.score - a.score || (scope === "people" ? comparePeople(a.note, b.note) :
      b.note.updatedAt.localeCompare(a.note.updatedAt)));
}

export type TaskFolder = { id: string; label: string };
/** Collect related tasks under the same top-level note as the library.
 * Path compression keeps a long chain of nested pages linear. Detached
 * pages and even circular parent edits remain reachable. */
export function taskFolders(notes: Note[]) {
  const parentById = new Map(notes.filter((n) => !n.deletedAt).map((n) => [n.id, n]));
  const result = new Map<string, TaskFolder>();
  for (const note of parentById.values()) {
    if (result.has(note.id)) continue;
    if (dailyNoteDate(note)) {
      result.set(note.id, { id: "daily", label: "Заметки дня" });
      continue;
    }
    const seen = new Set<string>();
    let top = note;
    while (!result.has(top.id)) {
      const parent = parentById.get(noteParentId(top) ?? "");
      if (!parent || dailyNoteDate(parent) || seen.has(parent.id)) break;
      seen.add(top.id);
      top = parent;
    }
    const group = result.get(top.id) ?? { id: top.id, label: sourceLabel(top) };
    result.set(top.id, group);
    for (const id of seen) result.set(id, group);
  }
  return result;
}

export function taskOrder(a: Task, b: Task) {
  return (
    Number(a.checked) - Number(b.checked) ||
    Number(b.pinned) - Number(a.pinned) ||
    (a.date ?? "z").localeCompare(b.date ?? "z")
  );
}

/** Verify the latest leaf and its displayed state. A stale list action must
 * never toggle the task that has since moved into the same array slot. */
export function patchTask(note: Note, task: Task, patch: TaskPatch, id?: string): JSONContent | null {
  if (note.id !== task.noteId || note.deletedAt || inTrash(note)) return null;
  if (!task.path) {
    const current = pageTask(note);
    return current && currentTask(current, task) ? pageChanges(note, patch) : null;
  }
  if (!/^\d+(?:\.\d+)*$/.test(task.path)) return null;
  if (patch.date && !validDateKey(patch.date)) return null;
  const path = task.path.split(".").map(Number);
  function visit(node: JSONContent, depth: number): JSONContent | null {
    if (depth === path.length) {
      if (
        node.type !== "taskItem" || node.attrs?.checkOnly ||
        (node.attrs?.taskId ?? undefined) !== task.taskId ||
        ownText(node) !== task.text ||
        (node.attrs?.checked === true) !== task.checked ||
        inlineStatus(node) !== task.status ||
        taskDate(node, dailyNoteDate(note)) !== task.date ||
        (node.attrs?.priority === true) !== task.pinned
      )
        return null;
      const attrs = { ...node.attrs };
      if (id) attrs.taskId = id;
      if (patch.checked !== undefined || patch.status) {
        const status = statusAfter(task, patch);
        attrs.checked = status === "done";
        attrs.inProgress = status === "doing";
      }
      if (patch.date !== undefined) attrs.dueDate = patch.date ?? "";
      if (patch.pinned !== undefined) attrs.priority = patch.pinned;
      if (patch.text !== undefined && patch.text !== task.text) {
        if (!canRenameTask(node) || !patch.text.trim()) return null;
        const [first, ...rest] = node.content!;
        const body = { ...first, content: [{ type: "text", text: patch.text.trim() }] };
        return { ...node, attrs, content: [body, ...rest] };
      }
      return { ...node, attrs };
    }
    const idx = path[depth];
    const child = node.content?.[idx];
    if (!child) return null;
    const updated = visit(child, depth + 1);
    if (!updated) return null;
    const content = [...node.content!];
    content[idx] = updated;
    return { ...node, content };
  }
  return visit(note.content, 0);
}

/** Small folders open by default. A large import should show the other
 * projects immediately, even when the first folder contains 100 pages. */
export function libraryOutline(notes: NoteSummary[], expanded: ReadonlyMap<string, boolean>) {
  // Keep the full index for links, assignments and search. Only an explicit
  // pin brings a person into the sidebar. Ordinary children remain reachable.
  notes = notes.filter(note => !note.person || note.favorite);
  const count = new Map<string, number>();
  for (const note of notes) {
    if (!note.dailyDate && note.parentId) count.set(note.parentId, (count.get(note.parentId) ?? 0) + 1);
  }
  const collapsed = new Set<string>();
  for (const [id, children] of count) {
    if (!(expanded.get(id) ?? children < 12)) collapsed.add(id);
  }
  return { ...noteTree(notes, collapsed), collapsed };
}

/** Shared non-recursive tree for both sidebars. Cycles from independently
 * moved notes are still reachable, and a collapsed branch stays closed. */
export function noteTree(notes: NoteSummary[], collapsed: Set<string>) {
  const parents = new Set(notes.map((n) => n.parentId));
  const ordinary = notes.filter((n) => !n.dailyDate && (!n.taskOnly || n.favorite || n.parentId || parents.has(n.id)));
  const known = new Set(ordinary.map((n) => n.id));
  const groups = new Map<string | null, NoteSummary[]>();
  for (const n of ordinary) {
    const parent = n.parentId && known.has(n.parentId) ? n.parentId : null;
    const group = groups.get(parent) ?? [];
    group.push(n);
    groups.set(parent, group);
  }
  for (const siblings of groups.values()) siblings.sort(compareTree);
  const visited = new Set<string>();
  const entries: { note: NoteSummary; depth: number; branch: boolean }[] = [];
  const visit = (root: NoteSummary) => {
    const stack = [{ note: root, depth: 0, visible: true }];
    while (stack.length) {
      const { note, depth, visible } = stack.pop()!;
      if (visited.has(note.id)) continue;
      visited.add(note.id);
      const children = groups.get(note.id) ?? [];
      if (visible) entries.push({ note, depth, branch: children.length > 0 });
      for (let i = children.length - 1; i >= 0; i--)
        stack.push({ note: children[i], depth: depth + 1, visible: visible && !collapsed.has(note.id) });
    }
  };
  (groups.get(null) ?? []).forEach(visit);
  for (const note of ordinary) if (!visited.has(note.id)) visit(note);
  return { entries, ordinary, favorites: ordinary.filter((note) => note.favorite), branches: groups };
}

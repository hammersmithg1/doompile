import { diffArrays } from "diff";
import { eventForNote, meetingDocument, scheduleFields, slotId, validSchedule } from "./agenda";
import type { JSONContent } from "@tiptap/core";
import { documentText, type Note } from "./model";
import { dailyNoteDate, emptyDailyDocument, isCaptureNode, isDailyTaskList, uuidPattern } from "./daily";
import { documentTitle, documentPreview, isBlockDocument, noteDocument } from "../../editor/src/content";
import { isTaskNote, taskOriginKey } from "./task-pages";
import { activity, type ActivityEntry } from "./activity";
import { contactDraft } from "./person-model";
import type { NoteProperty } from "./properties";

export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
export const equal = (a: unknown, b: unknown): boolean =>
  a === b || canonical(a) === canonical(b);
// Revisions and derived previews are transport metadata, not a new edit.
export const versionKey = (note: Note): string =>
  canonical({
    id: note.id,
    title: note.title,
    content: note.content,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    deletedAt: note.deletedAt,
  });

type Hunk<T> = { start: number; end: number; value: T[] };
function changes<T>(base: T[], next: T[]): Hunk<T>[] {
  // Bound worst-case work for completely replaced, very large documents.
  const keys = new Map<T, string>();
  const key = (item: T) => {
    if (!keys.has(item)) keys.set(item, canonical(item));
    return keys.get(item);
  };
  const diff = diffArrays(base, next, {
    comparator: (a, b) => a === b || key(a) === key(b),
    maxEditLength: 2048,
  });
  if (!diff) return [{ start: 0, end: base.length, value: next }];
  const hunks: Hunk<T>[] = [];
  let position = 0,
    hunk: Hunk<T> | undefined;
  for (const change of diff) {
    if (!change.added && !change.removed) {
      hunk = undefined;
      position += change.value.length;
    } else {
      if (!hunk) {
        hunk = { start: position, end: position, value: [] };
        hunks.push(hunk);
      }
      if (change.removed) {
        position += change.value.length;
        hunk.end = position;
      } else hunk.value.push(...change.value);
    }
  }
  return hunks.flatMap((hunk) =>
    hunk.end - hunk.start === hunk.value.length && hunk.value.length > 1
      ? hunk.value.map((value, index) => ({
          start: hunk.start + index,
          end: hunk.start + index + 1,
          value: [value],
        }))
      : [hunk],
  );
}
const overlaps = <T>(a: Hunk<T>, b: Hunk<T>) =>
  a.start === a.end && b.start === b.end
    ? a.start === b.start
    : a.start === a.end
      ? b.start < a.start && a.start < b.end
      : b.start === b.end
        ? a.start < b.start && b.start < a.end
        : a.start < b.end && b.start < a.end;
function apply<T>(
  base: T[],
  start: number,
  end: number,
  hunks: Hunk<T>[],
): T[] {
  const result: T[] = [];
  let position = start;
  for (const hunk of hunks) {
    result.push(...base.slice(position, hunk.start), ...hunk.value);
    position = hunk.end;
  }
  result.push(...base.slice(position, end));
  return result;
}
function mergeArray<T>(
  base: T[],
  a: T[],
  b: T[],
  resolve: (base: T, a: T, b: T) => T,
  preferA: boolean,
  insertTogether?: (earlier: T[], later: T[]) => T[],
): T[] {
  if (equal(a, b) || equal(b, base)) return a;
  if (equal(a, base)) return b;
  const left = changes(base, a),
    right = changes(base, b),
    result: T[] = [];
  let i = 0,
    j = 0,
    position = 0;
  while (i < left.length || j < right.length) {
    const l = left[i],
      r = right[j];
    if (l && r && overlaps(l, r)) {
      const ls = [l],
        rs = [r];
      i++;
      j++;
      let start = Math.min(l.start, r.start),
        end = Math.max(l.end, r.end);
      // Include transitively overlapping edits, but not adjacent changed lines.
      while (
        (left[i] && left[i].start < end) ||
        (right[j] && right[j].start < end)
      ) {
        if (left[i] && left[i].start < end) {
          end = Math.max(end, left[i].end);
          ls.push(left[i++]);
        }
        if (right[j] && right[j].start < end) {
          end = Math.max(end, right[j].end);
          rs.push(right[j++]);
        }
      }
      result.push(...base.slice(position, start));
      const original = base.slice(start, end),
        av = apply(base, start, end, ls),
        bv = apply(base, start, end, rs);
      if (equal(av, bv)) result.push(...av);
      else if (!original.length && insertTogether)
        result.push(...(preferA ? insertTogether(bv, av) : insertTogether(av, bv)));
      else if (original.length === av.length && av.length === bv.length)
        result.push(
          ...original.map((item, index) => resolve(item, av[index], bv[index])),
        );
      else result.push(...(preferA ? av : bv));
      position = end;
    } else {
      const hunk =
        !r ||
        (l && (l.start < r.start || (l.start === r.start && l.end < r.end)))
          ? left[i++]
          : right[j++];
      result.push(...base.slice(position, hunk.start), ...hunk.value);
      position = hunk.end;
    }
  }
  result.push(...base.slice(position));
  return result;
}

// Two insertions at the same offset do not replace any existing block.
// Align their shared parts (e.g. the empty paragraph after a filed message).
// Inline text conflicts still follow the ordinary line merge.
function insertBlocks(earlier: JSONContent[], later: JSONContent[]): JSONContent[] {
  const key = (node: JSONContent) => {
    if (isCaptureNode(node)) return "capture:" + node.attrs!.captureId;
    if (node.type === "audio" && node.attrs?.audioId) return "audio:" + node.attrs.audioId;
    return canonical(node);
  };
  const a = earlier.map(key), b = later.map(key);
  const diff = diffArrays(a, b, { maxEditLength: 2048 });
  if (!diff) {
    const remaining = new Map<string, number>();
    for (const id of b) remaining.set(id, (remaining.get(id) ?? 0) + 1);
    return [...earlier.filter((_, i) => {
      const count = remaining.get(a[i]) ?? 0;
      if (count) remaining.set(a[i], count - 1);
      return !count;
    }), ...later];
  }
  const result: JSONContent[] = [];
  let left = 0, right = 0;
  for (const part of diff) {
    const length = part.value.length;
    if (part.removed) result.push(...earlier.slice(left, left + length));
    else result.push(...later.slice(right, right + length));
    if (!part.added) left += length;
    if (!part.removed) right += length;
  }
  return result;
}

type Line = { content: JSONContent[]; ending?: JSONContent };
function lines(content: JSONContent[]): Line[] {
  const result: Line[] = [{ content: [] }];
  for (const node of content) {
    if (node.type === "hardBreak") {
      result.at(-1)!.ending = node;
      result.push({ content: [] });
    } else if (node.type === "text" && node.text?.includes("\n")) {
      const parts = node.text.split("\n");
      parts.forEach((text, index) => {
        if (text) result.at(-1)!.content.push({ ...node, text });
        if (index < parts.length - 1) {
          result.at(-1)!.ending = { ...node, text: "\n" };
          result.push({ content: [] });
        }
      });
    } else result.at(-1)!.content.push(node);
  }
  return result;
}
function mergeDocument(
  base: JSONContent,
  a: JSONContent,
  b: JSONContent,
  preferA: boolean,
  separateCaptures = true,
): JSONContent {
  if (equal(a, b) || equal(b, base)) return a;
  if (equal(a, base)) return b;
  const pick = <T>(original: T, av: T, bv: T): T =>
    equal(av, bv) || equal(bv, original)
      ? av
      : equal(av, original)
        ? bv
        : preferA
          ? av
          : bv;
  // A Daily note has a single quick list and independent messages. Resolve
  // new tasks by identity, including tasks made from the same message on
  // two devices. Keep old unkeyed list items in the structural merge.
  if (separateCaptures && base.type === "doc" && a.type === "doc" && b.type === "doc" &&
      typeof a.attrs?.dailyDate === "string" && a.attrs.dailyDate === b.attrs?.dailyDate) {
    const split = (document: JSONContent) => {
      const blocks = document.content ?? [];
      const list = blocks.find(isDailyTaskList);
      const tasks = new Map<string, JSONContent>();
      const legacy = list?.content?.filter(item => {
        const id = item.attrs?.taskId;
        if (item.type !== "taskItem" || typeof id !== "string" || !uuidPattern.test(id) || tasks.has(id)) return true;
        tasks.set(id, item);
        return false;
      });
      return {
        body: { ...document, content: blocks.filter(node => node !== list && !isCaptureNode(node)) },
        captures: new Map(blocks.filter(isCaptureNode).map(node => [String(node.attrs!.captureId), node])),
        list: list && { ...list, content: legacy ?? [] },
        tasks,
      };
    };
    const original = split(base), left = split(a), right = split(b);
    const body = mergeDocument(original.body, left.body, right.body, preferA, false);
    const byId = (kind: "tasks" | "captures") => {
      const items: JSONContent[] = [];
      const first = preferA ? right : left, last = preferA ? left : right;
      for (const id of new Set([...original[kind].keys(), ...first[kind].keys(), ...last[kind].keys()])) {
        const before = original[kind].get(id), av = left[kind].get(id), bv = right[kind].get(id);
        const item = before && av && bv ? mergeDocument(before, av, bv, preferA) : pick(before, av, bv);
        if (item) items.push(item);
      }
      return items;
    };
    const empty = { type: "taskList", attrs: { dailyTasks: true } };
    const list = left.list && right.list
      ? mergeDocument(original.list ?? empty, left.list, right.list, preferA)
      : pick(original.list, left.list, right.list);
    const tasks = [...(list?.content ?? []), ...byId("tasks")];
    const captures = byId("captures");
    captures.sort((av, bv) => String(av.attrs?.capturedAt ?? "").localeCompare(String(bv.attrs?.capturedAt ?? "")) ||
      String(av.attrs?.captureId).localeCompare(String(bv.attrs?.captureId)));
    const blocks = [...(body.content ?? []), ...captures];
    if (tasks.length) blocks.unshift({ ...(list ?? empty), content: tasks });
    return { ...body, content: blocks };
  }
  const textBlock = (node: JSONContent) =>
    ["paragraph", "heading", "codeBlock"].includes(node.type ?? "");
  const compatible =
    (a.type === b.type && b.type === base.type) ||
    [base, a, b].every(textBlock);
  if (!compatible) return preferA ? a : b;
  const node = { ...pick(base, a, b), type: pick(base.type, a.type, b.type) };
  const attrs: Record<string, unknown> = {};
  for (const key of new Set([
    ...Object.keys(base.attrs ?? {}),
    ...Object.keys(a.attrs ?? {}),
    ...Object.keys(b.attrs ?? {}),
  ])) {
    if (key === "activity" && node.type === "doc") {
      // Both devices may append to the same ticket while offline. Keep the
      // stable entry ID through retries, history restoration and first use.
      const byId = (doc: JSONContent) => new Map(activity(doc).map(entry => [entry.id, entry]));
      const original = byId(base), left = byId(a), right = byId(b);
      const entries: ActivityEntry[] = [];
      for (const id of new Set([...original.keys(), ...left.keys(), ...right.keys()])) {
        const entry = pick(original.get(id), left.get(id), right.get(id));
        if (entry) entries.push(entry);
      }
      if (entries.length) attrs.activity = entries.sort((x, y) => x.at.localeCompare(y.at) || x.id.localeCompare(y.id));
      continue;
    }
    // Field identities survive a rename. Resolve concurrent edits per field,
    // including deletion, without replacing an entire peer's list.
    if (key === "properties" && node.type === "doc") {
      const byId = (doc: JSONContent) => new Map<string, NoteProperty>(
        (doc.attrs?.properties ?? []).map((field: NoteProperty) => [field.id, field]),
      );
      const original = byId(base), left = byId(a), right = byId(b);
      const order = new Set([...original.keys(), ...(preferA ? left : right).keys(), ...(preferA ? right : left).keys()]);
      const fields: NoteProperty[] = [];
      for (const id of order) {
        const old = original.get(id), l = left.get(id), r = right.get(id);
        const current = pick(old, l, r);
        if (!current) continue;
        if (old && l && r && old.kind === l.kind && l.kind === r.kind) {
          const value = pick(old.value, l.value, r.value);
          fields.push({ ...(l.value === value ? l : r), name: pick(old.name, l.name, r.name) });
        } else fields.push(current);
      }
      if (fields.length) attrs.properties = fields;
      continue;
    }
    // Independent cancellations on the same series must both survive an offline merge.
    if (key === "exceptDates" && node.type === "doc" && a.attrs?.repeat === b.attrs?.repeat && a.attrs?.repeat) {
      const days = (item:JSONContent) => new Set(String(item.attrs?.exceptDates || "").split(",").filter(Boolean));
      const original = days(base), left = days(a), right = days(b);
      const result = [...new Set([...left,...right])].filter(date => !original.has(date) || left.has(date) && right.has(date)).sort();
      if (result.length <= 700) { attrs[key]=result.join(",") || null; continue; }
    }
    const value = pick(base.attrs?.[key], a.attrs?.[key], b.attrs?.[key]);
    if (value !== undefined) attrs[key] = value;
  }
  // Removing a meeting while another device reschedules it can leave an
  // orphan time or a recurrence ending before its new start. Preserve the
  // winning complete schedule without discarding independent text edits.
  if (node.type === "doc" && !validSchedule(attrs)) {
    const chosen = preferA ? a : b;
    for (const key of scheduleFields) {
      if (chosen.attrs?.[key] === undefined) delete attrs[key];
      else attrs[key] = chosen.attrs[key];
    }
  }
  if (Object.keys(attrs).length) node.attrs = attrs;
  else delete node.attrs;
  if ([base, a, b].every(textBlock)) {
    const merged = mergeArray(
      lines(base.content ?? []),
      lines(a.content ?? []),
      lines(b.content ?? []),
      (original, av, bv) => pick(original, av, bv),
      preferA,
    );
    node.content = merged.flatMap((line) => [
      ...line.content,
      ...(line.ending ? [line.ending] : []),
    ]);
  } else
    node.content = mergeArray(
      base.content ?? [],
      a.content ?? [],
      b.content ?? [],
      (original, av, bv) => mergeDocument(original, av, bv, preferA),
      preferA,
      insertBlocks,
    );
  // Two devices can both resume the same meeting. Keep one coherent
  // recording in the player and retain the other as an audio block.
  if (node.type === "meeting" && a.attrs?.id === b.attrs?.id && a.attrs?.audioId !== b.attrs?.audioId) {
    const main = a.attrs?.audioId === attrs.audioId ? a.attrs : b.attrs;
    const other = main === a.attrs ? b.attrs : a.attrs;
    if (main?.audioId) {
      for (const key of ["durationMs", "startedAt", "status"]) attrs[key] = main[key];
      if (other?.audioId && other.audioId !== base.attrs?.audioId &&
          !node.content.some(child => child.type === "audio" && child.attrs?.audioId === other.audioId)) {
        const { audioId, durationMs, startedAt } = other;
        node.content = [...node.content, { type: "audio", attrs: { id: audioId, audioId, durationMs, startedAt } }];
      }
    }
  }
  if (!node.content.length && node.type !== "doc") delete node.content;
  return node;
}

/** A task starts with a heading and one empty paragraph. Offline edits may
 * have no common revision or supply that blank template as their base. Each
 * first body is an insertion, even when both replace the same placeholder. */
function mergeNewTask(base: Note | null, a: Note, b: Note, preferA: boolean): Note | undefined {
  if (!isTaskNote(a) || !isTaskNote(b) || a.deletedAt || b.deletedAt) return;
  const key = taskOriginKey(a);
  if (key !== taskOriginKey(b) || (!key && !base)) return;
  if (base && (!isTaskNote(base) || taskOriginKey(base) !== key || base.deletedAt)) return;
  const [earlier, later] = preferA ? [b, a] : [a, b];
  const [first, ...left] = earlier.content.content ?? [];
  const [last, ...right] = later.content.content ?? [];
  if (first?.type !== "heading" || last?.type !== "heading") return;
  const blank = (body: JSONContent[]) =>
    body.length === 1 && body[0].type === "paragraph" && !body[0].content?.length;
  const [heading, ...initial] = base?.content.content ?? [];
  if (base && (heading?.type !== "heading" || !blank(initial))) return;
  const attrs = base?.content.attrs ?? {
    editorVersion: 2, taskStatus: "todo", taskDeadline: null, taskPinned: false, taskUrl: null,
  };
  const doc = (attrs = {}): JSONContent => ({ type: "doc", attrs });
  const content = mergeDocument(doc(attrs), doc(earlier.content.attrs), doc(later.content.attrs), false);
  const title = heading
    ? mergeDocument(heading, first, last, false)
    : blank(right) && !blank(left) ? first : last;
  const body = blank(left) ? right : blank(right) ? left : insertBlocks(left, right);
  content.content = [title, ...body];
  return { ...later, content, title: documentTitle(content), preview: documentPreview(content),
    createdAt: base?.createdAt ?? earlier.createdAt, revision: Math.max(a.revision, b.revision) };
}

/** A directory refresh can run before the first pull after a long offline
 * period. A newer timestamp on a name alone must never undo a human edit,
 * unlink, merge or deletion. Apply it only to a still-managed heading. */
function mergeContactRename(base: Note, a: Note, b: Note, winner: Note): Note | undefined {
  const automatic = (candidate: Note) => {
    if (candidate.deletedAt || !candidate.content.attrs?.contactTitle) return false;
    const renamed = contactDraft(base.id, candidate.title, base);
    return !!renamed && renamed.title === candidate.title && equal(renamed.content, candidate.content);
  };
  const left = automatic(a), right = automatic(b);
  if (!left && !right) return;
  const revision = Math.max(a.revision, b.revision);
  if (left && right) return { ...winner, revision };
  const other = left ? b : a;
  const renamed = other.title === base.title && contactDraft(base.id, (left ? a : b).title, other);
  return renamed ? { ...renamed, revision, updatedAt: winner.updatedAt } : { ...other, revision };
}

/** Three-way, line-based rich-text merge. Both inputs remain separate history entries. */
export function mergeNotes(base: Note | null, a: Note, b: Note): Note {
  if (a.id !== b.id || (base && base.id !== a.id))
    throw new Error("different notes");
  // Equal timestamps have a stable tie-breaker, independent of upload order.
  const preferA =
    Date.parse(a.updatedAt) > Date.parse(b.updatedAt) ||
    (Date.parse(a.updatedAt) === Date.parse(b.updatedAt) &&
      versionKey(a) > versionKey(b));
  const winner = preferA ? a : b;
  if (base?.content.attrs?.contactTitle) {
    const contact = mergeContactRename(base, a, b, winner);
    if (contact) return contact;
  }
  const firstDetails = mergeNewTask(base, a, b, preferA);
  if (firstDetails) return firstDetails;
  if (!base) {
    const date = dailyNoteDate(a);
    // Two devices can independently open the same day, task or occurrence offline.
    if (date && date === dailyNoteDate(b)) {
      base = { ...winner, title: "", preview: "", content: emptyDailyDocument(date), revision: 0, deletedAt: null };
    } else {
      const first = eventForNote(a), other = eventForNote(b);
      if (!first || !other || first.rootId !== other.rootId || first.occurrence !== other.occurrence ||
        first.rootId === a.id || slotId(first.rootId,first.occurrence) !== a.id)
        return { ...winner, revision: Math.max(a.revision,b.revision) };
      const event = preferA ? first : other;
      const content = meetingDocument(a.id,{...event,date:event.occurrence,repeat:"none",weekdays:undefined},event.rootId);
      base = { ...winner, content, preview:"", revision:0, deletedAt:null };
    }
  }
  const pick = <T>(original: T, av: T, bv: T): T =>
    equal(av, bv) || equal(bv, original)
      ? av
      : equal(av, original)
        ? bv
        : preferA
          ? av
          : bv;
  // A deletion versus a concurrent edit is a conflict for the whole note.
  const deletionConflict =
    Boolean(a.deletedAt) !== Boolean(b.deletedAt) &&
    !equal(a, base) &&
    !equal(b, base);
  if (deletionConflict)
    return {
      ...winner,
      createdAt: base.createdAt,
      revision: Math.max(a.revision, b.revision),
    };
  const unified = [base, a, b].some(note => isBlockDocument(note.content));
  const content = unified
    ? mergeDocument(noteDocument(base), noteDocument(a), noteDocument(b), preferA)
    : mergeDocument(base.content, a.content, b.content, preferA);
  return {
    ...winner,
    title: unified ? documentTitle(content) : pick(base.title, a.title, b.title),
    content,
    preview: unified ? documentPreview(content) : documentText(content).slice(0, 280),
    createdAt: base.createdAt,
    revision: Math.max(a.revision, b.revision),
    deletedAt: pick(base.deletedAt, a.deletedAt, b.deletedAt),
  };
}

export type DiffLine = { kind: "same" | "removed" | "added"; text: string };
export function noteDiff(current: Note, version: Note): DiffLine[] {
  const values = (note: Note) => documentText(noteDocument(note)).split("\n");
  const before = values(current),
    after = values(version);
  const diff = diffArrays(before, after, { maxEditLength: 2048 });
  return diff
    ? diff.flatMap((change) =>
        change.value.map((text) => ({
          kind: change.added
            ? ("added" as const)
            : change.removed
              ? ("removed" as const)
              : ("same" as const),
          text,
        })),
      )
    : [
        ...before.map((text) => ({ kind: "removed" as const, text })),
        ...after.map((text) => ({ kind: "added" as const, text })),
      ];
}

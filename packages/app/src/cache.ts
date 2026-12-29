import { maxDocumentDepth, maxDocumentNodes } from "../../editor/src/content";
import { uuid, type Note } from "./model";
import { equal, mergeNotes } from "./merge";
import { validActivity } from "./activity";
import { validRank } from "./board-order";
import { validProperties } from "./properties";
import { checkpoint, mergeHistory, type CachedVersion } from "./history";

export type Pending = {
  note: Note;
  baseRevision: number;
  mutationId?: string;
  draftId?: string;
  bulk?: boolean;
  baseNote?: Note;
};
export type Cache = {
  version: 2 | 3;
  notes: Note[];
  pending: Pending[];
  history?: CachedVersion[];
};
export const emptyCache = (): Cache => ({
  version: 3,
  notes: [],
  pending: [],
  history: [],
});
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function validDocument(value: unknown): boolean {
  let count = 0;
  const visit = (value: unknown, depth: number): boolean => {
    if (
      ++count > maxDocumentNodes ||
      depth > maxDocumentDepth ||
      !value ||
      typeof value !== "object" ||
      Array.isArray(value)
    )
      return false;
    const node = value as Record<string, unknown>;
    if (
      typeof node.type !== "string" ||
      (node.type === "text" && typeof node.text !== "string") ||
      (node.content !== undefined && !Array.isArray(node.content)) ||
      (node.marks !== undefined && !Array.isArray(node.marks))
    )
      return false;
    return (
      node.content === undefined ||
      (node.content as unknown[]).every((child) => visit(child, depth + 1))
    );
  };
  return visit(value, 0);
}
export function validNote(value: unknown): value is Note {
  if (!value || typeof value !== "object") return false;
  const note = value as Note;
  return (
    typeof note.id === "string" &&
    idPattern.test(note.id) &&
    typeof note.title === "string" &&
    note.title.length <= 500 &&
    typeof note.preview === "string" &&
    Boolean(
      note.content &&
      note.content.type === "doc" &&
      (note.content.attrs?.boardRank === undefined || validRank(note.content.attrs.boardRank)) &&
      (note.content.attrs?.treeOrder == null || Number.isFinite(note.content.attrs.treeOrder)) &&
      (note.content.attrs?.person === undefined || typeof note.content.attrs.person === "boolean") &&
      (note.content.attrs?.contactTitle === undefined || typeof note.content.attrs.contactTitle === "boolean") &&
      (note.content.attrs?.personMergedInto === undefined || (note.deletedAt &&
        typeof note.content.attrs.personMergedInto === "string" && idPattern.test(note.content.attrs.personMergedInto) &&
        note.content.attrs.personMergedInto !== note.id)) &&
      (note.content.attrs?.properties === undefined || validProperties(note.content.attrs.properties, note.id)) &&
      (note.content.attrs?.activity === undefined || validActivity(note.content.attrs.activity)) &&
      validDocument(note.content),
    ) &&
    Number.isSafeInteger(note.revision) &&
    note.revision >= 0 &&
    [note.createdAt, note.updatedAt].every(
      (date) => typeof date === "string" && Number.isFinite(Date.parse(date)),
    ) &&
    (note.deletedAt === null ||
      (typeof note.deletedAt === "string" &&
        Number.isFinite(Date.parse(note.deletedAt))))
  );
}
export function readCache(raw: string | null): Cache {
  if (raw === null) return emptyCache();
  const cache = JSON.parse(raw) as Cache;
  if (
    ![2, 3].includes(cache?.version) ||
    !Array.isArray(cache.notes) ||
    !Array.isArray(cache.pending) ||
    (cache.version === 3 && !Array.isArray(cache.history)) ||
    !cache.notes.every(validNote) ||
    !cache.pending.every(
      (p) =>
        p &&
        validNote(p.note) &&
        Number.isSafeInteger(p.baseRevision) &&
        p.baseRevision >= 0 &&
        (p.mutationId === undefined || idPattern.test(p.mutationId)) &&
        (p.draftId === undefined || idPattern.test(p.draftId)) &&
        (p.bulk === undefined || typeof p.bulk === "boolean") &&
        (p.baseNote === undefined ||
          (validNote(p.baseNote) && p.baseNote.id === p.note.id)),
    ) ||
    (cache.history !== undefined &&
      (!Array.isArray(cache.history) || !cache.history.every(validVersion)))
  )
    throw new Error("invalid cache");
  const notes = new Map(cache.notes.map((note) => [note.id, note]));
  if (
    notes.size !== cache.notes.length ||
    new Set(cache.pending.map((p) => p.note.id)).size !==
      cache.pending.length ||
    cache.pending.some((p) => !notes.has(p.note.id))
  )
    throw new Error("invalid cache");
  for (const operation of cache.pending)
    notes.set(operation.note.id, operation.note);
  return {
    version: 3,
    notes: [...notes.values()],
    pending: cache.pending,
    history: cache.history ?? [],
  };
}
export function validVersion(value: unknown): value is CachedVersion {
  const version = value as CachedVersion | null;
  return Boolean(
    version &&
    idPattern.test(version.id) &&
    validNote(version.note) &&
    ["edit", "merge"].includes(version.kind) &&
    typeof version.recordedAt === "string" &&
    Number.isFinite(Date.parse(version.recordedAt)) &&
    (version.published === undefined ||
      typeof version.published === "boolean") &&
    (version.serverId === undefined || idPattern.test(version.serverId)),
  );
}
export function sameMutation(
  a: Pending | undefined,
  b: Pending | undefined,
): boolean {
  if (!a || !b) return a === b;
  return a.mutationId && b.mutationId
    ? a.mutationId === b.mutationId
    : equal(a, b);
}
const samePayload = (a: Note, b: Note) =>
  a.title === b.title &&
  a.updatedAt === b.updatedAt &&
  a.deletedAt === b.deletedAt &&
  (Boolean(a.deletedAt && b.deletedAt) || equal(a.content, b.content));

export class MergeLimitError extends Error {
  constructor() {
    super("После объединения заметка превысит лимит блоков. Сократи её или перенеси часть текста в другую заметку.");
  }
}

/** Both inputs can fit separately while the merged document exceeds the
 * local schema. Reject the transaction before replacing either copy. */
export function mergeForStorage(base: Note | null, left: Note, right: Note): Note {
  const merged = mergeNotes(base, left, right);
  if (!validNote(merged)) throw new MergeLimitError();
  return merged;
}

/** Apply only this writer's changes, preserving unrelated notes and queues. */
export function mergeCache(
  base: Cache,
  local: Cache,
  current: Cache,
): { cache: Cache; conflict: boolean } {
  const before = new Map(base.notes.map((note) => [note.id, note]));
  const after = new Map(local.notes.map((note) => [note.id, note]));
  const notes = new Map(current.notes.map((note) => [note.id, note]));
  const oldQueue = new Map(base.pending.map((p) => [p.note.id, p]));
  const newQueue = new Map(local.pending.map((p) => [p.note.id, p]));
  const queue = new Map(current.pending.map((p) => [p.note.id, p]));
  let history = mergeHistory(current.history ?? [], local.history ?? []);
  let conflict = false;
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(id),
      next = after.get(id),
      disk = notes.get(id);
    const oldPending = oldQueue.get(id),
      nextPending = newQueue.get(id),
      diskPending = queue.get(id);
    if (equal(old, next) && equal(oldPending, nextPending)) continue;
    if (nextPending) {
      const sameDraft = Boolean(
        diskPending?.draftId && diskPending.draftId === nextPending.draftId,
      );
      if (
        diskPending &&
        !sameMutation(diskPending, oldPending) &&
        !sameMutation(diskPending, nextPending) &&
        !sameDraft
      ) {
        const note = mergeForStorage(
          old ?? nextPending.baseNote ?? diskPending.baseNote ?? null,
          nextPending.note,
          diskPending.note,
        );
        history = mergeHistory(history, [
          checkpoint(nextPending.note),
          checkpoint(diskPending.note),
        ]);
        notes.set(id, note);
        queue.set(id, {
          ...nextPending,
          note,
          mutationId: uuid(),
          baseRevision: Math.min(
            nextPending.baseRevision,
            diskPending.baseRevision,
          ),
          baseNote: nextPending.baseNote ?? diskPending.baseNote,
        });
        conflict = true;
        continue;
      }
      let revision = nextPending.baseRevision;
      // Another worker may have acknowledged the exact draft we edited.
      if (
        !diskPending &&
        disk &&
        oldPending &&
        samePayload(disk, oldPending.note)
      )
        revision = Math.max(revision, disk.revision);
      if (diskPending && (sameMutation(diskPending, nextPending) || sameDraft))
        revision = Math.max(revision, diskPending.baseRevision);
      let note = {
        ...nextPending.note,
        revision: Math.max(nextPending.note.revision, revision),
      };
      if (old && disk && !samePayload(old, disk) && !samePayload(note, disk))
        note = { ...mergeForStorage(old, note, disk), revision: note.revision };
      notes.set(id, note);
      queue.set(id, {
        ...nextPending,
        note,
        baseRevision: revision,
        baseNote:
          revision > nextPending.baseRevision && disk
            ? disk
            : nextPending.baseNote,
      });
    } else if (diskPending && !sameMutation(diskPending, oldPending)) {
      // An acknowledgement must not erase a newer edit from another tab.
      if (next && oldPending && samePayload(next, oldPending.note)) {
        const note = {
          ...mergeForStorage(oldPending.note, diskPending.note, next),
          revision: Math.max(diskPending.note.revision, next.revision),
        };
        notes.set(id, note);
        queue.set(id, {
          ...diskPending,
          note,
          baseRevision: Math.max(diskPending.baseRevision, next.revision),
          baseNote: next,
        });
      }
    } else {
      queue.delete(id);
      if (
        next &&
        (!disk ||
          (sameMutation(diskPending, oldPending) && Boolean(oldPending)) ||
          equal(disk, old) ||
          next.revision >= disk.revision)
      )
        notes.set(id, next);
      else if (!next && equal(disk, old)) notes.delete(id);
    }
  }
  return {
    cache: {
      version: 3,
      notes: [...notes.values()],
      pending: [...queue.values()],
      history,
    },
    conflict,
  };
}

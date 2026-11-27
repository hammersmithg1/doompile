import { uuid, type Note } from "./model";

export type Pending = {
  note: Note;
  baseRevision: number;
  mutationId?: string;
  draftId?: string;
};
export type Cache = { version: 2; notes: Note[]; pending: Pending[] };
export const emptyCache = (): Cache => ({ version: 2, notes: [], pending: [] });
const idPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);
function validDocument(value: unknown): boolean {
  let count = 0;
  const visit = (value: unknown, depth: number): boolean => {
    if (
      ++count > 20000 ||
      depth > 40 ||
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
    cache?.version !== 2 ||
    !Array.isArray(cache.notes) ||
    !Array.isArray(cache.pending) ||
    !cache.notes.every(validNote) ||
    !cache.pending.every(
      (p) =>
        p &&
        validNote(p.note) &&
        Number.isSafeInteger(p.baseRevision) &&
        p.baseRevision >= 0 &&
        (p.mutationId === undefined || idPattern.test(p.mutationId)) &&
        (p.draftId === undefined || idPattern.test(p.draftId)),
    )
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
  return { version: 2, notes: [...notes.values()], pending: cache.pending };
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
        // A stable fork id coalesces successive queued keystrokes from one draft.
        let copyId = nextPending.draftId || nextPending.mutationId || uuid();
        if (
          copyId === id ||
          (queue.has(copyId) &&
            queue.get(copyId)?.draftId !== nextPending.draftId)
        )
          copyId = nextPending.mutationId || uuid();
        const prior = notes.get(copyId);
        const copy = {
          ...nextPending.note,
          id: copyId,
          title: `${(nextPending.note.title || "Без названия").slice(0, 490)} — копия`,
          revision: prior?.revision ?? 0,
        };
        notes.set(copyId, copy);
        queue.set(copyId, {
          ...nextPending,
          note: copy,
          baseRevision: prior?.revision ?? 0,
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
      const note = {
        ...nextPending.note,
        revision: Math.max(nextPending.note.revision, revision),
      };
      notes.set(id, note);
      queue.set(id, { ...nextPending, note, baseRevision: revision });
    } else if (diskPending && !sameMutation(diskPending, oldPending)) {
      // An acknowledgement must not erase a newer edit from another tab.
      if (next && oldPending && samePayload(next, oldPending.note)) {
        const note = {
          ...diskPending.note,
          revision: Math.max(diskPending.note.revision, next.revision),
        };
        notes.set(id, note);
        queue.set(id, {
          ...diskPending,
          note,
          baseRevision: Math.max(diskPending.baseRevision, next.revision),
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
      version: 2,
      notes: [...notes.values()],
      pending: [...queue.values()],
    },
    conflict,
  };
}

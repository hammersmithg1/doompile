import { uuid, type Note } from "./model";
import { versionKey } from "./merge";

export type NoteVersion = {
  id: string;
  note: Note;
  recordedAt: string;
  kind: "edit" | "merge";
};
export type CachedVersion = NoteVersion & {
  published: boolean;
  serverId?: string;
};
export type VersionSummary = Omit<NoteVersion, "note"> & {
  title: string;
  preview: string;
  updatedAt: string;
  deletedAt: string | null;
  current?: boolean;
  local?: boolean;
  agent?: string;
};
export type VersionPage = { versions: VersionSummary[]; before: number | null };
export function summarize(
  version: NoteVersion & { published?: boolean; serverId?: string },
): VersionSummary {
  const { id, recordedAt, kind, note } = version;
  return {
    id: version.serverId ?? id,
    recordedAt,
    kind,
    title: note.title,
    preview: note.preview,
    updatedAt: note.updatedAt,
    deletedAt: note.deletedAt,
    ...(version.published === false ? { local: true } : {}),
  };
}
export function archiveFits(note: Note): boolean {
  let bytes = 0;
  for (const character of JSON.stringify({ note })) {
    const code = character.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > 2 * 1024 * 1024) return false;
  }
  return true;
}
export function checkpoint(
  note: Note,
  published = false,
  kind: NoteVersion["kind"] = "edit",
): CachedVersion {
  return {
    id: uuid(),
    note,
    recordedAt: new Date().toISOString(),
    kind,
    published,
  };
}
// A checkpoint owns an immutable snapshot. Reuse its key while it's in
// memory instead of serializing every archived document after each edit.
const fingerprints = new WeakMap<Note, string>();
function fingerprint(note:Note) {
  let key = fingerprints.get(note);
  if (!key) {key=versionKey(note);fingerprints.set(note,key);}
  return key;
}
/** Only the offline cache is bounded. Unpublished edits and the server history are never pruned. */
export function mergeHistory(
  ...collections: CachedVersion[][]
): CachedVersion[] {
  const unique = new Map<string, CachedVersion>();
  for (const version of collections.flat()) {
    const key = fingerprint(version.note),
      previous = unique.get(key);
    unique.set(
      key,
      previous
        ? {
            ...previous,
            published: previous.published || version.published,
            serverId: previous.serverId ?? version.serverId,
          }
        : version,
    );
  }
  const counts = new Map<string, number>();
  return [...unique.values()]
    .sort(
      (a, b) =>
        b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id),
    )
    .filter((version) => {
      if (!version.published) return true;
      const count = (counts.get(version.note.id) ?? 0) + 1;
      counts.set(version.note.id, count);
      return count <= 20;
    });
}

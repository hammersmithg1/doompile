import { uuid, type Note } from "./model";
import { versionKey } from "./merge";

export type NoteVersion = {
  id: string;
  note: Note;
  recordedAt: string;
  kind: "edit" | "merge";
};
export type CachedVersion = NoteVersion & { published: boolean };
export type VersionSummary = Omit<NoteVersion, "note"> & {
  title: string;
  preview: string;
  updatedAt: string;
  deletedAt: string | null;
  current?: boolean;
};
export type VersionPage = { versions: VersionSummary[]; before: number | null };
export function summarize(version: NoteVersion): VersionSummary {
  const { id, recordedAt, kind, note } = version;
  return {
    id,
    recordedAt,
    kind,
    title: note.title,
    preview: note.preview,
    updatedAt: note.updatedAt,
    deletedAt: note.deletedAt,
  };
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
/** Only the offline cache is bounded. Unpublished edits and the server history are never pruned. */
export function mergeHistory(
  ...collections: CachedVersion[][]
): CachedVersion[] {
  const unique = new Map<string, CachedVersion>();
  for (const version of collections.flat()) {
    const key = versionKey(version.note),
      previous = unique.get(key);
    unique.set(
      key,
      previous
        ? { ...previous, published: previous.published || version.published }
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

import type { DatabaseSync } from "node:sqlite";
import type { AgentProfile, Mode, ScopeNode } from "../../../../packages/app/src/agents";
import { compareTree } from "../../../../packages/app/src/note-order";
import { normalize, termsFor } from "../../../../packages/app/src/library";
import { inTrash } from "../../../../packages/app/src/trash";
import { hash } from "./identity";
import type { Note } from "./notes";
import type { Invocation } from "./agent-tools";
import type { projectNote } from "./agent-text";

type View = ReturnType<typeof projectNote> & { url: string };
type RecordView = {
  id: string;
  revision: number;
  title: string;
  heading: string;
  body: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  treeOrder?: number;
  related: Set<string>;
  kinds: Record<"task" | "meeting" | "daily" | "person" | "favorite", boolean>;
};
const cap = 6 * 1024 * 1024;
type Index = { key: string; rows: Map<string, RecordView>; size: number };
const cache = new WeakMap<DatabaseSync, Index>();

/** One bounded, disposable projection for the most recent profile. Neither
 * full previews nor a global vector index can leak titles from another
 * branch. Moving an ancestor can hide a file name or caption without
 * changing the page revision or the set of visible pages. */
function indexFor(db: DatabaseSync, p: AgentProfile, visible: string[], media: (id: string) => Mode) {
  const key = hash([p.id, p.version, ...visible.map((id) => id + ":" + media(id))].join(":"));
  let index = cache.get(db);
  if (!index || key !== index.key) {
    index = { key, rows: new Map(), size: 0 };
    cache.set(db, index);
  }
  return index;
}
const estimatedSize = (row: RecordView) =>
  2 * (row.content.length + row.heading.length + row.body.length + row.title.length) + 1024;
function build(note: Note, view: View): RecordView {
  const attrs = note.content.attrs ?? {};
  const fields = view.properties.map((f) => f.name + " " + f.value).join(" ");
  const related = new Set(view.links);
  if (view.parentId) related.add(view.parentId);
  for (const f of view.properties) if (f.kind === "note" && typeof f.value === "string") related.add(f.value);
  const body = view.text.replace(/\s+/g, " ").trim();
  return {
    id: note.id,
    revision: note.revision,
    title: view.title,
    body,
    heading: normalize(view.title),
    content: normalize([body, fields, ...view.links].join(" ")),
    related,
    updatedAt: note.updatedAt,
    createdAt: note.createdAt,
    treeOrder: attrs.treeOrder,
    kinds: {
      daily: !!view.day,
      person: !!attrs.person,
      favorite: !!attrs.favorite,
      task: !!view.status || !!view.tasks.length,
      meeting: !!view.meeting || !!note.content.content?.some((n) => n.type === "meeting"),
    },
  };
}
type Search = Extract<Invocation, { name: "search" | "list_notes" | "backlinks" }>;
export function search(
  db: DatabaseSync,
  profile: AgentProfile,
  tree: Map<string, ScopeNode>,
  canSee: (id: string) => boolean,
  media: (id: string) => Mode,
  read: (n: Note) => View,
  call: Search,
  root: string | undefined,
  origin: string,
) {
  const query = call.name === "search" ? call.args : null;
  const terms = termsFor(query?.query ?? "");
  const offset = call.args.offset ?? 0;
  const limit = query?.limit ?? (query ? 15 : 40);
  const visible = [...tree.keys()].filter(canSee);
  const index = indexFor(db, profile, visible, media);
  const get = db.prepare("SELECT payload FROM notes WHERE id=?");
  const results: (Pick<RecordView, "id" | "title" | "revision" | "updatedAt" | "createdAt" | "treeOrder"> & {
    snippet: string;
    score: number;
    url: string;
  })[] = [];
  for (const id of visible) {
    const node = tree.get(id)!;
    if (query && root) {
      let parent: string | null | undefined = id;
      // canSee already proved this path acyclic.
      while (parent && parent !== root) parent = tree.get(parent)?.parentId ?? tree.get(parent)?.taskSourceId;
      if (parent !== root) continue;
    }
    const parentId = node.parentId ?? node.taskSourceId;
    if (call.name === "list_notes" && (parentId && canSee(parentId) ? parentId : undefined) !== root) continue;
    let row = index.rows.get(id);
    if (!row || row.revision !== node.revision) {
      if (row) {
        index.size -= estimatedSize(row);
        index.rows.delete(id);
      }
      const note = JSON.parse(String(get.get(id)!.payload)) as Note;
      if (note.deletedAt || inTrash(note)) continue;
      row = build(note, read(note));
      const size = estimatedSize(row);
      if (index.size + size <= cap) {
        index.rows.set(id, row);
        index.size += size;
      }
    }
    const date = row.updatedAt.slice(0, 10);
    if (
      (query?.since && date < query.since) ||
      (query?.until && date > query.until) ||
      (query?.kind && !row.kinds[query.kind])
    )
      continue;
    if (call.name === "backlinks" && (id === call.args.id || !row.related.has(call.args.id))) continue;
    const { heading, content } = row;
    if (!terms.every((q) => heading.includes(q) || content.includes(q))) continue;
    const start = Math.max(0, Math.min(row.body.length - 180, content.indexOf(terms[0] ?? "") - 65));
    results.push({
      id,
      title: row.title,
      url: origin + "/notes/" + id,
      revision: row.revision,
      updatedAt: row.updatedAt,
      createdAt: row.createdAt,
      treeOrder: row.treeOrder,
      snippet: row.body.slice(start, start + 235),
      score: terms.filter((t) => heading.includes(t)).length,
    });
  }
  results.sort(
    call.name === "list_notes"
      ? compareTree
      : (a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id),
  );
  return {
    data: {
      results: results.slice(offset, offset + limit).map(({ score, createdAt, treeOrder, ...row }) => row),
      next: results.length > offset + limit ? offset + limit : null,
    },
  };
}

import type { DatabaseSync } from "node:sqlite";
import type { AgentProfile, Mode, ScopeNode } from "../../../../packages/app/src/agents";
import { compareTree } from "../../../../packages/app/src/note-order";
import { normalize, termsFor } from "../../../../packages/app/src/library";
import { inTrash } from "../../../../packages/app/src/trash";
import type { Note } from "./notes";
import type { Invocation } from "./agent-tools";
import { projectNote } from "./agent-text";

type RecordView = {
  id: string;
  node: ScopeNode;
  media: Mode;
  references: Map<string, boolean>;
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
// Keep enough projected text for a large personal library. Bound the total
// number of projections across accounts, even when SQLite handles stay open.
const cap = 24 * 1024 * 1024;
const maxAccounts = 2;
type Index = { key: string; rows: Map<string, RecordView>; size: number };
const cache = new Map<DatabaseSync, Index>();

/** One bounded, disposable projection per recently used account. */
function indexFor(db: DatabaseSync, p: AgentProfile) {
  const key = p.id + ":" + p.version;
  const prior = cache.get(db);
  const index = prior?.key === key ? prior : { key, rows: new Map<string, RecordView>(), size: 0 };
  cache.delete(db);
  if (cache.size >= maxAccounts) cache.delete(cache.keys().next().value!);
  cache.set(db, index);
  return index;
}
const estimatedSize = (row: RecordView) =>
  2 * (row.content.length + row.heading.length + row.body.length + row.title.length) +
  128 * (row.references.size + row.related.size) +
  1024;
// The tree index replaces a node on every update and after a rollback.
// Inherited media access and the visibility of referenced notes may change
// independently of this node. Recheck both before reusing any projected text.
function matches(row: RecordView, node: ScopeNode, media: Mode, visible: Set<string>) {
  if (row.node !== node || row.media !== media) return false;
  for (const [id, allowed] of row.references) if (visible.has(id) !== allowed) return false;
  return true;
}
function build(note: Note, node: ScopeNode, media: Mode, visible: Set<string>): RecordView {
  const references = new Map<string, boolean>();
  const view = projectNote(
    note,
    (id) => {
      const allowed = visible.has(id);
      references.set(id, allowed);
      return allowed;
    },
    media,
  );
  const attrs = note.content.attrs ?? {};
  const fields = view.properties.map((f) => f.name + " " + f.value).join(" ");
  const related = new Set(view.links);
  if (view.parentId) related.add(view.parentId);
  for (const f of view.properties) if (f.kind === "note" && typeof f.value === "string") related.add(f.value);
  const body = view.text.replace(/\s+/g, " ").trim();
  return {
    id: note.id,
    node,
    media,
    references,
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
  call: Search,
  root: string | undefined,
  origin: string,
) {
  const query = call.name === "search" ? call.args : null;
  const terms = termsFor(query?.query ?? "");
  const offset = call.args.offset ?? 0;
  const limit = query?.limit ?? (query ? 15 : 40);
  const visible = new Set([...tree.keys()].filter(canSee));
  const index = indexFor(db, profile);
  for (const [id, row] of index.rows) {
    if (visible.has(id) && matches(row, tree.get(id)!, media(id), visible)) continue;
    index.size -= estimatedSize(row);
    index.rows.delete(id);
  }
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
    if (!row) {
      const note = JSON.parse(String(get.get(id)!.payload)) as Note;
      if (note.deletedAt || inTrash(note)) continue;
      row = build(note, node, media(id), visible);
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

import type { DatabaseSync } from "node:sqlite";
import type { Note } from "../../../../packages/app/src/model";
import type { AgentProfile, ScopeNode } from "../../../../packages/app/src/agents";
import { defaultIdentity, type VoidIdentity, rights, widened } from "../../../../packages/app/src/agents";
import { noteParentId, dailyNoteDate } from "../../../../packages/app/src/daily";

export function voidIdentity(store: { db: DatabaseSync }): VoidIdentity {
  const row = store.db.prepare("SELECT payload FROM agent_settings WHERE key='void' AND version=0").get();
  return row ? JSON.parse(String(row.payload)) : defaultIdentity;
}

/** Keep these tables in the notebook so moves, access checks, undo history
 * and committed writes have one transaction and one backup boundary. */
export function initializeAgents(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_profiles(
      id TEXT PRIMARY KEY, version INTEGER NOT NULL, payload TEXT NOT NULL, used_by TEXT);
    CREATE TABLE IF NOT EXISTS agent_settings(
      key TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(key,version));
    CREATE TABLE IF NOT EXISTS agent_owners(note TEXT PRIMARY KEY, profile TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_blocks(
      profile TEXT NOT NULL, note TEXT NOT NULL, baseline TEXT NOT NULL, PRIMARY KEY(profile,note));
    CREATE TABLE IF NOT EXISTS agent_devices(
      id TEXT PRIMARY KEY, session TEXT NOT NULL, payload TEXT NOT NULL, seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_runtimes(
      id TEXT PRIMARY KEY, payload TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_views(
      thread TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_threads(
      id TEXT PRIMARY KEY, profile TEXT NOT NULL, version INTEGER NOT NULL, status TEXT NOT NULL,
      updated INTEGER NOT NULL, payload TEXT NOT NULL, lease TEXT, expires INTEGER, seen INTEGER);
    CREATE INDEX IF NOT EXISTS agent_threads_recent ON agent_threads(updated DESC);
    CREATE INDEX IF NOT EXISTS agent_threads_profile ON agent_threads(profile, status);
    CREATE TABLE IF NOT EXISTS agent_events(
      id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, time INTEGER NOT NULL,
      payload TEXT NOT NULL, status TEXT, operation TEXT, device TEXT, claim TEXT, expires INTEGER);
    CREATE INDEX IF NOT EXISTS agent_events_thread ON agent_events(thread, id);
    CREATE INDEX IF NOT EXISTS agent_events_device ON agent_events(device,status);
    CREATE INDEX IF NOT EXISTS agent_events_pending ON agent_events(status,expires);
    CREATE INDEX IF NOT EXISTS agent_events_edits ON agent_events(id) WHERE json_extract(payload,'$.undo') IS NOT NULL;
    CREATE TABLE IF NOT EXISTS agent_turns(
      id TEXT PRIMARY KEY, thread TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_tickets(
      id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL UNIQUE,
      fingerprint TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, release TEXT);
    CREATE TABLE IF NOT EXISTS agent_calls(
      issuer TEXT NOT NULL, key TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(issuer,key));
    CREATE TABLE IF NOT EXISTS agent_edits(
      note TEXT NOT NULL, revision INTEGER NOT NULL, profile TEXT NOT NULL, name TEXT NOT NULL,
      fingerprint TEXT NOT NULL, PRIMARY KEY(note,revision));
    CREATE INDEX IF NOT EXISTS agent_edits_history ON agent_edits(note,fingerprint);
  `);
}

export function scopeNode(n: Note): ScopeNode {
  // Retain a dangling edge as a boundary. Never promote an orphan to a root.
  return {
    id: n.id,
    parentId: n.content.attrs?.parentId === n.id ? n.id : noteParentId(n),
    taskSourceId: n.content.attrs?.taskSourceId,
    dailyDate: dailyNoteDate(n),
  };
}
type TreeIndex = {
  token: string;
  tree: Map<string, ScopeNode>;
  children: Map<string, Set<string>>;
};
const trees = new WeakMap<DatabaseSync, TreeIndex>();
const columns = `SELECT id,json_extract(payload,'$.revision') revision,json_extract(payload,'$.content.attrs.parentId') parentId,
    json_extract(payload,'$.content.attrs.taskSourceId') taskSourceId,
    json_extract(payload,'$.content.attrs.dailyDate') dailyDate,
    (json_extract(payload,'$.deletedAt') IS NULL AND json_extract(payload,'$.content.attrs.trashedAt') IS NULL) live
    FROM notes`;
// Reuse sync's transactional change log. An expired marker, restored database
// or rolled-back write invalidates the cursor, even if a sequence is reused.
function notebookTree(db: DatabaseSync) {
  const token = String(db.prepare("SELECT token FROM note_changes ORDER BY seq DESC LIMIT 1").get()?.token);
  const cache = trees.get(db);
  if (cache && token === cache.token) return cache;
  const marker = cache && db.prepare("SELECT seq FROM note_changes WHERE token=?").get(cache.token);
  const tree = marker && cache ? cache.tree : new Map<string, ScopeNode>();
  const children = marker && cache ? cache.children : new Map<string, Set<string>>();
  const rows = marker
    ? db.prepare(columns + " WHERE id IN (SELECT note_id FROM note_changes WHERE seq>?)").iterate(marker.seq)
    : db.prepare(columns).iterate();
  // Never reuse a partially refreshed index if reading the database fails.
  trees.delete(db);
  for (const row of rows) {
    const node = row as unknown as ScopeNode;
    const old = tree.get(node.id);
    for (const link of [old?.parentId, old?.taskSourceId]) {
      if (!link) continue;
      const set = children.get(link);
      set?.delete(node.id);
      if (set?.size === 0) children.delete(link);
    }
    if (!row.live) {
      tree.delete(node.id);
      continue;
    }
    tree.set(node.id, node);
    for (const link of [node.parentId, node.taskSourceId]) {
      if (!link) continue;
      const set = children.get(link) ?? new Set<string>();
      set.add(node.id);
      children.set(link, set);
    }
  }
  const index = { token, tree, children };
  trees.set(db, index);
  return index;
}
export function scopeTree(db: DatabaseSync, profile?: string) {
  const tree = new Map(notebookTree(db).tree);
  if (profile)
    for (const block of db.prepare("SELECT note FROM agent_blocks WHERE profile=?").iterate(profile)) {
      tree.delete(String(block.note));
    }
  return tree;
}
export function agents(db: DatabaseSync): AgentProfile[] {
  return db
    .prepare("SELECT payload FROM agent_profiles ORDER BY rowid")
    .all()
    .map((row) => JSON.parse(String(row.payload)));
}
const live = (n: Note | null) => !!n && !n.deletedAt && !n.content.attrs?.trashedAt;

/** Older/offline editors must still be able to synchronize. If a move would
 * grant an agent access, hold that access until an owner explicitly allows it.
 * A new page inherits its branch, but can't unhide pre-existing orphans. */
export function protectMoves(db: DatabaseSync, old: Note | null, next: Note) {
  if (
    old &&
    live(old) === live(next) &&
    old.content.attrs?.parentId === next.content.attrs?.parentId &&
    old.content.attrs?.taskSourceId === next.content.attrs?.taskSourceId &&
    old.content.attrs?.dailyDate === next.content.attrs?.dailyDate
  )
    return;
  const profiles = agents(db)
    .filter((p) => p.rules.length)
    .map((p) => ({ ...p, enabled: true, expires: null }));
  if (!profiles.length) return;
  const { tree: before, children } = notebookTree(db);
  // A new leaf inherits its scope. Only an existing child waiting for its
  // parent or task source can gain access as the result of an insertion.
  if (!old && !children.has(next.id)) return;
  const after = new Map(before);
  if (live(next)) after.set(next.id, scopeNode(next));
  else after.delete(next.id);
  const affected = new Set([next.id]);
  for (const id of affected) for (const child of children.get(id) ?? []) affected.add(child);
  for (const profile of profiles) {
    for (const id of affected) {
      if (!old && id === next.id) continue;
      const previous = rights(profile, before, id);
      const current = rights(profile, after, id);
      const block = db
        .prepare("SELECT baseline FROM agent_blocks WHERE profile=? AND note=?")
        .get(profile.id, id);
      const baseline = block ? JSON.parse(String(block.baseline)) : previous;
      if (widened(baseline, current)) {
        db.prepare("INSERT OR IGNORE INTO agent_blocks VALUES(?,?,?)").run(
          profile.id,
          id,
          JSON.stringify(baseline),
        );
      } else if (block) {
        db.prepare("DELETE FROM agent_blocks WHERE profile=? AND note=?").run(profile.id, id);
      }
    }
  }
}

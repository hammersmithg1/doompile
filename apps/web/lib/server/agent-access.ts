import type { DatabaseSync } from "node:sqlite";
import type { Note } from "../../../../packages/app/src/model";
import type { AgentProfile, ScopeNode } from "../../../../packages/app/src/agents";
import { rights, widened } from "../../../../packages/app/src/agents";
import { noteParentId, dailyNoteDate } from "../../../../packages/app/src/daily";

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
const trees = new WeakMap<DatabaseSync, { token: string; tree: Map<string, ScopeNode> }>();
function notebookTree(db: DatabaseSync) {
  const token = String(db.prepare("SELECT token FROM note_changes ORDER BY seq DESC LIMIT 1").get()?.token);
  const cache = trees.get(db);
  if (cache && token === cache.token) return cache.tree;
  const tree = new Map<string, ScopeNode>();
  for (const row of db
    .prepare(
      `SELECT id,json_extract(payload,'$.revision') revision,json_extract(payload,'$.content.attrs.parentId') parentId,
    json_extract(payload,'$.content.attrs.taskSourceId') taskSourceId,
    json_extract(payload,'$.content.attrs.dailyDate') dailyDate FROM notes
    WHERE json_extract(payload,'$.deletedAt') IS NULL AND json_extract(payload,'$.content.attrs.trashedAt') IS NULL`,
    )
    .iterate()) {
    tree.set(String(row.id), row as unknown as ScopeNode);
  }
  trees.set(db, { token, tree });
  return tree;
}
export function scopeTree(db: DatabaseSync, profile?: string) {
  const tree = new Map(notebookTree(db));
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
  const before = scopeTree(db);
  const after = new Map(before);
  if (live(next)) after.set(next.id, scopeNode(next));
  else after.delete(next.id);
  const children = new Map<string, string[]>();
  for (const item of before.values())
    for (const parent of [item.parentId, item.taskSourceId]) {
      if (!parent) continue;
      const list = children.get(parent) ?? [];
      list.push(item.id);
      children.set(parent, list);
    }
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

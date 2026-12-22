import type { NoteSummary } from "./types";

export type NoteDrop = { targetId: string; position: "before" | "after" | "inside" } | { position: "root" };
export type MoveNote = (id: string, drop: NoteDrop) => boolean;
type Entry = Pick<NoteSummary, "id" | "parentId" | "createdAt" | "treeOrder">;

export function treeOrder(entry: Entry): number {
  if (typeof entry.treeOrder === "number" && Number.isFinite(entry.treeOrder)) return entry.treeOrder;
  // Editing or pinning a note affects Recents, never its place in the tree.
  return entry.createdAt ? -Date.parse(entry.createdAt) : 0;
}

export function compareTree(a: Entry, b: Entry) {
  return treeOrder(a) - treeOrder(b) ||
    (a.createdAt && b.createdAt ? a.id.localeCompare(b.id) : 0);
}

/** Work from the live tree. A stale target or a cycle must leave every note
 * unchanged. Root includes orphans so deleting a parent never hides its notes. */
export function planMove(items: Entry[], id: string, drop: NoteDrop) {
  const index = new Map(items.map(item => [item.id, item]));
  const source = index.get(id);
  const target = drop.position === "root" ? undefined : index.get(drop.targetId);
  if (!source || (drop.position !== "root" && (!target || target.id === id))) return null;
  const parent = (entry?: Entry) => entry?.parentId && index.has(entry.parentId) ? entry.parentId : null;
  const parentId = drop.position === "inside" ? target!.id : parent(target);
  const seen = new Set([id]);
  for (let ancestor = parentId; ancestor; ancestor = parent(index.get(ancestor))) {
    if (seen.has(ancestor)) return null;
    seen.add(ancestor);
  }
  const peers = items.filter(item => parent(item) === parentId).sort(compareTree);
  const current = peers.findIndex(item => item.id === id);
  if (current >= 0) peers.splice(current, 1);
  const at = drop.position === "root" || drop.position === "inside"
    ? 0
    : peers.findIndex(item => item === target) + (drop.position === "after" ? 1 : 0);
  if (at === current && (source.parentId ?? null) === parentId) return [];
  const left = at > 0 ? treeOrder(peers[at - 1]) : null;
  const right = at < peers.length ? treeOrder(peers[at]) : null;
  const order = left === null ? (right ?? treeOrder(source)) - 1
    : right === null ? left + 1 : left + (right - left) / 2;
  if (Number.isFinite(order) && (left === null || left < order) && (right === null || order < right))
    return [{ id, parentId, treeOrder: order }];
  // Tied timestamps or exhausted precision. Re-space only this sibling group.
  peers.splice(at, 0, source);
  const base = Math.max(-Number.MAX_SAFE_INTEGER / 2, Math.min(0, treeOrder(peers[0])));
  return peers.map((peer, i) => ({ id: peer.id, parentId, treeOrder: base + i * 1024 }));
}

import test from "node:test";
import assert from "node:assert/strict";
import { emptyTrail, previousDirectory, previousDocument, visitDocument } from "../src/navigation";

test("back closes file search before leaving the directory or trash", () => {
  const root = { folder: null, trash: false, search: false };
  const top = { ...root, folder: "photos" };
  const leaf = { ...root, folder: "winter" };
  const trash = { ...root, trash: true };
  const items = [{ id: "photos", parentId: null }, { id: "winter", parentId: "photos" }];
  assert.equal(previousDirectory(root, items), undefined);
  assert.deepEqual(previousDirectory({ ...leaf, search: true }, items), leaf);
  assert.deepEqual(previousDirectory(leaf, items), top);
  assert.deepEqual(previousDirectory(top, items), root);
  assert.deepEqual(previousDirectory({ ...trash, search: true }, items), trash);
  assert.deepEqual(previousDirectory(trash, items), root);
  assert.deepEqual(previousDirectory(leaf, [items[1]]), root);
  assert.deepEqual(previousDirectory(leaf, [{ ...items[0], trashedAt: "today" }, items[1]]), root);
  assert.deepEqual(previousDirectory(leaf, []), root);
});

test("return one document at a time, keeping a single step per destination", () => {
  const notes = [{ id: "board" }, { id: "ticket" }, { id: "person" }];
  const first = visitDocument(emptyTrail, "board", false);
  const ticket = visitDocument(first, "ticket", false);
  const person = visitDocument(ticket, "person", false);
  assert.equal(visitDocument(person, "person", false), person);
  assert.equal(previousDocument(person, notes), notes[1]);
  assert.deepEqual(visitDocument(person, "ticket", false), ticket);
  assert.deepEqual(visitDocument(person, "board", false), first);
  assert.equal(previousDocument(first, notes), undefined);
  assert.deepEqual(visitDocument(first, undefined, false), emptyTrail);
});

test("return to live search after following a match and skip removed predecessors", () => {
  const results = visitDocument(emptyTrail, undefined, true);
  assert.equal(visitDocument(results, undefined, true), results);
  const match = visitDocument(results, "match", false);
  const related = visitDocument(match, "related", false);
  const latest = visitDocument(related, "latest", false);
  const notes = [{ id: "match" }, { id: "latest" }];
  assert.equal(previousDocument(latest, notes), notes[0]);
  assert.equal(previousDocument(latest, []), undefined);
  assert.deepEqual(visitDocument(latest, "match", false), match);
  assert.equal(match.search, true);
  assert.deepEqual(visitDocument(match, undefined, true), results);
  assert.deepEqual(visitDocument(results, undefined, false), emptyTrail);
  assert.deepEqual(visitDocument(latest, undefined, false), emptyTrail);
});

test("a direct open from a section has no hidden source document or search", () => {
  const direct = visitDocument(emptyTrail, "note", false);
  assert.equal(previousDocument(direct, [{ id: "note" }]), undefined);
  assert.equal(direct.search, false);
  const closed = visitDocument(direct, undefined, false);
  assert.equal(visitDocument(closed, undefined, false), closed);
  assert.equal(previousDocument(visitDocument(closed, "other", false), [{ id: "note" }]), undefined);
});

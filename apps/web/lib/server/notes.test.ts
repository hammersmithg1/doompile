import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testEnvironment } from "./test-accounts";
import { notes, parseNote } from "./notes";
import { GET as list } from "../../app/api/v2/notes/route";
import { GET as get, PUT as put } from "../../app/api/v2/notes/[id]/route";

const origin = "https://notes.example.test";
function draft() {
  return { id: randomUUID(), title: "Первая заметка", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Текст заметки", marks: [{ type: "bold" }] }] }] }, preview: "", updatedAt: new Date().toISOString(), deletedAt: null };
}
function request(token: string, note: { id: string } & Record<string, unknown>, revision: number) {
  return new Request(`${origin}/api/v2/notes/${note.id}`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ note, baseRevision: revision }) });
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });

test("CRUD isolates accounts, rejects stale writes, retries safely and propagates deletion", async () => {
  const fixture = testEnvironment(), alice = fixture.account("alice"), bob = fixture.account("bob"), note = draft();
  try {
    assert.equal((await list(new Request(`${origin}/api/v2/notes`))).status, 401);
    const created = await put(request(alice.token, note, 0), context(note.id));
    assert.equal(created.status, 200);
    assert.equal((await created.json()).note.revision, 1);
    assert.equal(notes(alice.user.id).get(note.id)?.preview, "Текст заметки");
    const duplicate = await put(request(alice.token, note, 0), context(note.id));
    assert.equal((await duplicate.json()).note.revision, 1);
    assert.equal((await get(new Request(`${origin}/api/v2/notes/${note.id}`, { headers: { Authorization: `Bearer ${bob.token}` } }), context(note.id))).status, 404);
    assert.deepEqual((await (await list(new Request(`${origin}/api/v2/notes`, { headers: { Authorization: `Bearer ${bob.token}` } }))).json()).notes, []);
    const edited = { ...note, title: "Изменено" };
    const conflict = await put(request(alice.token, edited, 0), context(note.id));
    assert.equal(conflict.status, 409);
    assert.equal((await conflict.json()).current.title, note.title);
    assert.equal((await put(request(alice.token, edited, 1), context(note.id))).status, 200);
    const removed = { ...edited, deletedAt: new Date().toISOString() };
    assert.equal((await put(request(alice.token, removed, 2), context(note.id))).status, 200);
    assert.equal((await get(new Request(`${origin}/api/v2/notes/${note.id}`, { headers: { Authorization: `Bearer ${alice.token}` } }), context(note.id))).status, 404);
    assert.ok((await (await list(new Request(`${origin}/api/v2/notes`, { headers: { Authorization: `Bearer ${alice.token}` } }))).json()).notes[0].deletedAt);
    assert.equal((await put(request(alice.token, edited, 2), context(note.id))).status, 409);
  } finally { fixture.cleanup(); }
});

test("validation rejects unsafe links, oversized titles, malformed trees and inconsistent IDs", () => {
  const note = draft();
  assert.throws(() => parseNote({ ...note, title: "x".repeat(501) }, note.id));
  assert.throws(() => parseNote(note, randomUUID()));
  assert.throws(() => parseNote({ ...note, content: { type: "script" } }, note.id));
  assert.throws(() => parseNote({ ...note, content: { type: "doc", content: [{ type: "text", text: "bad", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] }] } }, note.id));
  let deep: unknown = { type: "paragraph" };
  for (let i = 0; i < 50; i++) deep = { type: "blockquote", content: [deep] };
  assert.throws(() => parseNote({ ...note, content: { type: "doc", content: [deep] } }, note.id));
});

test("streamed request limits and browser origin binding protect writes", async () => {
  const fixture = testEnvironment(), account = fixture.account("limits"), note = draft();
  try {
    const oversized = new Request(`${origin}/api/v2/notes/${note.id}`, { method: "PUT", headers: { Authorization: `Bearer ${account.token}` }, body: JSON.stringify({ note: { ...note, title: "x".repeat(2 * 1024 * 1024) }, baseRevision: 0 }) });
    assert.equal((await put(oversized, context(note.id))).status, 413);
    const wrongAccount = request(account.token, note, 0);
    wrongAccount.headers.set("X-Doompile-User-ID", randomUUID());
    assert.equal((await put(wrongAccount, context(note.id))).status, 401);
  } finally { fixture.cleanup(); }
});

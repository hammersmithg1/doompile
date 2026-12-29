import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { testEnvironment } from "./test-accounts";
import { notes, parseNote } from "./notes";
import { GET as list } from "../../app/api/v2/notes/route";
import { GET as get, PUT as put } from "../../app/api/v2/notes/[id]/route";
import { POST as append } from "../../app/api/v2/notes/[id]/activity/route";
import { PUT as uploadFile } from "../../app/api/v2/media/[id]/route";
import { GET as history } from "../../app/api/v2/notes/[id]/history/route";
import { GET as version, PUT as archive } from "../../app/api/v2/notes/[id]/history/[version]/route";
import { dailyNoteId, dailyTasks, emptyDailyDocument } from "../../../../packages/app/src/daily";
import { documentText, noteApiVersion } from "../../../../packages/app/src/model";
import { contactDraft } from "../../../../packages/app/src/person-model";
import { pageDocument } from "../../../../packages/app/src/task-pages";

const origin = "https://notes.example.test";
function draft() {
  return { id: randomUUID(), title: "Первая заметка", content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Текст заметки", marks: [{ type: "bold" }] }] }] }, preview: "", updatedAt: new Date().toISOString(), deletedAt: null };
}
function request(token: string, note: { id: string } & Record<string, unknown>, revision: number) {
  return new Request(`${origin}/api/v2/notes/${note.id}`, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ note, baseRevision: revision }) });
}
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const lines = (...values: string[]) => ({ type: "doc", content: values.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })) });
const time = (second: number) => `2026-11-27T12:00:${String(second).padStart(2, "0")}.000Z`;
const authorized = (token: string, path: string) => new Request(`${origin}${path}`, { headers: { Authorization: `Bearer ${token}` } });

test("validate agenda and task metadata while accepting notes without a schedule", () => {
  const page = draft();
  const attrs = { eventDate: "2026-12-01", eventMinutes: 45, eventTime: "10:00", repeat: "weekly" };
  const doc = (metadata: Record<string, unknown>) => parseNote({
    ...page, content: { ...page.content, attrs: metadata },
  }, page.id);
  doc({});
  doc(attrs);
  doc({ ...attrs, exceptDates: "2026-12-08,2026-12-15" });
  for (const diff of [
    {eventDate: "2026-02-29"}, {eventTime: "24:27"}, {eventMinutes: -3}, {repeat: "hourly"},
    {exceptDates: "tomorrow"}, {repeatUntil: "2026-11-02"}, {importKey:randomUUID()}, {seriesId:page.id},
  ]) assert.throws(() => doc({ ...attrs, ...diff }));
  const task = (dueDate: string, priority: unknown) => parseNote({ ...page, content: { type:"doc",
    content:[{type:"taskList",content:[{type:"taskItem",attrs:{dueDate,priority},content:page.content.content}]}] } }, page.id);
  task("",false);
  task("2026-12-15",true);
  assert.throws(() => task("2026-04-31",true));
  assert.throws(() => task("","1"));
});

test("two devices entering details in the first empty task paragraph keep both bodies through the API", async () => {
  const fixture = testEnvironment(), account = fixture.account("shared-task");
  try {
    for (const reversed of [false, true]) {
      const id = randomUUID();
      const page = pageDocument("Билеты", {
        taskOnly: true, taskSourceId: randomUUID(), taskSourceItem: id, taskStatus: "doing",
      });
      const base = { ...draft(), id, content: page, updatedAt: time(0) };
      const send = async (second: number, text: string) => {
        const content = structuredClone(page);
        content.content![1] = lines(text).content[0];
        if (second === 1) content.attrs!.taskStatus = "todo";
        if (second === 2) {
          content.attrs!.taskDeadline = "2026-12-01";
          content.content![0].attrs!.indent = 0;
        }
        const note = { ...base, content, updatedAt: time(second) };
        // After the first local edit the queue supplies the empty template as baseNote.
        const req = new Request(`${origin}/api/v2/notes/${id}`, {
          method: "PUT", headers: { Authorization: `Bearer ${account.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ note, baseRevision: 0, baseNote: base }),
        });
        const response = await put(req, context(id));
        assert.equal(response.status, 200);
        return (await response.json()).note;
      };
      const order: [number, string][] = [[1, "Поезд"], [2, "Паром"]];
      if (reversed) order.reverse();
      await send(...order[0]);
      const merged = await send(...order[1]);
      assert.equal(documentText(merged.content), "Билеты\nПоезд\nПаром");
      assert.equal(merged.content.attrs.taskStatus, "todo");
      assert.equal(merged.content.attrs.taskDeadline, "2026-12-01");
      for (const change of order) assert.deepEqual(await send(...change), merged);
    }
  } finally { fixture.cleanup(); }
});

test("offline branches merge from their common revision, archive the loser and replay a lost response idempotently", async () => {
  const fixture = testEnvironment(), account = fixture.account("merge");
  try {
    for (const reversed of [false, true]) {
      const original = { ...draft(), content: lines("Один", "Два", "Три"), updatedAt: time(0) };
      await put(request(account.token, original, 0), context(original.id));
      const earlier = { ...original, content: lines("Ранняя спорная строка", "Правка второго абзаца", "Три"), updatedAt: time(1) };
      const later = { ...original, content: lines("Поздняя спорная строка", "Два", "Три"), updatedAt: time(9) };
      const order = reversed ? [later, earlier] : [earlier, later];
      for (const incoming of order) assert.equal((await put(request(account.token, incoming, 1), context(original.id))).status, 200);
      const saved = notes(account.user.id).get(original.id)!;
      assert.equal(documentText(saved.content), "Поздняя спорная строка\nПравка второго абзаца\nТри");
      assert.equal(saved.revision, 3);
      const archiveBeforeRetry = notes(account.user.id).history(original.id);
      for (const incoming of order) {
        const response = await put(request(account.token, incoming, 1), context(original.id));
        assert.deepEqual((await response.json()).note, saved);
      }
      assert.deepEqual(notes(account.user.id).history(original.id), archiveBeforeRetry);
      assert.equal(notes(account.user.id).list().filter(note => note.id === original.id).length, 1);
      const archived = archiveBeforeRetry.versions.map(summary => notes(account.user.id).version(original.id, summary.id));
      assert.ok(archived.some(version => documentText(version.note.content).includes("Ранняя спорная строка")));
      assert.ok(archived.some(version => documentText(version.note.content) === documentText(saved.content)));
      assert.ok(archived.some(version => version.kind === "merge"));
    }
  } finally { fixture.cleanup(); }
});

test("causal edits with the same timestamp can return to an earlier value without being mistaken for retries", async () => {
  const fixture = testEnvironment(), account = fixture.account("coarse-clock");
  const original = { ...draft(), updatedAt: time(0) };
  try {
    await put(request(account.token, original, 0), context(original.id));
    const a = { ...original, title: "Вариант A", updatedAt: time(20) };
    const b = { ...original, title: "Вариант B", updatedAt: time(20) };
    await put(request(account.token, a, 1), context(original.id));
    await put(request(account.token, b, 2), context(original.id));
    const returned = (await (await put(request(account.token, a, 3), context(original.id))).json()).note;
    assert.equal(returned.title, a.title);
    assert.equal(returned.revision, 4);
    const retry = (await (await put(request(account.token, a, 1), context(original.id))).json()).note;
    assert.equal(retry.revision, 4);
    assert.ok(notes(account.user.id).history(original.id).versions.some(version => version.title === b.title));
  } finally { fixture.cleanup(); }
});

test("history is private, paginated, append-only and restoring creates another revision", async () => {
  const fixture = testEnvironment(), alice = fixture.account("history"), bob = fixture.account("other-history"), original = draft();
  const path = `/api/v2/notes/${original.id}/history`;
  try {
    const store = notes(alice.user.id);
    let saved = store.save(parseNote({ ...original, updatedAt: time(0) }, original.id), 0).note;
    for (let second = 1; second <= 25; second++) saved = store.save(parseNote({ ...saved, title: `Изменение ${second}`, updatedAt: time(second) }, saved.id), saved.revision).note;
    assert.equal((await history(authorized(bob.token, path), context(saved.id))).status, 404);
    assert.equal((await history(new Request(`${origin}${path}`), context(saved.id))).status, 401);
    const first = await (await history(authorized(alice.token, path), context(saved.id))).json();
    assert.equal(first.versions.length, 20);
    assert.ok(first.before);
    const second = await (await history(authorized(alice.token, `${path}?before=${first.before}`), context(saved.id))).json();
    assert.equal(second.versions.length, 6);
    assert.equal(second.before, null);
    assert.equal(new Set([...first.versions, ...second.versions].map(item => item.id)).size, 26);
    const id = second.versions.at(-1).id;
    const versionContext = { params: Promise.resolve({ id: saved.id, version: id }) };
    assert.equal((await version(authorized(bob.token, `${path}/${id}`), versionContext)).status, 404);
    const previous = (await (await version(authorized(alice.token, `${path}/${id}`), versionContext)).json()).version;
    assert.equal(previous.note.title, original.title);
    const restored = await put(request(alice.token, { ...previous.note, updatedAt: time(30) }, saved.revision), context(saved.id));
    assert.equal((await restored.json()).note.revision, 27);
    assert.equal(store.history(saved.id).versions[0].title, original.title);
    assert.equal(store.version(saved.id, id).note.title, original.title);
    const offline = { ...original, title: "Вариант из вкладки", updatedAt: time(2) };
    const offlineID = randomUUID();
    const archived = await archive(new Request(`${origin}${path}/${offlineID}`, { method: "PUT", headers: { Authorization: `Bearer ${alice.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ note: offline }) }), { params: Promise.resolve({ id: saved.id, version: offlineID }) });
    assert.equal(archived.status, 200);
    assert.equal((await archived.json()).version.note.title, offline.title);
    assert.equal(store.get(saved.id)?.title, original.title, "archiving a branch cannot replace the active note");
    assert.equal(store.version(saved.id, offlineID).note.title, offline.title);
    assert.equal((await history(authorized(alice.token, `${path}?before=NaN`), context(saved.id))).status, 400);
  } finally { fixture.cleanup(); }
});

test("history acknowledges a large app upload without echoing the snapshot, including retries", async () => {
  const fixture = testEnvironment(), alice = fixture.account("alice"), bob = fixture.account("bob");
  try {
    const original = draft();
    const { id } = original;
    assert.equal((await put(request(alice.token, original, 0), context(id))).status, 200);
    const text = "Собрать чемодан. ".repeat(3000);
    const snapshot = { ...original, content: lines(text) };
    const versionID = randomUUID();
    const path = `/api/v2/notes/${id}/history/${versionID}`;
    const params = { params: Promise.resolve({ id, version: versionID }) };
    const upload = (accountId: string) => archive(new Request(origin + path, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${alice.token}`,
        "Content-Type": "application/json",
        "X-Doompile-User-ID": accountId,
        "X-Doompile-API-Version": noteApiVersion,
      },
      body: JSON.stringify({ note: snapshot }),
    }), params);
    assert.equal((await upload(bob.user.id)).status, 401);
    assert.equal((await version(authorized(alice.token, path), params)).status, 404);
    for (let attempt = 0; attempt < 2; attempt++) {
      const ack = await upload(alice.user.id);
      assert.equal(ack.status, 204);
      assert.equal(ack.body, null);
    }
    const saved = await version(authorized(alice.token, path), params);
    assert.equal((await saved.json()).version.note.content.content[0].content[0].text, text);
    const store = notes(alice.user.id);
    assert.equal(store.history(id).versions.length, 2);
    assert.equal(store.get(id)?.revision, 1);
    assert.equal((await version(authorized(bob.token, path), params)).status, 404);
  } finally { fixture.cleanup(); }
});

test("CRUD isolates accounts, accepts stale writes without a copy, retries safely and propagates deletion", async () => {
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
    const edited = { ...note, title: "Изменено", updatedAt: new Date(Date.parse(note.updatedAt) + 1000).toISOString() };
    const conflict = await put(request(alice.token, edited, 0), context(note.id));
    assert.equal(conflict.status, 200);
    assert.equal((await conflict.json()).note.title, edited.title);
    assert.equal((await put(request(alice.token, edited, 1), context(note.id))).status, 200);
    const removed = { ...edited, deletedAt: new Date(Date.parse(edited.updatedAt) + 1000).toISOString(), updatedAt: new Date(Date.parse(edited.updatedAt) + 1000).toISOString() };
    assert.equal((await put(request(alice.token, removed, 2), context(note.id))).status, 200);
    assert.equal((await get(new Request(`${origin}/api/v2/notes/${note.id}`, { headers: { Authorization: `Bearer ${alice.token}` } }), context(note.id))).status, 404);
    assert.ok((await (await list(new Request(`${origin}/api/v2/notes`, { headers: { Authorization: `Bearer ${alice.token}` } }))).json()).notes[0].deletedAt);
    assert.equal((await put(request(alice.token, edited, 2), context(note.id))).status, 200);
    assert.ok(notes(alice.user.id).get(note.id)?.deletedAt, "retrying an already applied edit cannot resurrect a deleted note");
    assert.equal(notes(alice.user.id).list().length, 1);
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

test("meeting and audio blocks preserve editable notes while rejecting malformed recording references", () => {
  const note = draft(), id = randomUUID(), startedAt = "2026-11-29T10:00:00.000Z";
  const meeting = { type: "meeting", attrs: { id, title: "Обсуждение", startedAt, audioId: id, durationMs: 90_000, status: "interrupted", captureId: null, capturedAt: null, indent: 0 }, content: [{ type: "paragraph", content: [{ type: "text", text: "Записал вручную" }] }] };
  const voice = { type: "audio", attrs: { id: randomUUID(), audioId: id, startedAt, durationMs: 5000, captureId: randomUUID(), capturedAt: startedAt } };
  const link = { type: "meetingLink", attrs: { noteId: note.id, title: "Обсуждение", startedAt, durationMs: 90_000, captureId: randomUUID(), capturedAt: startedAt } };
  const content = { type: "doc", attrs: { editorVersion: 2 }, content: [meeting, voice, link] };
  const parsed = parseNote({ ...note, content }, note.id);
  assert.equal(parsed.title, "Обсуждение");
  assert.ok(parsed.preview.includes("Записал вручную"));
  assert.deepEqual(parsed.content, content);
  for (const attrs of [
    { ...meeting.attrs, audioId: "file:///private/audio.m4a" },
    { ...meeting.attrs, durationMs: -1 },
    { ...meeting.attrs, startedAt: "today" },
    { ...meeting.attrs, status: "recording" },
  ]) assert.throws(() => parseNote({ ...note, content: { type: "doc", content: [{ ...meeting, attrs }] } }, note.id));
  assert.throws(() => parseNote({ ...note, content: { type: "doc", content: [{ ...meeting, content: [{ type: "text", text: "not a block" }] }] } }, note.id));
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

test("changes return the latest revision per modified note, including tombstones, with safe cursor fallback", async () => {
  const fixture = testEnvironment(), alice = fixture.account("changes-alice"), bob = fixture.account("changes-bob");
  try {
    const read = async (after = "", token = alice.token) =>
      (await list(authorized(token,"/api/v2/notes?after=" + after))).json();
    const before = await read();
    assert.match(before.cursor,/^[0-9a-f]{32}$/);
    const first = draft(), second = draft();
    await put(request(alice.token,first,0),context(first.id));
    await put(request(alice.token,second,0),context(second.id));
    const both = await read(before.cursor);
    assert.equal(both.notes.length,2);
    assert.deepEqual(await read(both.cursor),{cursor:both.cursor,notes:[]});
    const edit = {...first,title:"Изменено"};
    await put(request(alice.token,edit,1),context(first.id));
    await put(request(alice.token,{...edit,deletedAt:new Date().toISOString()},2),context(first.id));
    const result = await read(both.cursor);
    assert.equal(result.notes.length,1);
    assert.equal(result.notes[0].revision,3);
    assert.ok(result.notes[0].deletedAt);
    const foreign = await read(result.cursor,bob.token);
    assert.deepEqual(foreign.notes,[]);
    assert.equal((await read(foreign.cursor)).notes.length,2);
    assert.equal((await read("expired")).notes.length,2);
    assert.deepEqual(await read(result.cursor),{cursor:result.cursor,notes:[]});
  } finally { fixture.cleanup(); }
});


test("2.3 fields are bounded, root-only and protected from older editing clients", async () => {
  const fixture = testEnvironment(), account = fixture.account("fields");
  try {
    const device = (message: Request, version: string) => {
      message.headers.set("X-Doompile-User-ID", account.user.id);
      message.headers.set("X-Doompile-API-Version", version);
      return message;
    };
    const plain = draft(), field = { id: randomUUID(), kind: "note", name: "Исполнитель", value: randomUUID() };
    const withFields = (properties: unknown) => ({ ...plain, content: { ...plain.content, attrs: { properties } } });
    for (const invalid of [field, [field, field], ["x"], [{ ...field, value: plain.id }], [{ ...field, extra: true }],
      [{ ...field, kind: "date", value: "2026-02-29" }], [{ ...field, kind: "number", value: "3" }],
      [{ ...field, kind: "checkbox", value: 1 }], [{ ...field, name: " " }], [{ ...field, kind: "unknown" }],
      [{ ...field, kind: "text", value: "x".repeat(1001) }]])
      assert.throws(() => parseNote(withFields(invalid), plain.id));
    assert.throws(() => parseNote({ ...plain, content: { type: "doc", content: [
      { type: "paragraph", attrs: { properties: [field] } },
    ] } }, plain.id));
    const write = (value: ReturnType<typeof draft>, revision: number, version: string) =>
      put(device(request(account.token, value, revision), version), context(plain.id));
    const read = (version: string) => list(device(authorized(account.token, "/api/v2/notes"), version));
    assert.equal((await write(withFields([field]), 0, noteApiVersion)).status, 200);
    assert.equal((await read(noteApiVersion)).status, 200);
    for (const client of ["2.1", "2.2"]) {
      assert.equal((await read(client)).status, 426);
      assert.equal((await write(plain, 1, client)).status, 426);
    }
    assert.deepEqual(notes(account.user.id).get(plain.id)?.content.attrs?.properties, [field]);
    assert.equal((await write(plain, 1, noteApiVersion)).status, 200);
    assert.equal((await read("2.2")).status, 200);
  } finally { fixture.cleanup(); }
});

test("a person is a note with optional root boolean and portable mention links", async () => {
  const fixture = testEnvironment(), account = fixture.account("people");
  try {
    const plain = draft();
    const link = { type: "link", attrs: { title: "Упоминание", href: origin + "/notes/" + randomUUID() } };
    const person = { ...plain, content: { type: "doc", attrs: { person: true }, content: [
      { type: "paragraph", content: [{ type: "text", text: "@Имя", marks: [link] }] },
    ] } };
    assert.deepEqual(parseNote(person, plain.id).content, person.content);
    for (const invalid of ["true", 1, null, { contactId: randomUUID() }]) {
      assert.throws(() => parseNote({ ...person, content: { ...person.content, attrs: { person: invalid } } }, plain.id));
    }
    assert.throws(() => parseNote({ ...person, content: { type: "doc", content: [
      { type: "paragraph", attrs: { person: true } },
    ] } }, plain.id));
    function device(message: Request, version: string) {
      message.headers.set("X-Doompile-User-ID", account.user.id);
      message.headers.set("X-Doompile-API-Version", version);
      return message;
    }
    assert.equal((await put(device(request(account.token, person, 0), noteApiVersion), context(plain.id))).status, 200);
    assert.equal((await list(device(authorized(account.token, "/api/v2/notes"), "2.2"))).status, 426);
    assert.equal((await put(device(request(account.token, plain, 1), "2.2"), context(plain.id))).status, 426);
    assert.deepEqual(notes(account.user.id).get(plain.id)?.content, person.content);
  } finally { fixture.cleanup(); }
});

test("A checklist archive round-trips with its item and cannot be restored as a plain page by a 2.3 editor", async () => {
  const fixture = testEnvironment(), account = fixture.account("checklist");
  try {
    function device(message: Request, version: string) {
      message.headers.set("X-Doompile-User-ID", account.user.id);
      message.headers.set("X-Doompile-API-Version", version);
      return message;
    }
    const note = draft();
    const id = note.id;
    const original = pageDocument("Задача", { taskSourceId: randomUUID(), taskSourceItem: id, taskOnly: true });
    const attrs = { ...original.attrs, trashKind: "checklist", trashTaskPath: "2.0", trashedAt: time(1),
      trashTaskParent: "doc", trashTaskEmpty: false, trashTaskKept: false, trashTaskAnchor: null, trashTaskAfter: true };
    const item = { type: "taskItem", attrs: { taskId: id }, content: lines("Задача").content };
    const archive = { ...note, content: { ...original, attrs, content: [
      ...original.content!, { type: "taskList", content: [item] },
    ] } };
    assert.throws(() => parseNote({ ...note, content: { ...original, attrs } }, id));
    for (const patch of [{ trashTaskPath: "oops" }, { trashTaskPath: "2.900000" },
      { taskSourceItem: randomUUID() }, { trashTaskAnchor: "oops" }, { trashTaskParent: 0 }]) {
      assert.throws(() => parseNote({ ...note, content: { ...archive.content, attrs: { ...attrs, ...patch } } }, id));
    }
    const plain = { ...note, content: original };
    assert.equal((await put(device(request(account.token, plain, 0), "2.3"), context(id))).status, 200);
    assert.equal((await put(device(request(account.token, archive, 1), noteApiVersion), context(id))).status, 200);
    assert.equal((await list(device(authorized(account.token, "/api/v2/notes"), "2.3"))).status, 426);
    assert.equal((await put(device(request(account.token, plain, 2), "2.3"), context(id))).status, 426);
    assert.deepEqual(notes(account.user.id).get(id)?.content, archive.content);
    assert.equal((await put(device(request(account.token, plain, 2), noteApiVersion), context(id))).status, 200);
    assert.equal((await list(device(authorized(account.token, "/api/v2/notes"), "2.3"))).status, 200);
  } finally { fixture.cleanup(); }
});

test("2.1 clients keep their existing documents but cannot erase task or trash metadata", async () => {
  const fixture = testEnvironment(), account = fixture.account("properties");
  try {
    const device = (message: Request, version: string) => {
      message.headers.set("X-Doompile-User-ID", account.user.id);
      message.headers.set("X-Doompile-API-Version", version);
      return message;
    };
    for (const attrs of [
      { taskStatus: "doing", taskDeadline: "2026-12-24", taskUrl: "https://example.org/a" },
      { trashedAt: time(1), trashKind: "note" },
    ]) {
      const plain = draft(), item = { ...plain, content: { ...plain.content, attrs } };
      assert.equal((await put(device(request(account.token, item, 0), "2.2"), context(item.id))).status, 200);
      assert.equal((await put(device(request(account.token, plain, 1), "2.1"), context(item.id))).status, 426);
      const read = (version: string) => list(device(authorized(account.token, "/api/v2/notes"), version));
      assert.equal((await read("2.1")).status, 426);
      assert.equal((await read("2.2")).status, 200);
      assert.deepEqual(notes(account.user.id).get(item.id)?.content.attrs, attrs);
    }
    const note = draft();
    for (const attrs of [
      { taskStatus: "unknown" }, { taskDeadline: "2026-02-29" }, { taskPinned: 1 },
      { taskUrl: "javascript:alert(1)" }, { taskSourceId: note.id, taskSourceItem: randomUUID() },
      { taskSourceId: randomUUID() }, { trashDay: "not-a-day" }, { trashedAt: true },
    ]) assert.throws(() => parseNote({ ...note, content: { ...note.content, attrs } }, note.id));
  } finally { fixture.cleanup(); }
});

test("old editors can sync plain text but cannot open or overwrite new document features", async () => {
  const fixture = testEnvironment(), account = fixture.account("compatibility");
  try {
    const device = (message: Request, current = false) => {
      message.headers.set("X-Doompile-User-ID", account.user.id);
      if (current) message.headers.set("X-Doompile-API-Version", "2.1");
      return message;
    };
    const plain = draft();
    assert.equal((await put(device(request(account.token, plain, 0)), context(plain.id))).status, 200);
    const read = (current = false) => list(device(authorized(account.token, "/api/v2/notes"), current));
    assert.equal((await read()).status, 200);
    for (const content of [
      { type: "doc", content: [{ type: "photo", attrs: { photoId: randomUUID() } }] },
      { type: "doc", content: [{ type: "noteLink", attrs: { noteId: randomUUID(), title: "Заметка", startedAt: time(0), durationMs: 0 } }] },
      { ...plain.content, attrs: { eventDate: "2026-12-01", eventMinutes: 45, eventTime: "10:00", repeat: "weekly" } },
      ...[{ priority: true }, { dueDate: "" }, { taskId: randomUUID() }].map(attrs => ({
        type: "doc", content: [{ type: "taskList", content: [{ type: "taskItem", attrs, content: plain.content.content }] }],
      })),
    ]) {
      const item = { ...draft(), content };
      const stored = await put(device(request(account.token, item, 0), true), context(item.id));
      assert.equal(stored.status, 200);
      const old = await get(device(authorized(account.token, "/api/v2/notes/" + item.id)), context(item.id));
      assert.equal(old.status, 426);
      const stripped = device(request(account.token, { ...item, content: plain.content }, 1));
      assert.equal((await put(stripped, context(item.id))).status, 426);
      assert.deepEqual(notes(account.user.id).get(item.id)?.content, item.content);
      assert.equal((await read()).status, 426);
      assert.equal((await read(true)).status, 200);
    }
    const edit = device(request(account.token, { ...plain, content: lines("Ещё один абзац") }, 1));
    assert.equal((await put(edit, context(plain.id))).status, 200);
  } finally { fixture.cleanup(); }
});

test("opening a task offline never erases another device's unsynced text on first upload or retry", async () => {
  const fixture = testEnvironment();
  try {
    for (const reversed of [true, false]) {
      const account = fixture.account("offline-task-" + reversed);
      const initial = { ...draft(), title: "Забрать ключи", updatedAt: time(2) };
      const attrs = { taskSourceId: randomUUID(), taskSourceItem: initial.id, taskOnly: true };
      const empty = { ...initial, content: pageDocument(initial.title, attrs) };
      const edited = { ...initial, updatedAt: time(1), content: pageDocument(initial.title, attrs) };
      edited.content.content![1] = lines("У консьержа").content[0];
      const uploads = reversed ? [empty, edited] : [edited, empty];
      for (const note of [...uploads, ...uploads]) {
        const response = await put(request(account.token, note, 0), context(initial.id));
        assert.equal(response.status, 200);
      }
      const stored = notes(account.user.id).get(initial.id)!;
      assert.equal(documentText(stored.content), "Забрать ключи\nУ консьержа");
      assert.equal(stored.content.attrs?.taskSourceItem, initial.id);
    }
  } finally { fixture.cleanup(); }
});

test("reimporting offline leaves edits and deletions on another device intact", async()=>{
  const fixture=testEnvironment(),account=fixture.account("reimport");
  try{
    const original=draft();
    const imported={...original,content:{...lines("Из архива"),attrs:{editorVersion:2,importKey:original.id}}};
    const save=async(n:typeof imported,baseRevision:number)=>(await (await put(request(account.token,n,baseRevision),context(n.id))).json()).note;
    const a=await save(imported,0);
    const b=await save({...a,content:{...lines("Свежая правка"),attrs:a.content.attrs},updatedAt:time(5)},a.revision);
    assert.deepEqual(await save({...imported,updatedAt:time(8)},0),b);
    const c=await save({...b,deletedAt:time(9),updatedAt:time(9)},b.revision);
    assert.deepEqual(await save({...imported,updatedAt:time(11)},0),c);
  }finally{fixture.cleanup();}
});


test("daily tasks created offline converge in either request order and retries never duplicate them", async () => {
  const fixture = testEnvironment();
  try {
    for (const reversed of [true, false]) {
      const account = fixture.account("quick-tasks-" + reversed), date = "2026-11-28";
      const day = { ...draft(), id: dailyNoteId(date), title: "" };
      const task = (text: string, tick: number, taskId: string = randomUUID()) => ({
        ...day, updatedAt: time(tick), content: {
          ...emptyDailyDocument(date),
          content: [{ type: "taskList", attrs: { dailyTasks: true }, content: [
            { type: "taskItem", attrs: { taskId, checked: false }, content: lines(text).content }
          ] }, { type: "paragraph" }],
        },
      });
      const incoming = [task("Подготовить вопросы", 2), task("Подтвердить время", 3)];
      if (reversed) incoming.reverse();
      for (const note of [...incoming, ...incoming]) {
        const response = await put(request(account.token, note, 0), context(day.id));
        assert.equal(response.status, 200);
      }
      const saved = notes(account.user.id).get(day.id)!;
      assert.deepEqual(dailyTasks(saved).map(item => item.text), ["Подготовить вопросы", "Подтвердить время"]);
      assert.equal(saved.revision, 2);
      const invalid = task("Ошибка", 4, "bad-id");
      assert.throws(() => parseNote(invalid, day.id));
    }
  } finally { fixture.cleanup(); }
});

test("2.5 task, activity and attachment data is validated and protected against older edits", async () => {
  const fixture = testEnvironment(), account = fixture.account("activity");
  try {
    const device = (message: Request, version: string) => {
      message.headers.set("X-Doompile-User-ID", account.user.id);
      message.headers.set("X-Doompile-API-Version", version);
      return message;
    };
    const file = { fileId: randomUUID(), name: "Результат.txt", size: 13 };
    const entry = { id: randomUUID(), at: time(1), kind: "result", author: "agent", name: "Помощник", text: "Готово", files: [file] };
    const note = draft();
    const activity = (value: unknown) => ({ ...note, content: pageDocument("Протокол", { activity: value }) });
    for (const invalid of [[entry, entry], [null], [{ ...entry, author: "unknown" }],
      [{ ...entry, files: [{ ...file, name: "../file" }] }], [{ ...entry, text: "", files: [] }]])
      assert.throws(() => parseNote(activity(invalid), note.id));
    const blocks = [{ type: "attachment", attrs: file }, { type: "taskList", attrs: { board: true }, content: [
      { type: "taskItem", attrs: { taskId: randomUUID() }, content: lines("Отчёт").content },
    ] }, { type: "taskList", content: [
      { type: "taskItem", attrs: { checkOnly: true }, content: lines("Строка").content },
    ] }];
    for (const invalid of [{ ...file, size: -1 }, { ...file, name: "a/b" }, { ...file, data: "bytes" }])
      assert.throws(() => parseNote({ ...note, content: { type: "doc", content: [{ type: "attachment", attrs: invalid }] } }, note.id));
    for (const content of [activity([entry]).content, ...blocks.map(block => ({ type: "doc", content: [block] }))]) {
      const plain = draft(), ctx = context(plain.id);
      assert.equal((await put(device(request(account.token, plain, 0), "2.4"), ctx)).status, 200);
      assert.equal((await put(device(request(account.token, { ...plain, content }, 1), noteApiVersion), ctx)).status, 200);
      assert.equal((await put(device(request(account.token, plain, 2), "2.4"), ctx)).status, 426);
      assert.deepEqual(notes(account.user.id).get(plain.id)?.content, content);
    }
  } finally { fixture.cleanup(); }
});

test("An authorized client appends a result once, preserving body edits and isolating uploaded files", async () => {
  const fixture = testEnvironment(), user = fixture.account("timeline"), other = fixture.account("other");
  const task = { ...draft(), content: pageDocument("Протокол") };
  const ctx = context(task.id);
  const post = (body: object, token = user.token, id = task.id) => append(new Request(origin + "/api/v2/notes/" + id + "/activity", {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(body),
  }), context(id));
  const result = { id: randomUUID(), kind: "result", text: "Готов анализ", name: "Исследователь" };
  try {
    assert.equal((await put(request(user.token, task, 0), ctx)).status, 200);
    const store = notes(user.user.id);
    const plain = draft();
    assert.equal((await put(request(user.token, plain, 0), context(plain.id))).status, 200);
    assert.equal((await post(result, user.token, plain.id)).status, 404);
    assert.equal((await post(result, other.token)).status, 404);
    assert.equal((await post(result, "no-session")).status, 401);
    assert.equal((await post({ ...result, author: "me" })).status, 400);
    assert.equal((await post({ ...result, kind: "status" })).status, 400);
    const file = { fileId: randomUUID(), name: "Расчёт.csv" };
    const upload = (token: string) => uploadFile(new Request(origin + "/api/v2/media/" + file.fileId, {
      method: "PUT", headers: { "Content-Type": "application/octet-stream", Authorization: "Bearer " + token }, body: "1,23\n",
    }), context(file.fileId));
    assert.equal((await upload(other.token)).status, 200);
    const input = { ...result, files: [file] };
    assert.equal((await post(input)).status, 404);
    assert.equal((await upload(user.token)).status, 200);
    assert.equal((await post({ ...input, files: [{ ...file, name: "../a" }] })).status, 400);
    assert.equal((await post({ ...input, files: [file, file] })).status, 400);
    const before = store.get(task.id)!;
    assert.equal(before.revision, 1);
    const response = await post(input);
    assert.equal(response.status, 201);
    const first = (await response.json()).entry;
    assert.equal(first.author, "agent");
    assert.equal(first.files[0].size, 5);
    assert.equal((await post(input)).status, 200);
    assert.equal((await post({ ...input, text: "Другое" })).status, 409);
    assert.equal(store.get(task.id)!.revision, 2);
    const modified = { ...task, content: { ...task.content, content: [
      task.content.content![0], { type: "paragraph", content: [{ type: "text", text: "Рабочий черновик" }] },
    ] } };
    assert.equal((await put(request(user.token, modified, before.revision), ctx)).status, 200);
    const updated = store.get(task.id)!;
    assert.deepEqual(updated.content.content, modified.content.content);
    assert.deepEqual(updated.content.attrs?.activity, [first]);
    assert.throws(() => store.save(parseNote(before, task.id), 1, undefined, false, { exact: true }));
    assert.equal(store.get(task.id)?.revision, updated.revision);
    assert.equal((await post({ ...result, id: randomUUID(), kind: "comment", text: "Обновлён отчёт" })).status, 201);
    assert.equal(store.get(task.id)!.content.attrs!.activity.length, 2);
    const source = draft();
    const card = randomUUID();
    const check = randomUUID();
    const initial = { ...source, content: { type: "doc", attrs: { editorVersion: 2 }, content: [
      ...lines("Спринт").content!,
      { type: "taskList", attrs: { board: true }, content: [
        { type: "taskItem", attrs: { taskId: card, inProgress: true }, content: lines("Отчёт").content },
      ] },
      { type: "taskList", content: [
        { type: "taskItem", attrs: { taskId: check, checkOnly: true }, content: lines("Бумага").content },
      ] },
    ] } };
    assert.equal((await put(request(user.token, initial, 0), context(source.id))).status, 200);
    const inline = { ...result, sourceId: source.id };
    assert.equal((await post(inline, user.token, check)).status, 404);
    assert.equal((await post(inline, user.token, task.id)).status, 404);
    assert.equal((await post(inline, other.token, card)).status, 404);
    assert.equal((await post(inline, user.token, card)).status, 201);
    assert.equal((await post(inline, user.token, card)).status, 200);
    assert.equal(store.get(card)!.content.attrs!.taskSourceId, source.id);
    assert.equal(store.get(card)!.content.attrs!.taskStatus, "doing");
    assert.equal(store.get(card)!.title, "Отчёт");
    assert.equal(store.get(card)!.content.attrs!.activity.length, 1);
    assert.equal(store.get(source.id)!.revision, 1);
    assert.throws(() => store.save(parseNote(initial, source.id), 1, undefined, false,
      { exact: true, source: { id: task.id, revision: 1 } }));
  } finally { fixture.cleanup(); }
});

test("contact imports are insert-only on replay and a retired person's link survives a full sync", async () => {
  const fixture = testEnvironment(), account = fixture.account("contacts");
  try {
    const source = draft();
    const target = draft();
    const person = { ...contactDraft(source.id, "Лена")!, updatedAt: time(0) };
    const saved = await put(request(account.token, person, 0), context(source.id));
    assert.equal(saved.status, 200);
    const retired = { ...source, title: "", deletedAt: time(2), content: {
      type: "doc", attrs: { personMergedInto: target.id }, content: [{ type: "paragraph" }],
    } };
    assert.equal((await put(request(account.token, retired, 1), context(source.id))).status, 200);
    const retry = await put(request(account.token, { ...person, updatedAt: time(7) }, 0), context(source.id));
    assert.equal(retry.status, 200);
    assert.deepEqual((await retry.json()).note.content, retired.content);
    const rename = { ...contactDraft(source.id, "Елена", person)!, updatedAt: time(8) };
    const stale = await put(request(account.token, rename, 1), context(source.id));
    assert.equal(stale.status, 200);
    assert.deepEqual((await stale.json()).note.content, retired.content);
    const sync = await list(authorized(account.token, "/api/v2/notes"));
    const [note] = (await sync.json()).notes;
    assert.equal(note.deletedAt, retired.deletedAt);
    assert.equal(note.content.attrs.personMergedInto, target.id);
    for (const bad of [false, null, source.id, "bad", [target.id]]) {
      assert.throws(() => parseNote({ ...retired, content: { ...retired.content, attrs: { personMergedInto: bad } } }, source.id));
    }
    assert.throws(() => parseNote({ ...retired, deletedAt: null }, source.id));
    assert.throws(() => parseNote({ ...person, content: { ...person.content, attrs: { contactTitle: "local-contact" } } }, source.id));
  } finally { fixture.cleanup(); }
});

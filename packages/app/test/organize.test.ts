import { test } from "node:test";
import assert from "node:assert/strict";
import { NotesRepository } from "../src/repository";
import { dailyNoteDate, noteParentId } from "../src/daily";
import { library, noteTree, sourcePath, taskParents, taskSearchHit } from "../src/library";
import { uuid, type Storage, type Note } from "../src/model";
import { noteTarget, noteURL, parseNoteURL } from "../src/note-link";
import { planMove, compareTree } from "../src/note-order";
import { noteDocument } from "../../editor/src/content";
import { editorBody } from "../src/properties";

async function isolated() {
  const values = new Map<string, string>();
  const storage: Storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
  };
  const load = async () => {
    const repo = new NotesRepository(storage, "account");
    await repo.load();
    return repo;
  };
  return { repo: await load(), load };
}

function entries(repo: NotesRepository) {
  return noteTree(repo.getSnapshot().notes.map(note => ({
    ...note, parentId: noteParentId(note), treeOrder: note.content.attrs?.treeOrder, dailyDate: dailyNoteDate(note),
  })), new Set()).entries.map(entry => [entry.note.id, entry.depth]);
}

test("Tree moves persist across text edits, reloads and nesting without losing children or touching Daily", async () => {
  const { repo, load } = await isolated();
  const a = repo.create(), b = repo.create(), c = repo.create(), d = repo.create(b);
  const day = repo.ensureDaily("2030-05-15");
  assert.equal(repo.moveNote(c, { position: "root" }), true);
  assert.equal(repo.moveNote(a, { position: "after", targetId: c }), true);
  assert.deepEqual(entries(repo), [[c, 0], [a, 0], [b, 0], [d, 1]]);
  assert.equal(repo.moveNote(b, { position: "inside", targetId: a }), true);
  assert.deepEqual(entries(repo), [[c, 0], [a, 0], [b, 1], [d, 2]]);
  const snapshot = repo.getSnapshot().notes;
  for (const targetId of [a, b, d, day, uuid()]) {
    assert.equal(repo.moveNote(a, { position: "inside", targetId }), false);
  }
  assert.equal(repo.moveNote(day, { position: "root" }), false);
  assert.equal(repo.moveNote(a, { position: "before", targetId: d }), false);
  assert.equal(repo.getSnapshot().notes, snapshot);
  const changed = snapshot.find(n => n.id === b)!;
  repo.update(b, { content: { ...editorBody(noteDocument(changed)), content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Обновление" }] },
  ] } });
  repo.updateNoteMetadata(a, { favorite: true });
  await repo.flush();
  const next = await load();
  assert.deepEqual(entries(next), [[c, 0], [a, 0], [b, 1], [d, 2]]);
  assert.equal(next.getSnapshot().notes.find(n => n.id === b)!.title, "Обновление");
  assert.equal(next.moveNote(d, { position: "before", targetId: b }), true);
  assert.deepEqual(entries(next), [[c, 0], [a, 0], [d, 1], [b, 1]]);
  assert.equal(next.moveNote(b, { position: "root" }), true);
  assert.deepEqual(entries(next), [[b, 0], [c, 0], [a, 0], [d, 1]]);
  await next.flush();
});

test("Even tied ranks stay strictly ordered after repeated insertions into the same gap", () => {
  let items = Array.from({ length: 95 }, (_, i) => ({ id: String(i), parentId: null as string | null, treeOrder: 1 }));
  for (let i = 2; i < items.length; i++) {
    const edits = planMove(items, String(i), { targetId: "1", position: "before" })!;
    const index = new Map(edits.map(row => [row.id, row]));
    items = items.map(item => index.get(item.id) ?? item).sort(compareTree);
    assert.equal(items[i - 1].id, String(i));
    assert.equal(items[i].id, "1");
    assert.equal(items.length, 95);
    assert.equal(new Set(items.map(item => item.treeOrder)).size, items.length);
  }
});

test("A task can be filtered or found by a higher project, including after a tree move", async () => {
  const { repo } = await isolated();
  const work = repo.createFromDraft("2030-05-15", "Работа");
  const north = repo.createFromDraft("2030-05-15", "Север");
  assert.ok(repo.moveNote(north, { position: "inside", targetId: work }));
  const id = repo.createTask("Согласовать", {}, north);
  const notes = () => new Map(repo.getSnapshot().notes.map(note => [note.id, note]));
  const task = library(repo.getSnapshot().notes).tasks.find(row => row.noteId === id)!;
  const find = () => taskSearchHit(task, ["работа", "север"], undefined, notes().get(id), notes());
  assert.deepEqual(taskParents(task, notes()).map(n => n.id), [north, work]);
  assert.equal(find(), task);
  const cyclic = notes();
  const top = cyclic.get(work)!;
  cyclic.set(work, { ...top, content: { ...top.content, attrs: { ...top.content.attrs, parentId: north } } });
  assert.deepEqual(taskParents(task, cyclic).map(n => n.id), [north, work]);
  assert.ok(repo.moveNote(north, { position: "root" }));
  assert.deepEqual(taskParents(task, notes()).map(n => n.id), [north]);
  assert.equal(find(), undefined);
});

test("A board move persists on both the note and its checkbox, stale cards cannot overwrite it", async () => {
  const { repo, load } = await isolated();
  const id = repo.create();
  repo.update(id, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "План" }] },
    { type: "taskList", content: [
      { type: "taskItem", attrs: { checked: false, taskId: uuid() }, content: [
        { type: "paragraph", content: [{ type: "text", text: "Действие" }] },
      ] },
    ] },
  ] } });
  const task = () => library(repo.getSnapshot().notes).tasks[0];
  const page = repo.openTask(task());
  const first = task();
  assert.ok(page);
  assert.equal(repo.patchTask(first, { status: "doing" }), true);
  assert.equal(task().status, "doing");
  assert.equal(repo.patchTask(first, { status: "done" }), false);
  assert.equal(repo.patchTask(task(), { status: "done" }), true);
  await repo.flush();
  const notes = (await load()).getSnapshot().notes;
  assert.equal(notes.find(n => n.id === page)?.content.attrs?.taskStatus, "done");
  assert.equal(library(notes).tasks.length, 1);
  assert.equal(library(notes).tasks[0].checked, true);
});

test("Deleting one task archives only its checkbox and rich page, including across restart", async () => {
  const { repo, load } = await isolated();
  const day = "2030-05-15";
  repo.addDailyTask(day, "Первое");
  repo.addDailyTask(day, "Запуск", { pinned: true });
  repo.addDailyTask(day, "Третье");
  const notes = () => repo.getSnapshot().notes;
  const row = () => library(notes()).tasks.find(task => task.text === "Запуск")!;
  const dayId = row().noteId;
  const page = repo.openTask(row());
  const taskPage = () => notes().find(note => note.id === page)!;
  const source = () => notes().find(note => note.id === dayId)!;
  const original = source().content;
  const selection = notes();
  repo.update(page, { content: { ...taskPage().content, content: [taskPage().content.content![0],
    { type: "paragraph", content: [{ type: "text", text: "Ссылка на договор" }] },
  ] } });
  const rich = taskPage().content;
  assert.equal(repo.trashChecklistItem(row(), selection), "", "the rich page changed under the menu");
  assert.ok(taskPage());
  assert.equal(repo.trashChecklistItem(row(), notes()), page);
  assert.equal(taskPage(), undefined);
  assert.equal(repo.getSnapshot().trash.length, 1);
  assert.deepEqual(library(notes()).tasks.map(item => item.text), ["Первое", "Третье"]);
  assert.equal(source().content.attrs?.trashedAt, undefined);
  await repo.flush();
  const next = await load();
  assert.equal(next.restoreTrash(page), true);
  assert.equal(next.restoreTrash(page), false);
  const restored = next.getSnapshot().notes;
  assert.deepEqual(restored.find(note => note.id === dayId)?.content, original);
  assert.deepEqual(restored.find(note => note.id === page)?.content, rich);
  const tasks = library(restored).tasks;
  assert.deepEqual(tasks.map(t => t.text), ["Первое", "Запуск", "Третье"]);
  assert.equal(tasks[1].pageId, page);
  assert.equal(tasks[1].pinned, true);
});

test("Legacy formatted checklist items survive removal, and child tasks stay actionable", async () => {
  const { repo } = await isolated();
  const source = repo.create();
  const notes = () => repo.getSnapshot().notes;
  const tasks = () => library(notes()).tasks;
  const doc = () => notes().find(note => note.id === source)!.content;
  const line = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const title = { type: "paragraph", content: [{ type: "text", text: "Купить", marks: [{ type: "bold" }] }] };
  repo.update(source, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    line("Список"), { type: "taskList", content: [
      { type: "taskItem", content: [title, { type: "taskList", content: [
        { type: "taskItem", content: [line("Билеты")] },
      ] }] },
    ] }, line("Адрес"),
  ] } });
  const row = tasks()[0];
  const id = repo.trashChecklistItem(row, notes());
  assert.ok(id);
  assert.deepEqual(doc().content, [line("Список"), line("Адрес")]);
  assert.deepEqual(tasks().map(t => t.text), ["Билеты"]);
  assert.ok(repo.patchTask(tasks()[0], { checked: true }));
  assert.equal(repo.restoreTrash(id), true);
  assert.equal(tasks().length, 2);
  assert.ok(tasks().find(t => t.text === "Билеты")?.checked);
  assert.deepEqual(doc().content![1].content![0].content![0], title);
  const child = tasks().find(t => t.text === "Билеты")!;
  const nested = repo.trashChecklistItem(child, notes());
  assert.ok(nested);
  assert.deepEqual(tasks().map(t => t.text), ["Купить"]);
  assert.ok(repo.restoreTrash(nested));
  assert.equal(tasks().find(t => t.text === "Билеты")?.path, child.path);
});

test("Delete and restore tolerate a newly populated day but refuse a stale source or duplicate checkbox", async () => {
  const { repo } = await isolated();
  const date = "2030-05-15";
  const notes = () => repo.getSnapshot().notes;
  const tasks = () => library(notes()).tasks;
  repo.addDailyTask(date, "Первое");
  const old = notes();
  const day = old[0].id;
  repo.addDailyTask(date, "Второе");
  assert.equal(repo.trashChecklistItem(tasks()[0], old), "");
  const first = repo.trashChecklistItem(tasks()[0], notes());
  const second = repo.trashChecklistItem(tasks()[0], notes());
  assert.ok(first && second);
  repo.addDailyTask(date, "Третье");
  assert.ok(repo.restoreTrash(second));
  assert.ok(repo.restoreTrash(first));
  const doc = notes().find(note => note.id === day)!.content;
  assert.equal(doc.content?.filter(block => block.attrs?.dailyTasks).length, 1);
  assert.deepEqual(tasks().map(t => t.text), ["Первое", "Второе", "Третье"]);
  assert.equal(repo.trashChecklistItem(tasks()[0], notes()), first);
  repo.update(day, { content: doc });
  assert.equal(repo.restoreTrash(first), false);
  assert.equal(repo.getSnapshot().trash.length, 1);
  assert.deepEqual(tasks().map(t => t.text), ["Первое", "Второе", "Третье"]);
});

test("Native links target a single meeting or person and web links stay on the configured origin", () => {
  const id = uuid(), meeting = uuid(), origin = "https://preview.invalid";
  assert.deepEqual(parseNoteURL(noteURL(id)), { id });
  assert.deepEqual(noteTarget(noteURL(id, meeting), origin), { id, meeting });
  assert.deepEqual(noteTarget(origin + "/notes/" + id, origin), { id });
  assert.equal(noteTarget("https://else.invalid/notes/" + id, origin), null);
  for (const value of ["", "  " + noteURL(id), noteURL(id) + "/more", noteURL(id, "bad"),
    noteURL(id, meeting) + "&other=" + id, noteURL(id) + "\n"]) assert.equal(parseNoteURL(value), null);
  const note = { id, content: { type: "doc", content: [
    { type: "paragraph" }, { type: "meeting", attrs: { id: meeting } },
  ] } } as Note;
  assert.deepEqual(sourcePath(note, { meetingId: meeting }), [1]);
  assert.equal(sourcePath(note, { meetingId: uuid() }), undefined);
});

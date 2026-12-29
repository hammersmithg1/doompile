import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { mentionAt, mentionChange } from "../../editor/src/mention";
import { mentionId, mentionTitle, noteAction } from "../../editor/src/note-context";
import { paragraph } from "../src/agenda";
import { ContactDirectory, canReadContacts, type ContactAccess, type ContactDriver } from "../src/contacts";
import { library, libraryOutline, searchNotes, taskSearchHit } from "../src/library";
import { mergeNotes } from "../src/merge";
import { documentText, uuid, type Storage } from "../src/model";
import { RemoteError } from "../src/network";
import { noteContext, noteRelations } from "../src/note-context";
import { assignedField, contactDraft, isPerson, personAliases, personMatches, uniqueFieldName } from "../src/person-model";
import { retiredPerson } from "../src/person-merge";
import { editorBody, noteProperties } from "../src/properties";
import { NotesRepository } from "../src/repository";

function memory() {
  const values = new Map<string, string>();
  const storage: Storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
  };
  return { values, storage };
}

async function fixture() {
  const { storage } = memory();
  const load = async () => {
    const repo = new NotesRepository(storage, "test");
    await repo.load();
    return repo;
  };
  const repo = await load();
  const notes = () => repo.getSnapshot().notes;
  const find = (id: string) => notes().find(n => n.id === id)!;
  const tasks = () => library(notes()).tasks;
  return { repo, notes, find, load, tasks };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

function phone(count = 2) {
  const people = Array.from({ length: count }, (_, i) => ({
    id: "local-contact-" + i, noteId: uuid(), name: i > 1 ? "Участник " + i : "Ольга",
    phones: ["+123456"], emails: ["olga@example.invalid"],
  }));
  let access: ContactAccess = "limited";
  const calls = { asks: 0, checks: 0, syncs: 0, lookups: 0 };
  const driver: ContactDriver = {
    async requestAccess() { calls.asks++; return access; },
    async authorization() { calls.checks++; return access; },
    async names() { calls.syncs++; return { access, items: people }; },
    async lookup(query, ids) {
      calls.lookups++;
      return { access, items: people.filter(c => !ids.length ? c.name.includes(query) : ids.includes(c.id)) };
    },
  };
  return { people, calls, driver, access: (value: ContactAccess) => { access = value; } };
}

test("sync is on by default but an old system grant is not permission to upload to a new account", async () => {
  const { storage, values } = memory();
  const { driver, calls, people, access } = phone(317);
  const repo = new NotesRepository(storage, "a");
  const directory = new ContactDirectory(repo, driver);
  await directory.load();
  assert.ok(directory.snapshot().enabled);
  assert.equal(canReadContacts(directory.snapshot()), false);
  assert.deepEqual(await directory.search("Ольга"), []);
  assert.deepEqual(calls, { asks: 0, checks: 1, syncs: 0, lookups: 0 });
  await directory.refresh(true);
  assert.equal(directory.snapshot().access, "limited");
  assert.ok(canReadContacts(directory.snapshot()));
  assert.equal(calls.syncs, 1);
  assert.equal(calls.lookups, 0);
  assert.equal(directory.snapshot().links.size, 317);
  const notes = repo.getSnapshot().notes;
  assert.equal(notes.filter(isPerson).length, 317);
  assert.equal(notes.filter(n => n.title === "Ольга").length, 2, "namesakes have different UUIDs");
  assert.equal(directory.snapshot().links.get(people[316].id), people[316].noteId);
  assert.ok(JSON.parse(values.get("a")!).pending.every((p: { bulk: boolean }) => p.bulk));
  assert.doesNotMatch(values.get("a")!, /local-contact-|\+123456|olga@example|phones|emails/);
  assert.doesNotMatch(values.get("doompile:prefs:contacts:a")!, /Ольга|olga|\+123456|phones|emails/);
  assert.equal((await directory.search("Ольга")).length, 2);
  await directory.refresh();
  assert.equal(notes, repo.getSnapshot().notes, "no-op sync must not create another write");
  const other = new ContactDirectory(new NotesRepository(storage, "b"), driver);
  await other.load();
  assert.equal(other.snapshot().links.size, 0);
  assert.equal(calls.syncs, 2, "the second account has not confirmed the shared OS grant");
  access("denied");
  await directory.refresh();
  assert.equal(canReadContacts(directory.snapshot()), false);
  assert.deepEqual(await directory.search("Ольга"), []);
  assert.equal(calls.syncs, 2);
  assert.equal(repo.getSnapshot().notes.length, 317);
  directory.setEnabled(false);
  await tick();
  access("authorized");
  const reopened = new ContactDirectory(new NotesRepository(storage, "a"), driver);
  await reopened.load();
  assert.equal(reopened.snapshot().enabled, false);
  assert.equal(calls.asks, 1);
  assert.equal(calls.syncs, 2);
});

test("automatic contact updates after relaunch preserve custom titles, aliases, bodies and removals", async () => {
  const { storage, values } = memory();
  const { driver, calls, people } = phone(6);
  const repo = new NotesRepository(storage, "book");
  const prefs = "doompile:prefs:contacts:book";
  values.set(prefs, "");
  const directory = new ContactDirectory(repo, driver);
  await directory.load();
  await directory.refresh(true);
  const [first, second, third, fourth, fifth, sixth] = people;
  const find = (id: string) => repo.getSnapshot().notes.find(n => n.id === id)!;
  assert.ok(repo.changeProperty(first.noteId, null, { id: uuid(), kind: "text", name: "Чат", value: "olly" }));
  const body = editorBody(find(first.noteId).content);
  repo.update(first.noteId, { content: { ...body, content: [body.content![0], paragraph("Не потерять")] } });
  const doc = structuredClone(editorBody(find(second.noteId).content));
  doc.content![0].content![0].text = "Моё имя";
  repo.update(second.noteId, { content: doc });
  assert.ok(repo.trashNote(third.noteId));
  assert.ok(repo.unmarkPerson(fourth.noteId));
  directory.unlink(fifth.noteId, fifth.id);
  repo.remove(sixth.noteId);
  await repo.flush();
  for (const [i, c] of people.entries()) c.name = "Обновление " + i;
  const next = new NotesRepository(storage, "book");
  const restarted = new ContactDirectory(next, driver);
  await restarted.load();
  assert.equal(calls.asks, 1);
  const loaded = (id: string) => next.getSnapshot().notes.find(n => n.id === id)!;
  assert.equal(loaded(first.noteId).title, first.name);
  assert.equal(loaded(first.noteId).preview, "Не потерять");
  assert.deepEqual(personAliases(loaded(first.noteId)), ["olly"]);
  assert.equal(loaded(second.noteId).title, "Моё имя");
  assert.equal(loaded(third.noteId), undefined);
  assert.equal(next.getSnapshot().trash.length, 1);
  assert.ok(!isPerson(loaded(fourth.noteId)));
  assert.equal(loaded(fifth.noteId).title, "Участник 4");
  assert.ok(!restarted.snapshot().links.has(fifth.id));
  assert.equal(loaded(sixth.noteId), undefined);
  people.length = 0;
  await restarted.refresh();
  assert.equal(next.getSnapshot().notes.length, 4, "a smaller address book never erases a personal note");
});

test("a stale phone rename respects manual actions on another device in either upload order", async () => {
  const { repo, find } = await fixture();
  const id = uuid();
  repo.syncContactNames(new Map([[id, "Лена"]]));
  const base = find(id);
  const automatic = { ...contactDraft(id, "Елена", base)!, updatedAt: "2099-01-01T00:00:00.000Z" };
  const mergeBoth = (note: typeof base) => {
    const result = mergeNotes(base, automatic, note);
    assert.deepEqual(result, mergeNotes(base, note, automatic));
    return result;
  };
  assert.ok(repo.changeProperty(id, null, { id: uuid(), name: "Чат", kind: "text", value: "helen" }));
  const doc = structuredClone(editorBody(find(id).content));
  doc.content![1] = paragraph("Записано на другом устройстве");
  repo.update(id, { content: doc });
  const combined = mergeBoth(find(id));
  assert.equal(combined.title, "Елена");
  assert.deepEqual(personAliases(combined), ["helen"]);
  assert.equal(combined.preview, "Записано на другом устройстве");
  const plain = { ...find(id), content: { ...find(id).content, attrs: { person: true } } };
  doc.content![0].content![0].text = "Моё имя";
  repo.update(id, { content: doc });
  const custom = find(id);
  assert.ok(repo.unmarkPerson(id));
  for (const note of [plain, custom, find(id), retiredPerson(base, uuid()), { ...base, deletedAt: base.updatedAt }])
    assert.deepEqual(mergeBoth(note), note);
  assert.deepEqual(mergeBoth(contactDraft(id, "Алёна", base)!), automatic);
});

test("legacy links and explicit opt-outs survive migration, transfers and account switches", async () => {
  const { storage, values } = memory();
  const { driver, people, calls } = phone(3);
  const repo = new NotesRepository(storage, "migrated");
  await repo.load();
  const id = uuid();
  assert.ok(repo.savePerson({ id, create: "Прежняя карточка" }));
  values.set("doompile:prefs:contacts:migrated", JSON.stringify({ enabled: true, links: people.slice(0, 2).map(c => [c.id, id]) }));
  values.set("doompile:prefs:contacts:off", JSON.stringify({ enabled: false, links: [] }));
  const off = new ContactDirectory(new NotesRepository(storage, "off"), driver);
  await off.load();
  await off.refresh();
  assert.equal(off.snapshot().enabled, false);
  assert.equal(calls.checks, 0);
  const directory = new ContactDirectory(repo, driver);
  await directory.load();
  assert.equal(calls.syncs, 0);
  await directory.refresh(true);
  assert.deepEqual(directory.snapshot().links, new Map(people.map((c, i) => [c.id, i < 2 ? id : c.noteId])));
  assert.equal(repo.getSnapshot().notes.length, 2);
  assert.equal(repo.getSnapshot().notes.find(n => n.id === id)?.title, "Прежняя карточка");
  assert.equal(directory.bind(people[0].id, people[2].noteId), false);
  assert.ok(directory.bind(people[0].id, people[2].noteId, id));
  await directory.refresh();
  assert.equal(directory.snapshot().links.get(people[0].id), people[2].noteId);
  assert.equal(repo.getSnapshot().notes.length, 2);
});

test("disabling Contacts suppresses in-flight permission callbacks, name imports and searches", async () => {
  const { storage } = memory();
  const { driver, people } = phone();
  const repo = new NotesRepository(storage, "cancel");
  let grant!: (access: ContactAccess) => void;
  let finish!: (value: { access: ContactAccess; items: typeof people }) => void;
  const directory = new ContactDirectory(repo, {
    ...driver,
    requestAccess: () => new Promise(r => { grant = r; }),
    names: () => new Promise(r => { finish = r; }),
  });
  await directory.load();
  const asking = directory.refresh(true);
  directory.setEnabled(false);
  grant("authorized");
  await asking;
  assert.equal(directory.snapshot().access, undefined);
  directory.setEnabled(true);
  grant("authorized");
  await tick();
  assert.ok(canReadContacts(directory.snapshot()));
  const search = directory.search("");
  directory.setEnabled(false);
  finish({ access: "authorized", items: people });
  await tick();
  assert.deepEqual(await search, []);
  assert.equal(directory.snapshot().links.size, 0);
  assert.deepEqual(repo.getSnapshot().notes, []);
});

test("a changed iOS grant discards stale names and retries a failed local save without duplicates", async () => {
  const { storage, values } = memory();
  const { driver, people } = phone();
  let allowed = false;
  const repo = new NotesRepository({
    ...storage,
    async setItem(key, value) {
      if (key === "book" && !allowed) throw new Error("storage full");
      await storage.setItem(key, value);
    },
  }, "book");
  const directory = new ContactDirectory(repo, driver);
  await directory.load();
  driver.names = async () => ({ access: "denied", items: people });
  await directory.refresh(true);
  assert.equal(directory.snapshot().access, "denied");
  assert.equal(repo.getSnapshot().notes.length, 0);
  driver.names = async () => ({ access: "limited", items: [people[1]] });
  await directory.refresh();
  assert.ok(directory.snapshot().error);
  assert.equal(values.has("book"), false);
  allowed = true;
  await directory.refresh();
  assert.equal(directory.snapshot().error, undefined);
  assert.deepEqual(JSON.parse(values.get("book")!).notes.map((n: { id: string }) => n.id), [people[1].noteId]);
});

test("person aliases and task references survive edits, case-folded search, unmarking and reload", async () => {
  const { repo, find, notes, tasks, load } = await fixture();
  const person = repo.create();
  repo.update(person, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    paragraph("Ольга Орлова"), paragraph("Заметки к разговору"),
  ] } });
  assert.ok(repo.savePerson({ id: person }));
  for (const [name, value] of [["Чат", "@oly"], ["Чат", "@olywork"], ["Телефон", "+7 (123) 456-78-90"]]) {
    assert.ok(repo.changeProperty(person, null, { id: uuid(), name: uniqueFieldName(find(person), name), kind: "text", value }));
  }
  assert.ok(isPerson(find(person)));
  assert.deepEqual(personAliases(find(person)), ["@oly", "@olywork", "+7 (123) 456-78-90"]);
  assert.ok(personMatches(find(person), "OLYwork"));
  assert.ok(personMatches(find(person), "4567890"));
  assert.equal(uniqueFieldName(find(person), "чат"), "чат 3");
  const body = editorBody(find(person).content);
  assert.equal(body.attrs?.person, undefined);
  assert.equal(body.attrs?.properties, undefined);
  repo.update(person, { content: { ...body, content: [...body.content!, paragraph("Текст не пропадает")] } });
  assert.ok(isPerson(find(person)));
  const task = repo.createTask("Напомнить", { assignment: { before: null, target: { id: person } } });
  assert.equal(assignedField(find(task))?.value, person);
  const index = library(notes());
  const links = noteRelations(index);
  assert.equal(noteContext(find(person), links, "2026-01-01")?.backlinks[0].id, task);
  assert.ok(taskSearchHit(tasks()[0], ["olywork"], undefined, find(task), links.notes));
  assert.ok(searchNotes(index.rows, "исполнитель olywork").some(row => row.note.id === task));
  await repo.flush();
  const loaded = (await load()).getSnapshot().notes.find(n => n.id === person)!;
  assert.ok(isPerson(loaded));
  assert.equal(noteProperties(loaded).length, 3);
  assert.match(documentText(loaded.content), /Заметки к разговору/);
  assert.match(documentText(loaded.content), /Текст не пропадает/);
  assert.ok(repo.unmarkPerson(person));
  assert.equal(isPerson(find(person)), false);
  assert.equal(noteProperties(find(person)).length, 3);
  assert.equal(assignedField(find(task))?.value, person);
});

test("assignments commit atomically, distinguish namesakes, reject stale forms and preserve custom properties", async () => {
  const { repo, find, notes, tasks } = await fixture();
  const first = { id: uuid(), create: "Иван" };
  const second = { id: uuid(), create: "Иван" };
  const page = repo.createTask("Концепция", {});
  const unrelated = { id: uuid(), name: "Исполнитель", kind: "text" as const, value: "Проверить" };
  assert.ok(repo.changeProperty(page, null, unrelated));
  assert.ok(repo.patchTask(tasks()[0], { assignment: { before: null, target: first } }));
  const before = assignedField(find(page))!;
  assert.equal(before.value, first.id);
  assert.equal(before.name, "Ведёт");
  assert.equal(repo.patchTask(tasks()[0], { assignment: { before: null, target: second } }), false);
  assert.equal(find(second.id), undefined);
  assert.ok(repo.patchTask(tasks()[0], { assignment: { before, target: second } }));
  assert.equal(notes().filter(isPerson).length, 2);
  assert.ok(repo.patchTask(tasks()[0], { assignment: { before: assignedField(find(page)), target: null } }));
  assert.deepEqual(noteProperties(find(page)), [unrelated, { ...before, value: null }]);
  assert.equal(notes().filter(isPerson).length, 2);
  const title = { id: uuid(), create: "Новый" };
  assert.equal(repo.changeProperty(page, null, { ...before, id: uuid(), value: title.id }, title), false);
  assert.equal(find(title.id), undefined);
  assert.ok(repo.changeProperty(page, null, { id: uuid(), name: "Согласовал", kind: "note", value: title.id }, title));
  assert.ok(isPerson(find(title.id)));
});

test("assigning a legacy checklist item materializes one task page and keeps its checkbox live", async () => {
  const { repo, find, tasks, notes } = await fixture();
  const source = repo.create();
  repo.update(source, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    paragraph("Поездка"), { type: "taskList", content: [
      { type: "taskItem", content: [paragraph("Позвонить")] },
    ] },
  ] } });
  const person = { id: uuid(), create: "Вика" };
  assert.ok(repo.patchTask(tasks()[0], { assignment: { before: null, target: person } }));
  assert.equal(notes().length, 3);
  assert.equal(tasks().length, 1);
  const task = tasks()[0];
  assert.ok(task.pageId);
  assert.equal(assignedField(find(task.pageId))?.value, person.id);
  assert.ok(repo.patchTask(task, { checked: true }));
  assert.equal(tasks()[0].checked, true);
  assert.equal(find(source).content.content![1].content![0].attrs?.checked, true);
});

test("the source person can own a task in their note without forking or losing the source edit", async () => {
  const { repo, tasks, find, notes } = await fixture();
  const source = repo.create();
  repo.update(source, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    paragraph("Пётр"), { type: "taskList", content: [
      { type: "taskItem", attrs: { taskId: uuid() }, content: [paragraph("Ответить")] },
    ] },
  ] } });
  assert.ok(repo.patchTask(tasks()[0], { text: "Ответить сегодня", assignment: { before: null, target: { id: source } } }));
  assert.ok(isPerson(find(source)));
  assert.match(documentText(find(source).content), /Ответить сегодня/);
  assert.equal(notes().length, 2);
  assert.equal(tasks().length, 1);
  assert.equal(assignedField(find(tasks()[0].pageId!))?.value, source);
});

const schema = getSchema([StarterKit]);
function stateFor(text: string, mark?: "code" | "link") {
  const marks = mark === "code" ? [schema.marks.code.create()] :
    mark === "link" ? [schema.marks.link.create({ href: "https://example.invalid" })] : [];
  const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text(text, marks)])]);
  return EditorState.create({ schema, doc, selection: TextSelection.atEnd(doc), plugins: [history()] });
}

test("mention tokens exclude email, code and links, replace exactly once and undo independently", () => {
  for (const text of ["name@example.net", "foo @x@y", "foo @x y", "@" + "e".repeat(65)]) {
    assert.equal(mentionAt(stateFor(text)), undefined);
  }
  assert.equal(mentionAt(stateFor("@name", "code")), undefined);
  assert.equal(mentionAt(stateFor("@name", "link")), undefined);
  const origin = "https://workspace.invalid";
  const person = { id: uuid(), title: "Яна Волкова" };
  let state = stateFor("Ведёт @ян");
  const target = mentionAt(state)!;
  assert.equal(target.query, "ян");
  assert.equal(mentionChange(stateFor("Изменилось @ян"), target, person, origin), undefined);
  assert.equal(mentionChange(state, target, person, "javascript:alert"), undefined);
  const change = mentionChange(state, target, person, origin);
  assert.ok(change);
  state = state.apply(change);
  assert.equal(state.doc.textContent, "Ведёт @Яна Волкова ");
  const copy = schema.nodeFromJSON(state.doc.toJSON());
  const link = copy.firstChild!.child(1).marks[0].attrs;
  assert.equal(link.title, mentionTitle);
  assert.equal(mentionId(link.href, origin), person.id);
  assert.equal(mentionId(link.href, "https://other.invalid"), undefined);
  assert.equal(mentionId(link.href + "?meeting=bad", origin), undefined);
  assert.deepEqual(copy.firstChild!.lastChild!.marks, []);
  assert.equal(mentionChange(state, target, person, origin), undefined);
  assert.ok(undo(state, tr => { state = state.apply(tr); }));
  assert.equal(state.doc.textContent, "Ведёт @ян");
});

test("only same-origin mentions contribute a backlink, and only the active editor can request a picker", async () => {
  const { repo, notes, find } = await fixture();
  const person = { id: uuid(), create: "Тома" };
  assert.ok(repo.savePerson(person));
  const owner = repo.create();
  const origin = "https://notes.invalid";
  const link = (domain: string) => ({ type: "text", text: "@Тома", marks: [
    { type: "link", attrs: { href: domain + "/notes/" + person.id, title: mentionTitle } },
  ] });
  repo.update(owner, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    paragraph("Обзор"),
    { type: "paragraph", content: [link(origin), link(origin), link("https://external.invalid")] },
  ] } });
  const index = library(notes());
  const links = noteRelations(index, origin);
  assert.deepEqual(links.incoming.get(person.id)?.get(owner), [mentionTitle]);
  assert.equal(noteContext(find(person.id), links, "2026-01-01")?.backlinks[0].id, owner);
  assert.equal(noteRelations(index, "https://unrelated.invalid").incoming.has(person.id), false);
  const request = { type: "note-action", documentToken: "token", action: "mention", query: "Тома", id: uuid() };
  assert.equal(noteAction(request, "token")?.action, "mention");
  assert.equal(noteAction(request, "other"), undefined);
  for (const query of [" " , "\n", "имя\nвторая", "а".repeat(65), 42, false]) {
    assert.equal(noteAction({ ...request, query }, "token"), undefined);
  }
});

test("the sidebar and unfiltered recents omit people, leaving children, pins and explicit searches reachable", async () => {
  const { repo, notes } = await fixture();
  const id = uuid();
  assert.ok(repo.savePerson({ id, create: "Анна" }));
  const child = repo.create(id);
  const ordinary = repo.create();
  const summary = notes().map(n => ({
    ...n, parentId: n.content.attrs?.parentId, person: isPerson(n),
  }));
  const hidden = libraryOutline(summary, new Map());
  assert.deepEqual(new Set(hidden.entries.map(item => item.note.id)), new Set([ordinary, child]));
  assert.equal(hidden.entries.find(item => item.note.id === child)?.depth, 0);
  assert.deepEqual(hidden.favorites, []);
  const pinned = libraryOutline(summary.map(n => ({ ...n, favorite: n.id === id })), new Map());
  assert.deepEqual(pinned.favorites.map(n => n.id), [id]);
  const { rows } = library(notes());
  assert.deepEqual(searchNotes(rows, "", "people").map(r => r.note.id), [id]);
  for (const scope of ["all", "notes"] as const) {
    assert.equal(searchNotes(rows, "", scope).some(r => r.note.id === id), false);
    assert.deepEqual(searchNotes(rows, "анна", scope).map(r => r.note.id), [id]);
  }
});

test("the People filter lists names alphabetically and only includes private phone matches in that scope", async () => {
  const { repo, notes } = await fixture();
  const a = uuid(), b = uuid();
  repo.syncContactNames(new Map([[b, "Яна"], [a, "Антон"]]));
  const { rows } = library(notes());
  const matches = new Map([[b, { hint: "••• 3021" }]]);
  assert.deepEqual(searchNotes(rows, "", "people").map(r => r.note.id), [a, b]);
  assert.deepEqual(searchNotes(rows, "3021", "people", matches).map(r => r.note.id), [b]);
  assert.deepEqual(searchNotes(rows, "3021", "all", matches), []);
});

test("merging a duplicate moves bodies, fields, assignments, children, @mentions and links together", async () => {
  const { repo, notes, find, load } = await fixture();
  const origin = "https://notes.invalid";
  const first = uuid(), second = uuid(), third = uuid();
  for (const [id, create] of [[first, "Ирина"], [second, "Ира"], [third, "Ирина Иванова"]])
    assert.ok(repo.savePerson({ id, create }));
  const emailId = uuid();
  for (const [id, value] of [[first, "one@example.invalid"], [second, "two@example.invalid"]]) {
    const source = find(id);
    repo.update(id, { content: { ...source.content, content: [source.content.content![0], paragraph("Текст " + value)] } });
    assert.ok(repo.changeProperty(id, null, { id: emailId, name: "Почта", kind: "text", value }));
  }
  repo.updateNoteMetadata(second, { favorite: true });
  const task = repo.createTask("Позвонить", { assignment: { before: null, target: { id: second } } });
  const child = repo.create(second);
  const owner = repo.create();
  const mention = (host: string) => ({ type: "text", text: "@Ира", marks: [
    { type: "link", attrs: { href: host + "/notes/" + second, title: mentionTitle } },
  ] });
  repo.update(owner, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [
    paragraph("Команда"),
    { type: "paragraph", content: [mention(origin), mention("https://elsewhere.invalid")] },
    { type: "noteLink", attrs: { noteId: second, title: "Ира", startedAt: new Date().toISOString(), durationMs: 0 } },
  ] } });
  assert.ok(repo.changeProperty(first, null, { id: uuid(), name: "Дубль", kind: "note", value: second }));
  assert.ok(repo.changeProperty(second, null, { id: uuid(), name: "Связь", kind: "note", value: first }));
  assert.ok(repo.mergePeople(find(first), find(second), origin));
  assert.equal(notes().filter(isPerson).length, 2);
  assert.equal(find(second), undefined);
  assert.equal(repo.resolvePersonId(second), first);
  assert.equal(find(first).title, "Ирина");
  assert.equal(find(first).content.attrs?.favorite, true);
  assert.equal(documentText(find(first).content), "Ирина\nТекст one@example.invalid\nТекст two@example.invalid");
  assert.deepEqual(personAliases(find(first)), ["one@example.invalid", "two@example.invalid", "Ира"]);
  const fields = noteProperties(find(first));
  assert.deepEqual(fields.map(f => f.name), ["Почта", "Дубль", "Почта 2", "Связь", "Другое имя"]);
  assert.equal(new Set(fields.map(f => f.id)).size, fields.length);
  assert.ok(fields.every(f => f.kind !== "note" || f.value === null));
  assert.equal(assignedField(find(task))?.value, first);
  assert.equal(find(child).content.attrs?.parentId, first);
  const blocks = find(owner).content.content!;
  assert.equal(blocks[1].content![0].marks![0].attrs?.href, origin + "/notes/" + first);
  assert.equal(blocks[1].content![1].marks![0].attrs?.href, "https://elsewhere.invalid/notes/" + second);
  assert.equal(blocks[2].attrs?.noteId, first);
  const links = noteRelations(library(notes()), origin);
  assert.deepEqual(links.incoming.get(first)?.get(owner), [mentionTitle]);
  assert.deepEqual(links.incoming.get(first)?.get(task), ["Исполнитель"]);
  assert.ok(repo.mergePeople(find(third), find(first), origin));
  await repo.flush();
  const loaded = await load();
  assert.equal(loaded.resolvePersonId(second), third);
  assert.equal(loaded.getSnapshot().notes.filter(isPerson).length, 1);
  assert.equal(assignedField(loaded.getSnapshot().notes.find(n => n.id === task))?.value, third);
});

test("a merge on another device is respected by the phone, even after losing its local bindings", async () => {
  const { storage, values } = memory();
  const { driver, people } = phone();
  const a = new NotesRepository(storage, "sync");
  const directory = new ContactDirectory(a, driver);
  await directory.load();
  await directory.refresh(true);
  const [primary, other] = a.getSnapshot().notes;
  const b = new NotesRepository(storage, "sync");
  await b.load();
  assert.ok(b.mergePeople(primary, other));
  await b.flush();
  const reopen = async () => {
    const repo = new NotesRepository(storage, "sync");
    const phone = new ContactDirectory(repo, driver);
    await phone.load();
    return { repo, phone };
  };
  people[0].name = "Новая фамилия";
  people[1].name = "Другая фамилия";
  for (const lost of [false, true]) {
    if (lost) values.set("doompile:prefs:contacts:sync", JSON.stringify({ enabled: true, approved: true, links: [] }));
    const { repo, phone } = await reopen();
    assert.deepEqual([...phone.snapshot().links.values()], [primary.id, primary.id]);
    assert.deepEqual(repo.getSnapshot().notes.map(n => n.title), [primary.title]);
  }
});

test("an offline merge uploads the combined note before retiring a duplicate, even after a rejection", async () => {
  const { storage } = memory();
  const local = new NotesRepository(storage, "offline");
  await local.load();
  const primary = uuid(), other = uuid();
  local.syncContactNames(new Map([[other, "Лена"], [primary, "Елена"]]));
  const get = (id: string) => local.getSnapshot().notes.find(note => note.id === id)!;
  assert.ok(local.mergePeople(get(primary), get(other)));
  local.restore(other);
  await local.flush();
  const uploads: string[] = [];
  let rejectPrimary = true;
  const remote = new NotesRepository(storage, "offline", {
    async list() { return []; },
    async put(note) {
      uploads.push(note.id);
      if (rejectPrimary && note.id === primary) throw new RemoteError(413, "Слишком большая заметка");
      return { note: { ...note, revision: 1 } };
    },
  });
  await remote.load();
  await remote.sync();
  assert.deepEqual(uploads, [primary]);
  assert.equal(remote.resolvePersonId(other), primary);
  rejectPrimary = false;
  await remote.retry();
  assert.deepEqual(uploads, [primary, primary, other]);
  assert.deepEqual(personAliases(remote.getSnapshot().notes[0]), ["Лена"]);
});

test("invalid, stale and oversize merges fail without touching either note or its references", async () => {
  const { repo, find, notes } = await fixture();
  const a = uuid(), b = uuid();
  assert.ok(repo.savePerson({ id: a, create: "А" }));
  assert.ok(repo.savePerson({ id: b, create: "Б" }));
  const task = repo.createTask("Проверить", { assignment: { before: null, target: { id: b } } });
  const stale = find(b);
  repo.updateNoteMetadata(b, { favorite: true });
  const before = notes();
  assert.equal(repo.mergePeople(find(a), stale), false);
  assert.equal(repo.mergePeople(find(a), find(a)), false);
  assert.equal(repo.mergePeople(find(a), find(task)), false);
  assert.equal(before, notes());
  repo.updateNoteMetadata(a, { parentId: b });
  assert.equal(repo.mergePeople(find(a), find(b)), false);
  repo.updateNoteMetadata(a, { parentId: null });
  const properties = Array.from({ length: 128 }, (_, i) => ({ id: uuid(), name: "Поле " + i, value: true, kind: "checkbox" }));
  repo.update(a, { content: { ...find(a).content, attrs: { properties } } });
  const full = notes();
  assert.equal(repo.mergePeople(find(a), find(b)), false);
  assert.equal(notes(), full);
  assert.equal(assignedField(find(task))?.value, b);
  assert.equal(repo.resolvePersonId(b), b);
});

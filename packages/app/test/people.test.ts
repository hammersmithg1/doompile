import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { mentionAt, mentionChange } from "../../editor/src/mention";
import { mentionId, mentionTitle, noteAction } from "../../editor/src/note-context";
import { paragraph } from "../src/agenda";
import { ContactDirectory, canReadContacts, type ContactAccess, type ContactDriver, type PhoneContact } from "../src/contacts";
import { library, searchNotes, taskSearchHit } from "../src/library";
import { documentText, uuid, type Storage } from "../src/model";
import { noteContext, noteRelations } from "../src/note-context";
import { assignedField, isPerson, personAliases, personMatches, uniqueFieldName } from "../src/person-model";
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

test("iPhone contacts are opt-in, account-local and never copied by search, linking or a restart", async () => {
  const { storage, values } = memory();
  const contacts: PhoneContact[] = [
    { id: "phone:1", name: "Ольга", phones: ["+123456"] },
    { id: "phone:2", name: "Ольга", emails: ["olga@example.invalid"] },
  ];
  let permission: ContactAccess = "limited";
  let prompts = 0, lookups = 0, checks = 0;
  const driver: ContactDriver = {
    async requestAccess() { prompts++; return permission; },
    async authorization() { checks++; return permission; },
    async lookup(query, ids) {
      lookups++;
      return { access: permission, items: contacts.filter(c => !ids.length ? c.name.includes(query) : ids.includes(c.id)) };
    },
  };
  const directory = new ContactDirectory(storage, "a", driver);
  await directory.load();
  await directory.refresh();
  assert.deepEqual(await directory.search("Ольга"), []);
  assert.deepEqual([prompts, lookups, checks], [0, 0, 0]);
  directory.setEnabled(true);
  await tick();
  assert.equal(directory.snapshot().access, "limited");
  assert.equal(prompts, 1);
  assert.equal(lookups, 0);
  assert.equal((await directory.search("Ольга")).length, 2);
  assert.equal(directory.snapshot().links.size, 0);
  const id = uuid();
  assert.ok(directory.bind(contacts[0].id, id));
  assert.ok(directory.bind(contacts[1].id, id));
  await tick();
  const prefs = JSON.stringify([...values.values()]);
  assert.doesNotMatch(prefs, /Ольга|olga|123456|phones|emails/);
  const saved = new ContactDirectory(storage, "a", driver);
  await saved.load();
  assert.equal(prompts, 1);
  assert.equal(checks, 1);
  assert.deepEqual([...saved.snapshot().links.values()], [id, id]);
  // Never steal an existing binding when a stale picker selects it twice.
  const otherPerson = uuid();
  assert.equal(saved.bind("phone:1", otherPerson), false);
  assert.ok(saved.bind("phone:1", otherPerson, id));
  assert.equal(saved.snapshot().links.get("phone:1"), otherPerson);
  assert.ok(saved.bind("phone:1", id, otherPerson));
  const other = new ContactDirectory(storage, "b", driver);
  await other.load();
  assert.equal(other.snapshot().enabled, false);
  assert.equal(other.snapshot().links.size, 0);
  contacts[1].name = "Новая фамилия";
  await saved.refresh();
  assert.equal((await saved.search("", ["phone:2"]))[0].name, "Новая фамилия");
  saved.unlink(id, "phone:1");
  assert.deepEqual([...saved.snapshot().links.keys()], ["phone:2"]);
  permission = "denied";
  assert.deepEqual(await saved.search("Ольга"), []);
  assert.equal(canReadContacts(saved.snapshot()), false);
  assert.equal(saved.bind("phone:1", id), false);
  saved.setEnabled(false);
  await tick();
  const reopened = new ContactDirectory(storage, "a", driver);
  await reopened.load();
  assert.equal(reopened.snapshot().enabled, false);
  assert.deepEqual(await reopened.search("Ольга"), []);
  assert.equal(prompts, 1);
});

test("disabling Contacts suppresses in-flight results and permission callbacks", async () => {
  const { storage } = memory();
  let resolve!: (value: ContactAccess) => void;
  const directory = new ContactDirectory(storage, "local", {
    requestAccess: () => new Promise(r => { resolve = r; }),
    async authorization() { return "authorized"; },
    async lookup() { return { access: "authorized", items: [{ id: "first", name: "Private" }] }; },
  });
  await directory.load();
  directory.setEnabled(true);
  directory.setEnabled(false);
  resolve("authorized");
  await tick();
  assert.equal(directory.snapshot().access, undefined);
  directory.setEnabled(true);
  resolve("authorized");
  await tick();
  assert.ok(canReadContacts(directory.snapshot()));
  const result = directory.search("");
  directory.setEnabled(false);
  assert.deepEqual(await result, []);
  assert.equal(directory.snapshot().links.size, 0);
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

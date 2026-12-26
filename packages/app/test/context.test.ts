import { documentLinks, linkRanges, webLink } from "../../editor/src/external-links";
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import { BlockDocument, fitsDocumentTree } from "../../editor/src/blocks";
import { Audio, Meeting, MeetingLink, NoteLink } from "../../editor/src/media";
import { editorChecklist } from "../../editor/src/task-items";
import { documentKey } from "../../editor/src/document-key";
import { deletionFor, fragmentText, resolveCapture } from "../src/trash";
import { checkpoint } from "../src/history";
import { NotesRepository } from "../src/repository";
import { noteContext, noteRelations } from "../src/note-context";
import { editorBody, noteProperties, type NoteProperty } from "../src/properties";
import { noteAction } from "../../editor/src/note-context";
import { dailyCaptures, dailyNoteDate, dailyTasks, noteParentId } from "../src/daily";
import { documentText, newNote, uuid, type Storage } from "../src/model";
import { captureLink, meetingAlerts } from "../src/reminders";
import {
  agendaIndex,
  dailyAgenda,
  happeningNow,
  overlaps,
  endsAt,
  eventForNote,
  initialMeeting,
  meetingBrief,
  occurrenceDraft,
  occurs,
  paragraph,
  slotId,
} from "../src/agenda";
import { DailySessionStore } from "../src/drafts";
import {
  library,
  libraryOutline,
  taskSearchHit,
  noteTree,
  patchTask,
  searchNotes,
  sourcePath,
  taskFolders,
} from "../src/library";

test("Plain bookmarks, masked links, captions and live meeting URLs have explicit destinations", () => {
  const links = linkRanges("Один (https://a.example/люди(2010)), https://b.example:443/a?x=6#окно.");
  assert.deepEqual(
    links.map((l) => l.href),
    ["https://a.example/люди(2010)", "https://b.example:443/a?x=6#окно"],
  );
  const doc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "https://other.invalid",
            marks: [{ type: "link", attrs: { href: links[0].href } }],
          },
          { type: "text", text: "https://code.invalid", marks: [{ type: "code" }] },
        ],
      },
      { type: "photo", attrs: { caption: "Фото https://ph.example/x" } },
      { type: "codeBlock", content: [{ type: "text", text: "https://code.invalid" }] },
    ],
  };
  assert.deepEqual(
    documentLinks(doc, paragraph(links[0].href + " " + links[1].href)).map((l) => l.hostname),
    ["a.example", "ph.example", "b.example:443"],
  );
  for (const bad of [
    undefined,
    "/path",
    "javascript:go()",
    "https://user@example.com",
    "https://host%2fother/",
    "https://good.com\\fake.com",
    "https://good.com:99999",
    "https://bad\u202e.com",
    "https://bad.\ncom",
    "https://.example.org",
    "https://example.org/" + "a".repeat(4096),
  ])
    assert.equal(webLink(bad), null);
});

const date = "2026-12-11";
const next = "2026-12-18";
const plan = {
  date,
  title: "Дизайн",
  time: "09:30",
  minutes: 45,
  repeat: "weekly" as const,
  agenda: "Новый раздел",
};
const schema = getSchema([
  StarterKit,
  TaskList,
  TaskItem.configure({ nested: true }),
  BlockDocument,
  Audio,
  Meeting,
  MeetingLink,
  NoteLink,
]);
async function fixture() {
  let raw: string | null = null;
  let writes = 0;
  const storage: Storage = {
    async getItem() {
      return raw;
    },
    async setItem(_, value) {
      raw = value;
      writes++;
    },
  };
  const load = async () => {
    const repo = new NotesRepository(storage, "test");
    await repo.load();
    return repo;
  };
  const repo = await load();
  const notes = () => repo.getSnapshot().notes;
  const find = (id: string) => notes().find((n) => n.id === id)!;
  return { repo, notes, find, load, writes: () => writes };
}

test("A child task, a person and custom properties remain ordinary, searchable notes after reopening", async () => {
  const { repo, notes, find, load } = await fixture();
  const root = repo.createFromDraft(date, "Работа");
  const task = repo.createTask("Согласовать план", { date }, root);
  const details = (id: string) => noteContext(find(id), noteRelations(library(notes())), date)!;
  assert.equal(details(task).parent?.id, root);
  assert.equal(details(root).children[0].task?.deadline, "Сегодня");
  const relation: NoteProperty = { id: uuid(), name: "Ведёт", kind: "note", value: null };
  assert.equal(repo.changeProperty(task, null, relation, "Мария"), true);
  const person = noteProperties(find(task))[0].value as string;
  assert.equal(find(person).title, "Мария");
  assert.equal(details(person).backlinks[0].reason, "Ведёт · Работа");
  const budget: NoteProperty = { id: uuid(), name: "Смета", kind: "number", value: 0 };
  assert.ok(repo.changeProperty(task, null, budget));
  assert.ok(repo.changeProperty(task, null, { id: uuid(), name: "Контроль", kind: "date", value: date }));
  assert.ok(repo.changeProperty(person, null, { id: uuid(), name: "Роль", kind: "text", value: "Архитектор" }));
  assert.ok(repo.changeProperty(task, null, { id: uuid(), name: "Проверено", kind: "checkbox", value: false }));
  const title = "Мария Орлова";
  repo.update(person, { content: { ...editorBody(find(person).content), content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
  ] } });
  assert.equal(details(task).fields[0].text, title);
  assert.equal(details(root).children[0].reason, "Ведёт · " + title);
  const { rows, tasks } = library(notes());
  assert.deepEqual(searchNotes(rows, "ведет орлова").map((row) => row.note.id), [task]);
  assert.deepEqual(searchNotes(rows, "роль архитектор").map((row) => row.note.id), [person]);
  assert.ok(taskSearchHit(tasks[0], ["орлова", "смета"], "Работа", find(task), new Map(notes().map(n => [n.id, n]))));
  assert.equal(repo.patchTask(tasks[0], { checked: true }), true);
  assert.equal(details(person).backlinks[0].task?.status, "done");
  assert.equal(details(root).children[0].task?.status, "done");
  assert.ok(repo.removeTaskProperties(task));
  assert.equal(details(person).backlinks[0].task, undefined);
  assert.equal(noteProperties(find(task)).length, 4);
  assert.ok(repo.makeTask(task));
  const child = repo.create(task);
  assert.equal(details(task).children[0].id, child);
  repo.updateNoteMetadata(root, { parentId: child });
  assert.notEqual(noteParentId(find(root)), child);
  await repo.flush();
  const stored = (await load()).getSnapshot().notes;
  assert.deepEqual(noteProperties(stored.find(n => n.id === task)!), noteProperties(find(task)));
  assert.equal(library(stored).tasks.length, 1);
});

test("Stale property forms cannot overwrite edits, create orphan people or restore deleted links", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.create(), target = repo.create(id);
  const link: NoteProperty = { id: uuid(), name: "Проект", kind: "note", value: id };
  assert.equal(repo.changeProperty(id, null, link), false);
  assert.equal(repo.changeProperty(target, null, link), true);
  const group = noteContext(find(id), noteRelations(library(notes())), date)!;
  assert.deepEqual([group.children.length, group.backlinks.length, group.children[0].reason], [1, 0, "Проект"]);
  const renamed = { ...link, name: "Направление" };
  assert.equal(repo.changeProperty(target, link, renamed), true);
  assert.equal(repo.changeProperty(target, link, link, "Лишняя страница"), false);
  assert.equal(repo.changeProperty(target, link, null), false);
  assert.equal(repo.changeProperty(target, null, { ...renamed, id: uuid(), name: "направление" }), false);
  assert.equal(notes().length, 2);
  repo.remove(id);
  assert.ok(noteContext(find(target), noteRelations(library(notes())), date)!.fields[0].unavailable);
  assert.equal(repo.createTask("Нельзя потерять родителя", {}, id), "");
  repo.restore(id);
  assert.equal(noteContext(find(target), noteRelations(library(notes())), date)!.fields[0].target, id);
  assert.equal(repo.changeProperty(target, renamed, null), true);
  assert.equal(find(target).content.attrs?.properties, undefined);
  await repo.flush();
});

test("Daily fields are independent of quick captures, task lists and embedded text changes", async () => {
  const { repo, find, load } = await fixture();
  const id = repo.ensureDaily(date);
  const field: NoteProperty = { id: uuid(), name: "Итог дня", kind: "text", value: "План готов" };
  assert.ok(repo.changeProperty(id, null, field));
  repo.updateDailyBody(date, { type: "doc", content: [paragraph("Обсуждение")] });
  const message = repo.createFromDraft(date, "Дополнение");
  assert.equal(dailyCaptures(find(id))[0].noteId, message);
  assert.deepEqual(noteProperties(find(id)), [field]);
  await repo.flush();
  assert.deepEqual(noteProperties((await load()).getSnapshot().notes.find(n => n.id === id)!), [field]);
});

test("Editor context commands have a document token and validate the shape before dispatch", () => {
  const event = { type: "note-action", documentToken: "a", action: "check-task", checked: true, id: uuid() };
  assert.deepEqual(noteAction(event, "a"), { action: event.action, id: event.id, checked: true });
  assert.equal(noteAction(event, "b"), undefined);
  assert.equal(noteAction({ ...event, checked: "true" }, "a"), undefined);
  assert.equal(noteAction({ ...event, id: "__proto__" }, "a"), undefined);
});

test("Inbox deletion is durable and restores a note with its original receipt and nearby messages", async () => {
  const { repo, notes, load } = await fixture();
  const id = repo.createFromDraft(date, "Маршрут\nПодробный план");
  const daily = () => notes().find((n) => dailyNoteDate(n));
  const item = dailyCaptures(daily())[0];
  const next = repo.appendDailyCapture(date, "Соседнее сообщение");
  assert.equal(deletionFor(item, date, notes().find((n) => n.id === id)), "note");
  assert.equal(repo.deleteCapture(date, item, "note"), id);
  assert.deepEqual(dailyCaptures(daily()).map((n) => n.id), [next]);
  assert.ok(!notes().some((n) => n.id === id));
  repo.update(id, { title: "Поздний ввод" });
  await repo.flush();
  const other = await load();
  assert.equal(other.getSnapshot().trash[0].title, "Маршрут");
  assert.ok(other.restoreTrash(id));
  assert.equal(other.restoreTrash(id), false);
  assert.deepEqual(dailyCaptures(other.getSnapshot().notes.find((n) => dailyNoteDate(n))).map((n) => n.id), [item.id, next]);
  assert.equal(other.getSnapshot().trash.length, 0);
  assert.equal(other.getSnapshot().notes.find((n) => n.id === id)?.preview, "Подробный план");
});

test("a filed message never takes the destination with it or overwrites later paragraphs", async () => {
  const { repo, notes, find, load } = await fixture();
  const parent = repo.createFromDraft(date, "Проект\nОригинал");
  const id = repo.appendDailyCapture(date, "Только фрагмент");
  repo.promoteCapture(date, id, undefined, parent);
  const item = dailyCaptures(notes().find((n) => dailyNoteDate(n))).at(-1)!;
  const previous = find(parent);
  const append = (text: string) => {
    const doc = find(parent).content;
    repo.update(parent, { content: { ...doc, content: [...doc.content!, paragraph(text)] } });
  };
  append("После добавления");
  assert.equal(deletionFor(item, date, find(parent)), "fragment");
  assert.equal(repo.deleteCapture(date, item, "note"), "");
  assert.equal(repo.deleteCapture(date, item, "fragment", previous), "");
  const receipt = repo.deleteCapture(date, item, "fragment", find(parent));
  assert.ok(receipt && receipt !== parent);
  assert.doesNotMatch(documentText(find(parent).content), /Только фрагмент/);
  append("После удаления");
  await repo.flush();
  const other = await load();
  assert.ok(other.restoreTrash(receipt));
  const content = other.getSnapshot().notes.find((n) => n.id === parent)!.content;
  assert.match(documentText(content), /Проект\s+Оригинал\s+Только фрагмент\s+После добавления\s+После удаления/);
  assert.equal(other.getSnapshot().trash.length, 0);
});

test("Filing reuses the editor's last blank line without moving indentation or capture links", async () => {
  const { repo, find } = await fixture();
  for (const [attrs, reuse] of [
    [{ indent: 0, captureId: null, capturedAt: null }, true],
    [{ indent: 1 }, false],
    [{ indent: 0, captureId: uuid(), capturedAt: new Date().toISOString() }, false],
  ] as const) {
    const page = repo.createFromDraft(date, "Маршрут\nСмета");
    const doc = find(page).content;
    const tail = { type: "paragraph", attrs };
    repo.update(page, { content: { ...doc, content: [...doc.content!.slice(0, -1), tail] } });
    const clip = repo.appendDailyCapture(date, "Взять билеты");
    assert.equal(repo.promoteCapture(date, clip, undefined, page), page);
    const blocks = find(page).content.content!;
    assert.equal(blocks.length, reuse ? 4 : 5);
    assert.deepEqual(blocks[reuse ? 3 : 2], tail);
    assert.equal(blocks.at(-2)?.attrs?.captureId, clip);
    assert.equal(documentText(blocks[1]), "Смета");
  }
});

test("Linked inbox rows resolve the live filed fragment without confusing the owner or another clip", async () => {
  const { repo, notes, find } = await fixture();
  const page = repo.createFromDraft(date, "Путеводитель");
  const file = (id: string) => assert.equal(repo.promoteCapture(date, id, undefined, page), page);
  file(repo.appendDailyCapture(date, "Адрес кафе"));
  const photo = uuid();
  file(repo.appendDailyCapture(date, "Карта", photo));
  const voice = { id: uuid(), durationMs: 4401, startedAt: new Date().toISOString() };
  repo.appendDailyVoice(date, voice);
  file(voice.id);
  const links = dailyCaptures(notes().find((n) => dailyNoteDate(n)));
  const target = find(page);
  assert.equal(links.length, 4);
  assert.deepEqual(resolveCapture(links[0], date, target), { kind: "note" });
  const clips = links.slice(1).map((item) => resolveCapture(item, date, target).fragment!);
  assert.deepEqual(clips.map(fragmentText), ["Адрес кафе", "Карта", "Голосовое сообщение · 0:04"]);
  assert.equal(clips[1].attrs?.photoId, photo);
  assert.equal(target.content.content?.length, 5);
  assert.deepEqual(target.content.content?.at(-1), paragraph());
  const changed = { ...clips[0], content: paragraph("Новый адрес").content };
  const doc = { ...target.content, content: [paragraph("Путеводитель"), clips[1], changed, clips[2]] };
  repo.update(page, { content: doc });
  assert.equal(fragmentText(resolveCapture(links[1], date, find(page)).fragment!), "Новый адрес");
  assert.doesNotMatch(JSON.stringify(links[1].node), /Адрес кафе|Новый адрес/);
  repo.update(page, { content: { ...doc, content: [...doc.content, clips[0]] } });
  assert.deepEqual(resolveCapture(links[1], date, find(page)), { kind: "unlink" });
  assert.equal(repo.deleteCapture(date, links[1], "fragment"), "");
});

test("Trash handles captions, voices and meetings, and restoring a day keeps new arrivals", async () => {
  const { repo, notes, find } = await fixture();
  const photoId = uuid();
  repo.appendDailyCapture(date, "", photoId);
  const recording = { id: uuid(), durationMs: 4567, startedAt: new Date().toISOString() };
  repo.appendDailyVoice(date, recording);
  const meeting = repo.createDailyMeeting(date, { ...recording, id: uuid() });
  const day = notes().find((n) => dailyNoteDate(n))!;
  for (const original of dailyCaptures(day)) {
    const id = repo.deleteCapture(date, original, original.noteId ? "meeting" : "message");
    assert.ok(id);
    assert.ok(!dailyCaptures(find(day.id)).some((c) => c.id === original.id));
    if (original.noteId) assert.equal(find(meeting), undefined);
    assert.ok(repo.restoreTrash(id));
    const restored = dailyCaptures(find(day.id)).find((c) => c.id === original.id)!;
    assert.equal(restored.noteId, original.noteId);
    assert.equal(restored.photoId, original.photoId);
    assert.equal(restored.audioId, original.audioId);
    assert.equal(restored.durationMs, original.durationMs);
  }
  assert.ok(repo.trashNote(day.id));
  const id = repo.getSnapshot().trash[0].id;
  repo.appendDailyCapture(date, "Пока день в корзине");
  assert.ok(find(day.id), "A new message must be immediately visible, even without restoring the day");
  assert.deepEqual(dailyCaptures(find(day.id)).map((c) => c.text), ["Пока день в корзине"]);
  assert.equal(dailyCaptures(repo.getSnapshot().trash[0]).length, 3);
  assert.ok(repo.restoreTrash(id));
  assert.equal(dailyCaptures(find(day.id)).length, 4);
  assert.equal(dailyCaptures(find(day.id)).at(-1)?.text, "Пока день в корзине");
});

test("standalone tasks are rich notes with optional properties and never create a dummy day", async () => {
  const { repo, notes, load, find } = await fixture();
  const id = repo.createTask("Забрать ключи", { sourceUrl: "https://example.org/a", status: "doing" });
  assert.ok(id);
  assert.equal(notes().length, 1);
  assert.equal(dailyNoteDate(find(id)), null);
  const [task] = library(notes()).tasks;
  assert.equal(task.pageId, id);
  assert.equal(task.source, "example.org");
  assert.equal(task.date, null);
  assert.equal(task.status, "doing");
  assert.ok(!repo.createTask("Ссылка", { sourceUrl: "javascript:alert(1)" }));
  assert.ok(!repo.patchTask(task, { date: "2026-02-29" }));
  assert.ok(repo.patchTask(task, { text: "Передать ключи", date, checked: true }));
  assert.ok(!repo.patchTask(task, { checked: false }));
  const current = find(id);
  const doc = { ...current.content, content: [...current.content.content!, paragraph("Подробности")] };
  repo.update(id, { content: doc });
  await repo.flush();
  const original = (await load()).getSnapshot().notes[0];
  const [restored] = library([original]).tasks;
  assert.equal(restored.text, "Передать ключи");
  assert.equal(restored.checked, true);
  assert.equal(restored.sourceUrl, "https://example.org/a");
  assert.equal(restored.date, date);
  assert.equal(original.preview, "Подробности");
  const body = editorBody(original.content);
  const reopened = schema.nodeFromJSON(editorChecklist(body)).toJSON();
  assert.equal(documentKey(reopened), documentKey(body));
  assert.equal(documentKey({ ...reopened, attrs: { ...original.content.attrs, ...reopened.attrs } }), documentKey(original.content));
});

test("offline devices opening an old checklist independently agree on the item, including identical titles", async () => {
  const { repo, notes, load } = await fixture();
  const id = repo.create();
  repo.update(id, { content: { type: "doc", attrs: { editorVersion: 2 },
    content: [paragraph("Поездка"), { type: "taskList", content: [
      { type: "taskItem", content: [paragraph("Позвонить")] },
      { type: "taskItem", content: [paragraph("Позвонить")] },
    ] }] } });
  await repo.flush();
  const other = await load();
  const [first, second] = library(notes()).tasks;
  const pageA = repo.openTask(second);
  const pageB = other.openTask(second);
  assert.ok(pageA);
  assert.equal(pageA, pageB);
  assert.notEqual(repo.openTask(first), pageA);
  const source = notes().find((n) => n.id === id)!;
  const [, list] = source.content.content!;
  const target = library([source]).tasks[1];
  const [one, two] = list.content!;
  const replacement = { ...two, content: [paragraph("Проверить рейс")] };
  const shifted = { ...source, content: { ...source.content, content: [
    paragraph("Поездка"), { ...list, content: [replacement, one] },
  ] } };
  assert.deepEqual(sourcePath(shifted, { task: target }), [1, 0]);
  const removed = { ...source, content: { ...source.content, content: [{ ...list, content: [one] }] } };
  assert.equal(sourcePath(removed, { task: target }), undefined);
});

test("a legacy inline task gets one persistent page, two-way state and an exact source after reordering", async () => {
  const { repo, notes, find, load } = await fixture();
  const original = repo.create();
  repo.update(original, { content: { type: "doc", attrs: { editorVersion: 2 },
    content: [paragraph("Поездка"), { type: "taskList", content: [
      { type: "taskItem", attrs: { checked: false }, content: [paragraph("Позвонить")] },
      { type: "taskItem", attrs: { checked: false }, content: [paragraph("Позвонить")] },
    ] }] } });
  const task = library(notes()).tasks[1];
  const pageId = repo.openTask(task);
  assert.ok(pageId);
  let rows = library(notes()).tasks;
  assert.equal(rows.length, 2);
  assert.equal(repo.openTask(rows[1]), pageId);
  assert.equal(rows[1].source, "Поездка");
  assert.ok(repo.patchTask(rows[1], { date: next, status: "doing" }));
  assert.equal(find(pageId).content.attrs?.taskStatus, "doing");
  const document = find(original).content;
  repo.update(original, { content: { ...document, content: [paragraph("Новый заголовок"), ...document.content!] } });
  assert.equal(repo.patchTask(rows[1], { checked: true }), false);
  rows = library(notes()).tasks;
  assert.deepEqual(sourcePath(find(original), { task: rows[1] }), [2, 1]);
  const page = find(pageId);
  repo.update(page.id, { content: { ...page.content, content: [paragraph("Позвонить Анне"), paragraph("Детали")] } });
  assert.equal(library(notes()).tasks[1].text, "Позвонить Анне");
  const renamed = library(notes()).tasks[1];
  const checked = patchTask(find(original), renamed, { checked: true })!;
  repo.update(original, { content: checked });
  assert.equal(find(pageId).content.attrs?.taskStatus, "done");
  assert.equal(find(pageId).preview, "Детали");
  assert.ok(repo.trashNote(original));
  await repo.flush();
  const reopened = await load();
  const unsourced = library(reopened.getSnapshot().notes).tasks;
  assert.equal(unsourced.length, 2, "even an unopened checkbox survives its note");
  const independent = unsourced.find((task) => task.pageId === pageId)!;
  assert.equal(independent.text, "Позвонить Анне");
  assert.equal(independent.checked, true);
  assert.equal(independent.date, next);
  assert.ok(reopened.patchTask(independent, { text: "Позвонить в офис", date, checked: false }));
  const first = unsourced.find((task) => task.pageId !== pageId)!;
  assert.ok(reopened.patchTask(first, { status: "doing" }));
  assert.ok(reopened.restoreTrash(original));
  rows = library(reopened.getSnapshot().notes).tasks;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "doing");
  assert.equal(rows[1].pageId, pageId);
  assert.equal(rows[1].date, date);
  assert.equal(rows[1].text, "Позвонить в офис");
  assert.equal(rows[1].checked, false);
});

test("search includes the task details, source and folder without matching all siblings", async () => {
    const { repo, notes, find } = await fixture();
    const id = repo.create();
    repo.update(id, { content: { type:"doc", attrs:{editorVersion:2}, content:[paragraph("Поездка"),{
      type:"taskList", content:["Забронировать", "Купить билеты"].map(text => ({ type: "taskItem", content:[paragraph(text)] })),
    }]} });
    const [first, second] = library(notes()).tasks;
    assert.equal(taskSearchHit(first, ["билеты"]), undefined);
    assert.ok(taskSearchHit(second, ["билеты","поездка","отпуск"],"Отпуск"));
    const page = repo.openTask(second);
    const doc = find(page).content;
    repo.update(page, {content:{...doc,content:[doc.content![0],paragraph("До Выборга")]}});
    const result = library(notes()).tasks.find(t=>t.pageId===page)!;
    assert.equal(taskSearchHit(result, ["поездка","выборга"],"Отпуск",find(page))?.excerpt, "До Выборга");
    assert.equal(taskSearchHit(first, ["выборга"],"Отпуск",find(page)),undefined);
});

test("normal notes can gain task properties without replacing rich content or their child checklists", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.createFromDraft(date, "Список покупок\nДля дома");
  const before = find(id).content.content;
  assert.ok(repo.makeTask(id));
  assert.deepEqual(find(id).content.content, before);
  const [task] = library(notes()).tasks;
  assert.equal(task.text, "Список покупок");
  assert.equal(task.pageId, id);
  assert.ok(repo.patchTask(task, { date: next, status: "doing", pinned: true }));
  assert.deepEqual(find(id).content.content, before);
  assert.equal(library(notes()).tasks[0].status, "doing");
  assert.ok(repo.removeTaskProperties(id));
  assert.equal(library(notes()).tasks.length, 0);
  assert.deepEqual(find(id).content.content, before);
  assert.equal(find(id).content.attrs?.taskDeadline, undefined);
});

test("a stale task sheet cannot overwrite or remove newer properties", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.createTask("Черновик");
  const [shown] = library(notes()).tasks;
  assert.ok(repo.patchTask(shown, { sourceUrl: "https://example.org/a" }));
  const updated = find(id);
  assert.equal(repo.patchTask(shown, { pinned: true }), false);
  assert.equal(repo.removeTaskProperties(id, shown), false);
  assert.deepEqual(find(id), updated);
  const [fresh] = library(notes()).tasks;
  const body = [...updated.content.content!, paragraph("Текст из другого окна")];
  repo.update(id, { content: { ...updated.content, content: body } });
  assert.equal(repo.removeTaskProperties(id, fresh), true);
  assert.deepEqual(find(id).content.content, body);
});

test("restoring a day rejoins task pages and preserves new arrivals on the reused day", async () => {
  const { repo, notes } = await fixture();
  const day = repo.ensureDaily(date);
  repo.addDailyTask(date, "Оставить отзыв");
  assert.ok(repo.trashNote(day));
  const saved = repo.getSnapshot().trash[0];
  const [task] = library(notes()).tasks;
  assert.ok(task.pageId);
  assert.ok(repo.patchTask(task, { date: null, checked: true }));
  assert.equal(repo.ensureDaily(date), day, "Open the live date, never the ID of an archived day");
  repo.addDailyTask(date, "Новая задача");
  assert.equal(library(notes()).tasks.length, 2);
  assert.ok(repo.restoreTrash(saved.id));
  const rows = library(notes()).tasks;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].noteId, day);
  assert.equal(rows[0].date, null);
  assert.equal(rows[0].checked, true);
  assert.equal(rows[0].pageId, task.pageId);
  assert.equal(rows[1].date, date);
});

test("deleting an inbox page preserves its task and restoring never creates two copies", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.createFromDraft(date, "Первая запись");
  const original = find(id);
  const inline = { type: "taskList", content: [
    { type: "taskItem", attrs: { checked: false }, content: [paragraph("Ответить")] },
  ] };
  repo.update(id, { content: { ...original.content, content: [...original.content.content!, inline] } });
  assert.ok(repo.trashNote(id));
  const [row] = library(notes()).tasks;
  assert.equal(row.text, "Ответить");
  assert.ok(repo.restoreTrash(id));
  assert.equal(library(notes()).tasks.length, 1);
  assert.ok(repo.trashNote(row.pageId!));
  const [source] = library(notes()).tasks;
  assert.equal(source.noteId, id);
  assert.ok(repo.patchTask(source, { checked: true }));
  assert.ok(repo.restoreTrash(row.pageId!));
  assert.equal(find(row.pageId!).content.attrs?.taskStatus, "done");
  assert.ok(repo.trashNote(row.pageId!));
  const other = repo.openTask(library(notes()).tasks[0]);
  assert.ok(other);
  assert.notEqual(other, row.pageId);
  assert.ok(repo.restoreTrash(row.pageId!));
  assert.deepEqual(library(notes()).tasks.map((t) => t.pageId), [other]);
  assert.equal(find(row.pageId!).title, "Ответить");
});

test("tasks roll up to their root note across deep trees, orphans and cycles", () => {
  const tree = Array.from({ length: 10000 }, () => newNote());
  tree[0].title = "Длинный проект";
  for (let i = 1; i < tree.length; i++) tree[i].content.attrs = { parentId: tree[i - 1].id };
  const groups = taskFolders(tree.slice().reverse());
  assert.equal(groups.get(tree.at(-1)!.id)?.label, "Длинный проект");
  assert.equal(groups.size, 10000);
  tree[0].content.attrs = { parentId: tree.at(-1)!.id };
  assert.equal(taskFolders(tree).size, 10000);
  tree[0].content.attrs = { parentId: uuid() };
  assert.equal(taskFolders(tree).get(tree[1].id)?.id, tree[0].id);
});

test("file a message in an existing note atomically without overwriting newer edits", async () => {
  const { repo, notes, find, writes } = await fixture();
  const id = repo.schedule(plan);
  const mid = repo.appendDailyCapture(date, "Оставить час");
  await repo.flush();
  const day = notes().find((n) => dailyNoteDate(n))!;
  const original = dailyCaptures(day)[0].node;
  assert.equal(repo.promoteCapture(date, mid, original, day.id), "");
  assert.equal(repo.promoteCapture(date, mid, original, uuid()), "");
  assert.ok(repo.changeCapture(date, mid, "Оставить два часа", original));
  assert.equal(repo.promoteCapture(date, mid, original, id), "");
  const latest = dailyCaptures(find(day.id))[0].node;
  await repo.flush();
  const start = writes();
  assert.equal(repo.promoteCapture(date, mid, latest, id), id);
  await repo.flush();
  assert.equal(writes(), start + 1);
  const target = find(id);
  assert.equal(target.title, plan.title);
  assert.equal(eventForNote(target)?.repeat, plan.repeat);
  assert.match(documentText(target.content), /Оставить два часа/);
  const targetPath = [target.content.content!.length - 2];
  assert.deepEqual(sourcePath(target, { captureId: mid }), targetPath);
  assert.deepEqual(sourcePath(target, { query: "оставить часа" }), targetPath);
  assert.deepEqual(sourcePath(target, { query: "новый раздел" }), [0, 0]);
  assert.equal(sourcePath(target, { query: "пусто" }), undefined);
  assert.equal(dailyCaptures(find(day.id))[0].noteId, id);
  assert.equal(notes().length, 2);
});

test("today's first capture and its promotion each take a single durable transaction", async () => {
  const { repo, notes, find, writes, load } = await fixture();
  const id = repo.appendDailyCapture(date, "Один\nДва");
  await repo.flush();
  assert.equal(writes(), 1);
  const target = repo.promoteCapture(date, id);
  await repo.flush();
  assert.equal(writes(), 2);
  assert.equal(repo.promoteCapture(date, id), target);
  assert.equal(notes().length, 2);
  assert.equal(documentText(find(target).content).trim(), "Один\nДва");
  const day = notes().find((n) => dailyNoteDate(n));
  const link = dailyCaptures(day)[0];
  assert.equal(link.kind, "note");
  assert.equal(link.id, id);
  assert.equal(link.noteId, target);
  schema.nodeFromJSON(day!.content).check();
  assert.equal((await load()).getSnapshot().notes.length, 2);
  const draft = repo.createFromDraft(date, "Заголовок\n\nТекст");
  assert.equal(find(draft).title, "Заголовок");
  assert.equal(find(draft).preview, "Текст");
  assert.deepEqual(
    find(draft).content.content?.map((b) => b.type),
    ["heading", "paragraph", "paragraph", "paragraph"],
  );
});

test("plain drafts share the title rule and a rejected long document never leaves a dangling daily link", async () => {
  const { repo, find, load, notes } = await fixture();
  const body = "Большой абзац. ".repeat(600);
  const target = repo.createFromDraft(date, body + "\r\nНовая строка");
  assert.equal(find(target).content.content![0].type, "paragraph");
  assert.equal(find(target).title, body.slice(0, 500));
  assert.equal(find(target).preview, "Новая строка");
  const photo = repo.createFromDraft(date, "", uuid());
  assert.equal(find(photo).content.content![0].type, "photo");
  const before = notes();
  assert.equal(repo.createFromDraft(date, "строка\n".repeat(10_000)), "");
  assert.equal(repo.appendDailyCapture(date, "я".repeat(1_048_576)), "");
  assert.deepEqual(notes(), before);
  await repo.flush();
  assert.deepEqual((await load()).getSnapshot().notes, before);

  const p = schema.nodeFromJSON(paragraph("текст"));
  const doc = (n: number) => schema.node("doc", null, Array(n).fill(p));
  assert.equal(fitsDocumentTree(doc(9999)), true);
  assert.equal(fitsDocumentTree(doc(10000)), false);
  let nested = p;
  for (let i = 0; i < 38; i++) nested = schema.node("blockquote", null, nested);
  assert.equal(fitsDocumentTree(schema.node("doc", null, nested)), true);
  assert.equal(fitsDocumentTree(schema.node("doc", null, schema.node("blockquote", null, nested))), false);
});

test("source navigation follows nested tasks, formatted text, links and legacy headings without editing", () => {
  const block = {
    type: "taskList",
    content: [
      {
        type: "taskItem",
        content: [
          paragraph("Верхняя"),
          { type: "taskList", content: [{ type: "taskItem", content: [paragraph("Вложенная")] }] },
        ],
      },
    ],
  };
  const doc = {
    ...newNote(),
    title: "Заголовок",
    content: {
      type: "doc",
      content: [
        block,
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Сол" },
            {
              type: "text",
              text: "нце",
              marks: [{ type: "link", attrs: { href: "https://site.test/path" } }],
            },
          ],
        },
      ],
    },
  };
  const original = JSON.stringify(doc);
  const task = library([doc]).tasks[1];
  assert.deepEqual(sourcePath(doc, { task }), [1, 0, 1, 0]);
  assert.deepEqual(sourcePath(doc, { query: "солнце" }), [2]);
  assert.deepEqual(sourcePath(doc, { query: "site.test" }), [2]);
  const moved = { ...doc, content: { type: "doc", content: [paragraph("Новый абзац"), block] } };
  assert.deepEqual(sourcePath(moved, { task }), [2, 0, 1, 0]);
  const ambiguous = { ...doc, content: { type: "doc", content: [paragraph("Новый абзац"), block, block] } };
  assert.equal(sourcePath(ambiguous, { task }), undefined);
  assert.equal(JSON.stringify(doc), original);
});

test("per-account drafts survive a disconnected view without updating unrelated listeners", () => {
  const local = new DailySessionStore();
  const other = new DailySessionStore();
  let calls = 0;
  const unsubscribe = local.subscribe(() => calls++);
  const start = local.getSnapshot();
  local.update((old) => old);
  assert.equal(calls, 0);
  local.update((old) => ({ ...old, drafts: { ...old.drafts, [date]: "Заметка" } }));
  assert.equal(calls, 1);
  assert.equal(local.getSnapshot().days, start.days);
  assert.equal(local.getSnapshot().taskInputs, start.taskInputs);
  unsubscribe();
  local.update((old) => ({ ...old, scrollOffset: 28 }));
  assert.equal(calls, 1);
  assert.equal(local.getSnapshot().drafts[date], "Заметка");
  assert.deepEqual(other.getSnapshot().drafts, {});
});

test("a busy day shows the active meeting and upcoming ones without losing earlier dates", async () => {
  const { repo, notes } = await fixture();
  for (const time of ["00:00", "09:00", "10:30", "11:30", "12:00", "23:50"]) {
    repo.schedule({ ...plan, time, minutes: time === "00:00" ? 1440 : 45 });
  }
  const events = agendaIndex(notes()).on(date);
  const visible = (at: string) => dailyAgenda(events, 2, date, at).map((e) => e.time);
  assert.deepEqual(visible("11:00"), ["10:30", "11:30"]);
  assert.deepEqual(visible("11:15"), ["11:30", "12:00"]);
  assert.deepEqual(visible("23:55"), ["00:00", "23:50"]);
  assert.equal(happeningNow(events[0], date, "11:00"), false);
  assert.equal(happeningNow(events[5], date, "23:58"), true);
  assert.equal(happeningNow(events[5], next, "23:58"), false);
  assert.deepEqual(
    dailyAgenda(events.slice(1, 5), 2, date, "17:00").map((e) => e.time),
    ["11:30", "12:00"],
  );
  assert.deepEqual(dailyAgenda(events, 2, next, "11:00"), events.slice(0, 2));
  assert.equal(events.length, 6);
  assert.equal(searchNotes(library(notes()).rows, "Дизайн")[0].excerpt, "Новый раздел");
  assert.equal(searchNotes(library(notes()).rows, "к следующей").length, 6);
});

test("large folders start folded and respect the user's explicit expansion", () => {
  const parent = newNote();
  const other = { ...newNote(), createdAt: "2020-01-02T00:00:00Z" };
  const children = Array.from({ length: 100 }, () => ({ ...newNote(), parentId: parent.id }));
  const items = [parent, ...children, other];
  assert.deepEqual(
    libraryOutline(items, new Map()).entries.map((e) => e.note.id),
    [parent.id, other.id],
  );
  assert.equal(libraryOutline(items, new Map([[parent.id, true]])).entries.length, 102);
  assert.equal(libraryOutline([parent, children[0]], new Map()).entries.length, 2);
  assert.equal(libraryOutline([parent, children[0]], new Map([[parent.id, false]])).entries.length, 1);
});

test("convert to a task preserves text and removes only that message", async () => {
  const { repo, notes } = await fixture();
  const first = repo.appendDailyCapture(date, "Купить билеты");
  const second = repo.appendDailyCapture(date, "Отдых");
  assert.equal(repo.captureToTask(date, first), true);
  assert.equal(repo.captureToTask(date, first), false);
  assert.deepEqual(
    dailyCaptures(notes()[0]).map((c) => c.id),
    [second],
  );
  assert.equal(dailyTasks(notes()[0])[0].text, "Купить билеты");
  repo.changeCapture(date, second, "Театр");
  assert.equal(dailyCaptures(notes()[0])[0].text, "Театр");
  repo.changeCapture(date, second, null);
  assert.equal(dailyCaptures(notes()[0]).length, 0);
});

test("all task lists share the original node, including nested tasks inside a meeting", async () => {
  const { repo, find, notes, load } = await fixture();
  const id = repo.schedule(plan);
  const doc = structuredClone(find(id).content);
  doc.content![0].content!.push({
    type: "taskList",
    content: [
      {
        type: "taskItem",
        attrs: { checked: false },
        content: [
          paragraph("План"),
          {
            type: "taskList",
            content: [
              { type: "taskItem", attrs: { checked: false }, content: [paragraph("Обсудить сроки")] },
            ],
          },
        ],
      },
    ],
  });
  repo.update(id, { content: doc });
  repo.addDailyTask(date, "Вода");
  repo.updateDailyBody(date, {
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [{ type: "taskItem", attrs: { checked: false }, content: [paragraph("В тексте дня")] }],
      },
    ],
  });
  const { tasks } = library(notes());
  assert.equal(tasks.length, 4);
  const task = tasks.find((t) => t.text === "Обсудить сроки")!;
  assert.ok(tasks.some((t) => t.text === "План"));
  assert.equal(tasks.find((t) => t.text === "В тексте дня")!.date, date);
  assert.equal(tasks.filter((t) => t.daily).length, 1);
  assert.ok(repo.patchTask(task, { date, checked: true, pinned: true }));
  assert.equal(repo.patchTask(task, { checked: false }), false);
  await repo.flush();
  const original = (await load()).getSnapshot().notes.find((n) => n.id === id)!;
  const updated = library([original]).tasks[1];
  assert.equal(updated.date, date);
  assert.equal(updated.checked, true);
  assert.equal(updated.pinned, true);
  assert.equal(patchTask(original, updated, { date: "2026-02-29" }), null);
  assert.equal(patchTask(original, { ...updated, text: "Другая" }, { checked: false }), null);
  const body = editorBody(original.content);
  const reopened = schema.nodeFromJSON(editorChecklist(body)).toJSON();
  assert.equal(documentKey(reopened), documentKey(body));
  assert.equal(documentKey({ ...reopened, attrs: { ...original.content.attrs, ...reopened.attrs } }), documentKey(original.content));
});

test("search uses full content, normalizes ё, filters and omits deleted notes", () => {
  const a = {
    ...newNote(),
    title: "Поездка",
    content: { type: "doc", content: [paragraph("А".repeat(900)), paragraph("Пётр #Уфа")] },
  };
  const b = { ...newNote(), title: "Петр" };
  const rows = library([a, b, { ...newNote(), title: "Петр", deletedAt: new Date().toISOString() }]).rows;
  assert.equal(searchNotes(rows, "ПЁТР")[0].note.id, b.id);
  assert.match(searchNotes(rows, "петр Уфа")[0].excerpt, /Пётр/);
  assert.equal(searchNotes(rows, "Пётр", "days").length, 0);
});

test("calendar projects civil dates and skips short months without drift", () => {
  assert.ok(occurs(plan, next));
  assert.ok(!occurs(plan, "2026-12-12"));
  assert.ok(!occurs({ ...plan, until: date }, next));
  assert.ok(!occurs({ ...plan, except: [next] }, next));
  assert.ok(!occurs({ ...plan, repeat: "weekdays" }, "2026-12-12"));
  assert.ok(occurs({ ...plan, repeat: "weekdays" }, "2026-12-14"));
  assert.ok(occurs({ ...plan, repeat: "fortnightly" }, "2026-12-25"));
  assert.ok(!occurs({ ...plan, repeat: "fortnightly" }, next));
  const monthly = { ...plan, date: "2024-01-31", repeat: "monthly" as const };
  assert.ok(!occurs(monthly, "2024-02-29"));
  assert.ok(occurs(monthly, "2024-03-31"));
  assert.equal(endsAt({ ...plan, time: "23:45" }), "00:30 +1");
  assert.equal(initialMeeting(date, new Date(2026, 11, 11, 23, 58)).date, "2026-12-12");
});

test("scheduling a retained meeting adds the new agenda once without dropping earlier notes or audio", async () => {
  const { repo, find, load } = await fixture();
  const id = repo.schedule(plan);
  const old = structuredClone(find(id).content);
  old.content![2] = paragraph("Оставляем протокол");
  repo.update(id, { content: old });
  const first = { id: uuid(), durationMs: 1200, startedAt: new Date().toISOString() };
  const last = { ...first, id: uuid(), durationMs: 1800 };
  assert.ok(repo.attachMeetingRecording(id, id, first));
  assert.ok(repo.attachMeetingRecording(id, id, last));
  repo.unschedule(id);
  const update = { ...plan, date: next, agenda: "Новый вопрос\nПроверить срок" };
  assert.equal(repo.schedule(update, id), id);
  assert.equal(repo.schedule({ ...update, time: "16:00" }, id), id);
  await repo.flush();
  const saved = (await load()).getSnapshot().notes.find((n) => n.id === id)!;
  const content = saved.content.content!;
  const meeting = content[0];
  const body = meeting.content!.filter((n) => n.type === "paragraph").map((n) => documentText(n));
  assert.deepEqual(body, ["Новый раздел", "Новый вопрос", "Проверить срок"]);
  assert.equal(meeting.attrs?.audioId, last.id);
  assert.equal(meeting.attrs?.startedAt, last.startedAt);
  assert.equal(meeting.content!.filter((n) => n.attrs?.audioId === first.id).length, 1);
  assert.equal(content.filter((n) => n.type === "meeting").length, 1);
  assert.equal(meetingBrief(saved).summary, "Оставляем протокол");
  assert.equal(eventForNote(saved)?.time, "16:00");
  schema.nodeFromJSON(saved.content).check();
});

test("rejecting an oversized assignment keeps the retained document unchanged and accepts a shorter retry", async () => {
  const { repo, find, load } = await fixture();
  const id = repo.schedule({ ...plan, agenda: undefined });
  assert.equal(repo.unschedule(id), true);
  await repo.flush();
  const before = structuredClone(find(id));
  assert.equal(repo.schedule({ ...plan, agenda: "а\n".repeat(20001) + "Конец" }, id), "");
  await repo.flush();
  assert.deepEqual(find(id), before);
  assert.deepEqual(
    (await load()).getSnapshot().notes.find((n) => n.id === id),
    before,
  );
  assert.equal(repo.schedule({ ...plan, agenda: "Оставить вопрос" }, id), id);
  const body = find(id).content.content![0].content!;
  assert.equal(body.length, 1);
  assert.equal(documentText(body[0]), "Оставить вопрос");
});

test("a stale deletion confirmation cannot archive a renamed note or newly edited day", async () => {
  const { repo, find } = await fixture();
  const id = repo.create();
  const before = find(id);
  repo.update(id, { content: { type: "doc", attrs: { editorVersion: 2 }, content: [paragraph("Обновление")] } });
  assert.equal(repo.trashNote(id, before), false);
  assert.equal(documentText(find(id).content), "Обновление");
  const day = repo.ensureDaily(date);
  const empty = find(day);
  repo.appendDailyCapture(date, "Новый текст");
  assert.equal(repo.trashNote(day, empty), false);
  assert.equal(repo.getSnapshot().trash.length, 0);
  assert.equal(repo.trashNote(day, find(day)), true);
  const [archived] = repo.getSnapshot().trash;
  assert.equal(repo.restoreTrash(archived.id), true);
  assert.match(documentText(find(day).content), /Новый текст/);
});

test("a future occurrence is only created on a real edit, preserving neighbours and the original slot", async () => {
  const { repo, notes, find, load } = await fixture();
  const id = repo.schedule(plan);
  const doc = structuredClone(find(id).content);
  doc.content![4] = paragraph("Принести материалы");
  repo.update(id, { content: doc });
  const root = structuredClone(find(id).content);
  const event = agendaIndex(notes()).on(next)[0];
  const draft = occurrenceDraft(event);
  assert.equal(draft.repeat, "none");
  assert.equal(repo.editOccurrence(event, draft), true);
  assert.equal(notes().length, 1);
  assert.equal(repo.editOccurrence(event, { ...draft, repeat: "weekly" }), false);
  const moved = "2026-12-19";
  assert.equal(repo.editOccurrence(event, { ...draft, title: "Только эта встреча", date: moved }), true);
  assert.equal(repo.editOccurrence(event, { ...draft, time: "15:00" }), false);
  assert.equal(notes().length, 2);
  assert.equal(agendaIndex(notes()).on(next).length, 0);
  const slot = agendaIndex(notes()).on(moved)[0];
  assert.equal(slot.note.id, slotId(id, next));
  assert.equal(slot.occurrence, next);
  assert.equal(slot.title, "Только эта встреча");
  assert.match(documentText(slot.note.content), /Принести материалы/);
  const recording = { id: uuid(), durationMs: 1200, startedAt: new Date().toISOString() };
  repo.attachMeetingRecording(slot.note.id, slot.note.id, recording);
  assert.equal(repo.editOccurrence(slot, { ...slot, time: "16:00" }), false);
  const current = agendaIndex(notes()).on(moved)[0];
  assert.equal(repo.editOccurrence(current, { ...current, time: "16:00" }), true);
  assert.deepEqual(find(id).content, root);
  await repo.flush();
  const saved = agendaIndex((await load()).getSnapshot().notes);
  assert.equal(saved.on(next).length, 0);
  const [meeting] = saved.on(moved);
  assert.equal(saved.on(moved).length, 1);
  assert.equal(meeting.time, "16:00");
  assert.equal(meeting.occurrence, next);
  assert.equal(meeting.note.content.content![0].attrs?.audioId, recording.id);
  assert.equal(saved.on("2026-12-25")[0].time, plan.time);
});

test("series changes require explicit scope and stale properties cannot overwrite a newer meeting", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.schedule(plan);
  const root = agendaIndex(notes()).on(date)[0];
  const before = agendaIndex(notes()).on(next)[0];
  assert.equal(repo.editOccurrence(root, { ...plan, time: "12:00" }), false);
  assert.equal(eventForNote(find(id))!.time, plan.time);
  assert.equal(repo.editOccurrence(root, { ...plan, time: "12:00" }, true), true);
  assert.equal(repo.editOccurrence(before, { ...occurrenceDraft(before), time: "16:00" }), false);
  assert.equal(notes().length, 1);
  assert.equal(agendaIndex(notes()).on(next)[0].time, "12:00");
  const single = repo.schedule({ ...plan, date: next, repeat: "none" });
  const occurrence = eventForNote(find(single))!;
  assert.equal(repo.editOccurrence(occurrence, { ...occurrence, time: "18:00" }), true);
  assert.equal(repo.editOccurrence(occurrence, { ...occurrence, time: "14:00" }), false);
  assert.equal(eventForNote(find(single))!.time, "18:00");
  assert.equal(eventForNote(find(id))!.time, "12:00");
});

test("a stale meeting sheet cannot replace a newer schedule on the same document", async () => {
  const { repo, find } = await fixture();
  const id = repo.create();
  const shown = find(id);
  assert.equal(repo.schedule(plan, id, shown), id);
  const updated = find(id);
  assert.equal(repo.schedule({ ...plan, repeat: "none" }, id, shown), "");
  assert.deepEqual(find(id), updated);
  assert.equal(repo.schedule({ ...plan, time: "15:00" }, id, updated), id);
  assert.equal(repo.schedule({ ...plan, time: "16:00" }, id, updated), "");
  assert.equal(eventForNote(find(id))?.time, "15:00");
});

test("a stale meeting removal cannot cancel a new series or change a trashed document", async () => {
  const { repo, find } = await fixture();
  const id = repo.schedule({ ...plan, repeat: "none" });
  const shown = find(id);
  assert.equal(repo.schedule(plan, id), id);
  const updated = find(id);
  assert.equal(repo.unschedule(id, shown), false);
  assert.deepEqual(find(id), updated);
  assert.ok(repo.trashNote(id));
  assert.equal(repo.unschedule(id, updated), false);
  assert.ok(repo.restoreTrash(id));
  assert.equal(eventForNote(find(id))?.repeat, "weekly");
});

for (const state of ["opened", "moved", "excluded"] as const) {
  test("a series start cannot replace an occurrence that was " + state, async () => {
    const { repo, notes, find } = await fixture();
    const id = repo.schedule(plan);
    const child = repo.openOccurrence(agendaIndex(notes()).on(next)[0]);
    if (state === "moved") {
      assert.equal(repo.schedule({ ...plan, date: "2026-12-19", repeat: "none" }, child), child);
    } else if (state === "excluded") assert.ok(repo.unschedule(child));
    const root = eventForNote(find(id))!;
    const before = notes();
    assert.equal(repo.editOccurrence(root, { ...root, date: next }, true), false);
    assert.deepEqual(notes(), before);
    assert.equal(repo.editOccurrence(root, { ...root, date: "2026-12-25" }, true), true);
    assert.equal(agendaIndex(notes()).on("2026-12-25")[0].note.id, id);
  });
}

test("a hidden series root can still be edited from its document", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.schedule({ ...plan, except: [date] });
  assert.equal(agendaIndex(notes()).on(date).length, 0);
  const root = eventForNote(find(id))!;
  assert.equal(repo.schedule({ ...root, time: "15:00" }, id, root.note), id);
  assert.equal(agendaIndex(notes()).on(next)[0].time, "15:00");
  assert.equal(repo.unschedule(id, find(id)), true);
});

test("one meeting per occurrence, carry only preparation, reschedule just one and retain audio", async () => {
  const { repo, notes, find, load } = await fixture();
  const id = repo.schedule(plan);
  const doc = structuredClone(find(id).content);
  doc.content![2] = paragraph("Выбрали вариант А");
  doc.content![4] = paragraph("Проверить вариант Б");
  repo.update(id, { content: doc });
  assert.equal(meetingBrief(find(id)).summary, "Выбрали вариант А");
  const agenda = agendaIndex(notes());
  const following = agenda.nearby(agenda.on(date)[0], 1)!;
  assert.equal(following.date, next);
  assert.equal(agenda.on(next).length, 1);
  assert.equal(notes().length, 1);
  const second = repo.openOccurrence(following);
  assert.equal(second, slotId(id, next));
  assert.equal(repo.openOccurrence(following), second);
  assert.equal(noteParentId(find(second)), id);
  assert.match(documentText(find(second).content), /Проверить вариант Б/);
  assert.doesNotMatch(documentText(find(second).content), /Выбрали вариант А/);
  const recording = { id: uuid(), durationMs: 1200, startedAt: new Date().toISOString() };
  repo.attachMeetingRecording(second, second, recording);
  repo.schedule({ ...plan, date: "2026-12-19", repeat: "none" }, second);
  assert.equal(find(second).content.content![0].attrs?.audioId, recording.id);
  assert.equal(agendaIndex(notes()).on(next).length, 0);
  assert.equal(agendaIndex(notes()).on("2026-12-19").length, 1);
  assert.equal(agendaIndex(notes()).nearby(eventForNote(find(second))!, -1)!.note.id, id);
  repo.unschedule(second);
  await repo.flush();
  const saved = (await load()).getSnapshot().notes;
  assert.equal(agendaIndex(saved).on(next).length, 0);
  assert.equal(agendaIndex(saved).on("2026-12-25").length, 1);
  assert.equal(saved.find((n) => n.id === second)?.content.content![0].attrs?.audioId, recording.id);
});

test("an unscheduled occurrence can start its own series without sharing future notes with its former parent", async () => {
  const { repo, notes, find, load } = await fixture();
  const first = repo.schedule(plan);
  const former = repo.openOccurrence(agendaIndex(notes()).on(next)[0]);
  repo.unschedule(former);
  repo.schedule({ ...plan, date: next, title: "Новый проект" }, former);
  const later = "2026-12-25";
  const parallel = agendaIndex(notes()).on(later);
  assert.equal(parallel.length, 2);
  const a = repo.openOccurrence(parallel.find((item) => item.rootId === first)!);
  const b = repo.openOccurrence(parallel.find((item) => item.rootId === former)!);
  assert.notEqual(a, b);
  assert.equal(eventForNote(find(a))?.rootId, first);
  assert.equal(eventForNote(find(b))?.rootId, former);
  await repo.flush();
  const index = agendaIndex((await load()).getSnapshot().notes);
  assert.deepEqual(new Set(index.on(later).map((e) => e.note.id)), new Set([a, b]));
  assert.ok(index.on(later).every((e) => !e.virtual));
});

test("tree handles deep branches, collapsed roots, orphans and cycles linearly", () => {
  const notes = Array.from({ length: 10000 }, (_, i) => ({
    id: String(i),
    parentId: String(i - 1),
    updatedAt: "",
    title: String(i),
  }));
  assert.equal(noteTree(notes, new Set()).entries.length, notes.length);
  notes[0].parentId = "9999";
  assert.equal(noteTree(notes, new Set(["2"])).entries.length, 3);
});

test("deleting an opened occurrence skips just that slot and undo restores it once", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.schedule(plan);
  const event = agendaIndex(notes()).on(next)[0];
  const child = repo.openOccurrence(event);
  repo.remove(child);
  assert.deepEqual(agendaIndex(notes()).on(next), []);
  assert.deepEqual(eventForNote(find(id))!.except, [next]);
  repo.restore(child);
  assert.equal(agendaIndex(notes()).on(next).length, 1);
  assert.equal(agendaIndex(notes()).on(next)[0].note.id, child);
  assert.deepEqual(eventForNote(find(id))!.except, []);
});
test("multi-day repeats skip alternating weeks and leap years remain navigable", async () => {
  const twice = { ...plan, weekdays: "15", repeat: "fortnightly" as const };
  assert.equal(occurs(twice, "2026-12-14"), false);
  assert.equal(occurs(twice, "2026-12-21"), true);
  assert.equal(occurs(twice, "2026-12-25"), true);
  const { repo, notes } = await fixture();
  repo.schedule({ ...plan, date: "2024-02-29", repeat: "yearly" });
  const index = agendaIndex(notes());
  assert.equal(index.on("2025-02-28").length, 0);
  assert.equal(index.nearby(index.events[0], 1)?.date, "2028-02-29");
});
test("two first offline edits to one meeting merge their separate sections", async () => {
  const { mergeNotes } = await import("../src/merge");
  const { repo, notes, find } = await fixture();
  const root = repo.schedule(plan);
  const child = repo.openOccurrence(agendaIndex(notes()).on(next)[0]);
  const a = structuredClone(find(child)),
    b = structuredClone(a);
  a.content.content![2] = paragraph("Обсудили дорожную карту");
  b.content.content![4] = paragraph("Пересчитать бюджет");
  assert.equal(meetingBrief(mergeNotes(null, a, b)).summary, "Обсудили дорожную карту");
  assert.equal(meetingBrief(mergeNotes(null, b, a)).next, "Пересчитать бюджет");
  const original = find(root);
  const x = structuredClone(original),
    y = structuredClone(original);
  x.content.attrs!.exceptDates = "2026-12-25";
  y.content.attrs!.exceptDates = next;
  assert.deepEqual(eventForNote(mergeNotes(original, x, y))?.except, [next, "2026-12-25"]);
});

test("meeting reminders stay local, omit all-day slots, respect exceptions, deduplicate and stay bounded", async () => {
  const { repo, notes } = await fixture();
  const id = repo.schedule({ ...plan, repeat: "daily", except: [next] });
  repo.schedule({ ...plan, title: "Личное", repeat: "none" });
  repo.schedule({ ...plan, title: "Праздник", time: "00:00", minutes: 1440, repeat: "daily" });
  const index = agendaIndex(notes());
  const alerts = meetingAlerts(index, 10, new Date(date + "T09:18:00"));
  assert.equal(alerts.length, 48);
  assert.equal(alerts[0].at, new Date(date + "T09:20:00").getTime());
  assert.equal(alerts.filter((a) => a.date === date).length, 1);
  assert.equal(alerts.filter((a) => a.date === next).length, 0);
  assert.ok(!JSON.stringify(alerts).includes(id));
  assert.ok(!JSON.stringify(alerts).includes("Личное"));
  assert.equal(meetingAlerts(index, 15, new Date(date + "T09:18:00"))[0].date, "2026-12-12");
});

test("capture link decodes only explicit short drafts for manual review", () => {
  assert.equal(captureLink("doompile://capture"), "");
  assert.equal(
    captureLink("doompile://capture?text=" + encodeURIComponent("Очередь + дела")),
    "Очередь + дела",
  );
  for (const url of [
    "https://example.test",
    "doompile://capture?send=1",
    "doompile://capture?text=%FF",
    "doompile://capture?text=%00",
    "doompile://capture?text=" + "x".repeat(9000),
  ])
    assert.equal(captureLink(url), null);
});

test("scheduling a long note keeps previous paragraphs and detects cross-midnight collisions", async () => {
  const { repo, find, notes } = await fixture();
  const id = repo.createFromDraft(date, "Задачи отдела\nБюджет на следующий год");
  repo.schedule({ ...plan, time: "23:50" }, id);
  assert.match(documentText(find(id).content), /Бюджет на следующий год/);
  const index = agendaIndex(notes());
  assert.equal(overlaps(index, { ...plan, time: "23:05" }).length, 0);
  assert.equal(overlaps(index, { ...plan, date: "2026-12-12", time: "00:10" }).length, 1);
  assert.equal(overlaps(index, { ...plan, time: "23:50" }, eventForNote(find(id))!).length, 0);
  repo.unschedule(id);
  assert.match(documentText(find(id).content), /Бюджет на следующий год/);
});

test("a task can lose its due date, keep its source and be renamed without flattening nested tasks", async () => {
  const { repo, notes } = await fixture();
  repo.addDailyTask(date, "Написать", { undated: true, pinned: true });
  const task = library(notes()).tasks[0];
  assert.equal(task.date, null);
  assert.equal(task.sourceDay, date);
  assert.equal(task.pinned, true);
  assert.ok(repo.patchTask(task, { text: "Ответить Анне", date: next }));
  assert.ok(!repo.patchTask(task, { text: "Позвонить" }));
  const edited = library(notes()).tasks[0];
  assert.equal(edited.text, "Ответить Анне");
  assert.equal(edited.date, next);
  assert.equal(edited.noteId, task.noteId);
});

test("Only promoted items enter the board, and a change of kind preserves the whole task page", async () => {
  const { repo, notes, find, load } = await fixture();
  const id = repo.createFromDraft(date, "Список");
  const taskId = uuid();
  const toggle = (checkOnly: boolean) => repo.update(id, { content: {
    ...find(id).content, content: [find(id).content.content![0], { type: "taskList", content: [
      { type: "taskItem", attrs: { checkOnly: true }, content: [paragraph("Молоко")] },
      { type: "taskItem", attrs: { checkOnly, taskId }, content: [paragraph("Проверить срок")] },
    ] }],
  } });
  toggle(true);
  assert.equal(library(notes()).tasks.length, 0);
  toggle(false);
  const [task] = library(notes()).tasks;
  assert.equal(task.text, "Проверить срок");
  const page = repo.openTask(task);
  const file = { fileId: uuid(), name: "План.pdf", size: 125 };
  const editor = editorBody(find(page).content);
  assert.ok(repo.addActivity(page, "Подтвердили", [file], "result"));
  repo.update(page, { content: { ...editor, content: [editor.content![0], paragraph("Описание")] } });
  const entries = () => find(page).content.attrs!.activity;
  assert.equal(entries()[0].files[0].name, file.name);
  assert.equal(editorBody(find(page).content).attrs?.activity, undefined);
  assert.equal(repo.patchTask(library(notes()).tasks[0], { status: "doing" }), true);
  assert.equal(entries()[1].to, "doing");
  assert.equal(entries().length, 2);
  assert.equal(repo.addActivity(id, "Посторонняя запись"), false);
  assert.equal(repo.addActivity(page, "  "), false);
  toggle(true);
  assert.equal(library(notes()).tasks.length, 0);
  assert.equal(patchTask(find(id), task, { checked: true }), null);
  toggle(false);
  const sub = repo.createTask("Согласовать", {}, page);
  const info = noteContext(find(id), noteRelations(library(notes())), date)?.inline?.[taskId];
  assert.equal(info?.preview, "Описание");
  assert.equal(info?.subtasks[0].id, sub);
  await repo.flush();
  const restored = (await load()).getSnapshot().notes;
  const again = library(restored);
  assert.equal(again.tasks.length, 2);
  assert.equal(again.tasks.find(t => t.taskId === taskId)?.pageId, page);
  assert.equal(restored.find(n => n.id === page)?.content.attrs?.activity[0].files[0].fileId, file.fileId);
});

test("Restoring a ticket's body keeps later comments and records the restored status", async () => {
  const { repo, notes, find } = await fixture();
  const id = repo.createTask("Черновик", {});
  const original = checkpoint(find(id));
  assert.ok(repo.patchTask(library(notes()).tasks[0], { text: "Финал", status: "done" }));
  const file = { fileId: uuid(), name: "Оценка.csv", size: 15 };
  assert.ok(repo.addActivity(id, "Уточнение", [file]));
  repo.restoreVersion(id, original);
  const restored = find(id);
  assert.equal(restored.title, "Черновик");
  assert.equal(restored.content.attrs?.taskStatus, "todo");
  const entries = restored.content.attrs!.activity;
  assert.equal(entries.length, 3);
  assert.equal(entries[0].to, "done");
  assert.equal(entries[1].text, "Уточнение");
  assert.equal(entries[1].files[0].fileId, file.fileId);
  assert.equal(entries[2].from, "done");
  assert.equal(entries[2].to, "todo");
});

test("Board order survives filtering and reload without moving the inline source or changing the task list", async () => {
  const { betweenCards, compareCards, validRank } = await import("../src/board-order");
  const { repo, notes, find, load } = await fixture();
  const id = repo.createFromDraft(date, "Отчёт");
  const taskId = uuid();
  repo.update(id, { content: { ...find(id).content, content: [find(id).content.content![0], {
    type: "taskList", content: [{ type: "taskItem", attrs: { taskId }, content: [paragraph("Бюджет")] }],
  }] } });
  const a = repo.createTask("Смета", { date: "2030-01-11", status: "doing" });
  const b = repo.createTask("Расходы", { date: "2030-01-12", status: "doing" });
  const tasks = () => library(notes()).tasks;
  const left = tasks().find(t => t.key === a)!;
  let right = tasks().find(t => t.key === b)!;
  const inline = tasks().find(t => t.taskId === taskId)!;
  const rank = betweenCards(left, right);
  assert.ok(validRank(rank));
  assert.equal(repo.patchTask(inline, { status: "doing", boardRank: rank }), true);
  let ordered = tasks().sort(compareCards);
  assert.deepEqual(ordered.map(t => t.text), ["Смета", "Бюджет", "Расходы"]);
  const page = ordered[1].pageId!;
  assert.ok(page);
  assert.equal(find(page).content.attrs!.activity[0].to, "doing");
  const before = find(id);
  assert.equal(repo.patchTask(ordered[1], { boardRank: betweenCards(undefined, left) }), true);
  assert.equal(find(id), before);
  assert.equal(find(page).content.attrs!.activity.length, 1);
  assert.equal(repo.patchTask(left, { boardRank: "invalid!" }), false);
  await repo.flush();
  ordered = library((await load()).getSnapshot().notes).tasks.sort(compareCards);
  assert.deepEqual(ordered.map(t => t.text), ["Бюджет", "Смета", "Расходы"]);
  for (let i = 0; i < 150; i++) {
    const rank = betweenCards(left, right);
    assert.ok(validRank(rank));
    const between = { ...inline, boardRank: rank };
    assert.ok(compareCards(left, between) < 0 && compareCards(between, right) < 0);
    right = between;
  }
});

test("The first change to an unopened board card already belongs to that card's timeline", async () => {
  const { repo, notes, find, load } = await fixture();
  const id = repo.createFromDraft(date, "Спринт"), taskId = uuid(), secondId = uuid();
  const board = (doing: boolean) => repo.update(id, { content: {
    ...find(id).content, content: [find(id).content.content![0], { type: "taskList", attrs: { board: true }, content: [
      { type: "taskItem", attrs: { taskId, inProgress: doing }, content: [paragraph("Обновить макет")] },
      { type: "taskItem", attrs: { taskId: secondId }, content: [paragraph("Выпустить сборку")] },
    ] }],
  } });
  board(false);
  assert.equal(library(notes()).tasks.filter(t => t.pageId).length, 0);
  board(true);
  board(true);
  const inline = library(notes()).tasks.find(t => t.taskId === taskId)!;
  assert.equal(repo.openTask(inline), taskId);
  const first = find(taskId).content.attrs!.activity;
  assert.deepEqual(first.map(({from,to}: {from: string; to: string}) => [from,to]), [["todo","doing"]]);
  const second = library(notes()).tasks.find(t => t.taskId === secondId)!;
  assert.ok(repo.patchTask(second, { checked: true }));
  assert.equal(find(secondId).content.attrs!.activity[0].to, "done");
  await repo.flush();
  assert.equal(library((await load()).getSnapshot().notes).tasks.length, 2);
});

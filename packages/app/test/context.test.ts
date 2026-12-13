import { documentLinks, linkRanges, webLink } from "../../editor/src/external-links";
import { test } from "node:test";
import assert from "node:assert/strict";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import { BlockDocument, fitsDocumentTree } from "../../editor/src/blocks";
import { Audio, Meeting, MeetingLink, NoteLink } from "../../editor/src/media";
import { documentKey } from "../../editor/src/document-key";
import { NotesRepository } from "../src/repository";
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
  occurs,
  paragraph,
  slotId,
} from "../src/agenda";
import { DailySessionStore } from "../src/drafts";
import {
  library,
  libraryOutline,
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
  const other = newNote();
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
  assert.equal(documentKey(schema.nodeFromJSON(original.content).toJSON()), documentKey(original.content));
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

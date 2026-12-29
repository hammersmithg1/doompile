import { test } from "node:test";
import assert from "node:assert/strict";
import { agendaIndex, eventForNote, meetingDocument, paragraph, type MeetingDraft } from "../src/agenda";
import { calendarNote, calendarProjection, calendarWrite, dayStart, withCalendar, type CalendarWrite, type DeviceEvent } from "../src/calendar-events";
import { CalendarSync, type CalendarBridge } from "../src/calendar-sync";
import { addDays, localDateKey } from "../src/daily";
import { newNote, uuid, type Note, type Storage } from "../src/model";
import { noteURL } from "../src/note-link";
import { NotesRepository } from "../src/repository";

const day = "2026-03-08";
const plan: MeetingDraft = {
  title: "Тема встречи", date: day, time: "09:30", minutes: 45, repeat: "none", agenda: "Приватная повестка",
};
const incoming = (patch: Partial<DeviceEvent> = {}): DeviceEvent => ({
  id: uuid(), title: "Внешнее событие", calendar: "Из календаря",
  start: new Date(day + "T09:30").getTime(), end: new Date(day + "T10:15").getTime(), allDay: false, ...patch,
});
const index = (notes: Note[], rows: DeviceEvent[]) =>
  withCalendar(agendaIndex(notes), notes, rows, dayStart(addDays(day, -1)), dayStart(addDays(day, 8)));

class Disk implements Storage {
  values = new Map<string, string>();
  async getItem(key: string) { return this.values.get(key) ?? null; }
  async setItem(key: string, value: string) { this.values.set(key, value); }
}

class Calendar implements CalendarBridge {
  granted = true;
  unavailable = false;
  calendars = [{ id: "local", title: "Личный", source: "Устройство" }, { id: "other", title: "Другой", source: "" }];
  authorizations: boolean[] = [];
  writes: CalendarWrite[] = [];
  reads: [number, number][] = [];
  rows = [incoming()];
  disconnected = 0;
  async authorize(request: boolean) {
    this.authorizations.push(request);
    return { granted: this.granted, calendars: this.calendars };
  }
  async events(start: number, end: number) {
    this.reads.push([start, end]);
    return this.rows;
  }
  async save(event: CalendarWrite) {
    if (this.unavailable) throw new Error("Секретные данные провайдера");
    this.writes.push(event);
    return event.identifier ?? "saved-" + this.writes.length;
  }
  async disconnect() { this.disconnected++; }
}

async function setup(storage = new Disk(), bridge = new Calendar(), key = "workspace") {
  const repository = new NotesRepository(storage, key);
  await repository.load();
  const sync = new CalendarSync(repository, bridge);
  const stop = sync.start();
  await sync.refresh();
  return { storage, repository, sync, bridge, stop };
}

test("calendar defaults off, a denied request never reads events and enabled read-only never writes", async () => {
  const { repository, sync, bridge, storage, stop } = await setup();
  assert.deepEqual(bridge.authorizations, []);
  repository.schedule(plan);
  bridge.granted = false;
  await sync.connect();
  assert.deepEqual(bridge.authorizations, [true]);
  assert.equal(bridge.reads.length, 0);
  assert.equal(sync.getSnapshot().denied, true);
  assert.equal(await storage.getItem("doompile:calendar:workspace"), null);
  bridge.granted = true;
  await sync.connect();
  assert.equal(sync.getSnapshot().events.length, 1);
  assert.equal(repository.getSnapshot().notes.length, 1);
  repository.schedule(plan);
  await sync.refresh();
  assert.deepEqual(bridge.writes, []);
  assert.equal(sync.getSnapshot().target, undefined);
  const previous = sync.getSnapshot().start;
  sync.showMonth("2037-01");
  await sync.refresh();
  assert.notEqual(previous, sync.getSnapshot().start);
  assert.ok(sync.getSnapshot().start < dayStart("2037-01-01"));
  assert.ok(sync.getSnapshot().end > dayStart("2037-02-01"));
  bridge.granted = false;
  await sync.refresh();
  assert.equal(sync.getSnapshot().events.length, 0);
  assert.equal(sync.getSnapshot().denied, true);
  await sync.disconnect();
  assert.equal(sync.getSnapshot().enabled, false);
  assert.equal(bridge.disconnected, 1);
  assert.equal(await storage.getItem("doompile:calendar:workspace"), "");
  assert.equal(repository.getSnapshot().notes.length, 2);
  stop();
});

test("a local meeting in a synced person's note is not an imported calendar event", async () => {
  const { repository, sync, bridge, stop } = await setup();
  try {
    await sync.connect();
    await sync.select("local");
    const id = uuid();
    repository.syncContactNames(new Map([[id, "Лена"]]));
    assert.equal(repository.schedule(plan, id), id);
    await sync.refresh();
    assert.deepEqual(bridge.writes.map(write => [write.link, write.title]), [[noteURL(id, id), "Встреча"]]);
  } finally { stop(); }
});

test("only new local plans are exported, rescheduling updates the same ID and importing never echoes", async () => {
  const { repository, sync, bridge, storage, stop } = await setup();
  const previous = repository.schedule(plan);
  await sync.connect();
  await sync.select("local");
  repository.schedule({ ...plan, time: "10:00" }, previous);
  const imported = newNote();
  imported.content = meetingDocument(imported.id, plan);
  imported.content.attrs!.importKey = imported.id;
  assert.equal(repository.importNotes([imported]), 1);
  const id = repository.schedule(plan);
  await sync.refresh();
  assert.deepEqual(bridge.writes, [{
    title: "Встреча", target: "local", link: noteURL(id, id),
    start: incoming().start, end: incoming().end, allDay: false, repeat: "none",
  }]);
  assert.equal(sync.getSnapshot().saved, true);
  await sync.select("local", true);
  repository.schedule({ ...plan, repeat: "fortnightly", weekdays: "135", until: "2026-05-01" }, id);
  const root = agendaIndex(repository.getSnapshot().notes).series.get(id)!;
  assert.ok(root);
  const future = agendaIndex(repository.getSnapshot().notes).on("2026-03-16").find((slot) => slot.rootId === id);
  assert.ok(future?.virtual);
  assert.ok(repository.openOccurrence(future));
  await sync.refresh();
  assert.equal(bridge.writes.length, 2);
  assert.deepEqual(bridge.writes[1], {
    ...bridge.writes[0], identifier: "saved-1", title: plan.title,
    repeat: "fortnightly", weekdays: "135", until: new Date("2026-05-01T23:59:59").getTime(),
  });
  const prefs = (await storage.getItem("doompile:calendar:workspace"))!;
  assert.doesNotMatch(prefs, /Тема|Личный|Внешнее|Приватная|doompile:\/\//);
  assert.doesNotMatch(JSON.stringify(bridge.writes), /Приватная/);
  stop();
  const again = await setup(storage, bridge);
  assert.equal(again.sync.getSnapshot().titles, true);
  assert.equal(bridge.authorizations.filter(Boolean).length, 1);
  assert.equal(bridge.writes.length, 2);
  again.stop();
  const another = await setup(storage, bridge, "other-account");
  assert.equal(another.sync.getSnapshot().enabled, false);
  another.stop();
});

test("final recording exports once, independent meeting blocks have their own links and planned audio stays attached", async () => {
  const { repository, sync, bridge, stop } = await setup();
  await sync.connect();
  await sync.select("local");
  const recording = { id: uuid(), startedAt: new Date().toISOString(), durationMs: 1800, title: "Разговор" };
  const id = repository.openLiveMeeting(recording.id, recording.startedAt);
  assert.ok(id);
  await sync.refresh();
  assert.equal(bridge.writes.length, 0);
  const today = localDateKey(new Date(recording.startedAt));
  assert.equal(repository.createDailyMeeting(today, recording), id);
  assert.equal(repository.createDailyMeeting(today, recording), id);
  const userNote = repository.create();
  const block = uuid();
  repository.update(userNote, {
    content: {
      type: "doc", attrs: { editorVersion: 2 },
      content: [paragraph("Секретный текст"), meetingDocument(block, plan).content![0], paragraph()],
    },
  });
  const nested = { ...recording, id: uuid(), durationMs: 125000 };
  assert.ok(repository.attachMeetingRecording(userNote, block, nested));
  assert.ok(repository.attachMeetingRecording(userNote, block, nested));
  const scheduled = repository.schedule(plan);
  assert.ok(repository.attachMeetingRecording(scheduled, scheduled, { ...recording, id: uuid() }));
  await sync.refresh();
  assert.deepEqual(bridge.writes.map((event) => event.link), [
    noteURL(id, id), noteURL(userNote, block), noteURL(scheduled, scheduled),
  ]);
  assert.equal(bridge.writes[0].end - bridge.writes[0].start, 60000);
  assert.equal(bridge.writes[1].end - bridge.writes[1].start, 125000);
  assert.equal(bridge.writes[2].end - bridge.writes[2].start, plan.minutes * 60000);
  assert.doesNotMatch(JSON.stringify(bridge.writes), /Секретный|Разговор|Тема|Приватная|audio/);
  const old = { ...recording, id: uuid(), startedAt: "2001-01-03T12:00:00.000Z" };
  assert.ok(repository.createDailyMeeting(localDateKey(new Date(old.startedAt)), old));
  await sync.refresh();
  assert.equal(bridge.writes.length, 3, "recovery before opt-in must not disclose a past recording");
  stop();
});

test("two recorded blocks in one Daily page open their own links and export only their own titles", async () => {
  const { repository, sync, bridge, stop } = await setup();
  await sync.connect();
  await sync.select("local", true);
  const today = localDateKey();
  const id = repository.ensureDaily(today);
  const blocks = [uuid(), uuid()].map((blockId, i) =>
    meetingDocument(blockId, { ...plan, title: "Тема " + i }).content![0]);
  repository.updateDailyBody(today, {
    type: "doc", attrs: { editorVersion: 2 },
    content: [paragraph("Личная запись"), ...blocks, paragraph()],
  });
  for (const block of blocks) {
    assert.ok(repository.attachMeetingRecording(id, block.attrs!.id, {
      id: uuid(), startedAt: new Date().toISOString(), durationMs: 180000,
    }));
  }
  await sync.refresh();
  assert.deepEqual(bridge.writes.map(({ title, link }) => [title, link]),
    blocks.map(({ attrs }) => [attrs!.title, noteURL(id, attrs!.id)]));
  const echoes = bridge.writes.map(({ link }) => incoming({ link, title: "Встреча" }));
  const projected = index(repository.getSnapshot().notes, echoes).on(day);
  assert.deepEqual(projected.map(({ title, calendar }) => [title, calendar?.noteId, calendar?.meetingId]),
    blocks.map(({ attrs }) => [attrs!.title, id, attrs!.id]));
  stop();
});

test("an interrupted export resumes after relaunch without disclosing native failures or moving pending items", async () => {
  const { repository, sync, bridge, storage, stop } = await setup();
  await sync.connect();
  await sync.select("local");
  bridge.unavailable = true;
  const id = repository.schedule(plan);
  await sync.refresh();
  assert.match(sync.getSnapshot().error!, /Встреча/);
  assert.doesNotMatch(JSON.stringify(sync.getSnapshot()), /Секретные/);
  assert.equal(bridge.writes.length, 0);
  stop();
  bridge.unavailable = false;
  const next = await setup(storage, bridge);
  assert.deepEqual(bridge.writes.map((event) => event.link), [noteURL(id, id)]);
  bridge.unavailable = true;
  next.repository.schedule(plan);
  await next.sync.refresh();
  await next.sync.select("other");
  bridge.unavailable = false;
  await next.sync.refresh();
  assert.equal(bridge.writes.length, 1);
  await next.sync.disconnect();
  next.repository.schedule(plan);
  await next.sync.refresh();
  assert.equal(bridge.writes.length, 1);
  next.stop();
});

test("a late calendar response cannot bring events back after disconnect or session switch", async () => {
  const { sync, bridge, stop } = await setup();
  await sync.connect();
  let resolve!: (value: DeviceEvent[]) => void;
  let entered!: () => void;
  const started = new Promise<void>((ready) => { entered = ready; });
  bridge.events = async () => new Promise<DeviceEvent[]>((ready) => { resolve = ready; entered(); });
  const refreshing = sync.refresh();
  await started;
  const disconnect = sync.disconnect();
  assert.deepEqual(sync.getSnapshot().events, []);
  resolve([incoming()]);
  await Promise.all([refreshing, disconnect]);
  assert.deepEqual(sync.getSnapshot().events, []);
  assert.equal(sync.getSnapshot().enabled, false);
  stop();
});

test("external events stay transient until explicitly saved, moved and deleted slots retain their minutes", async () => {
  const { repository, sync, bridge, stop } = await setup();
  await sync.connect();
  await sync.select("local");
  const row = incoming();
  const initial = index([], [row, row]);
  assert.deepEqual(initial.events, []);
  assert.equal(initial.on(day).length, 1);
  assert.equal(initial.on(day)[0].calendar?.noteId, undefined);
  assert.equal(repository.getSnapshot().notes.length, 0);
  const minutes = calendarNote(initial.on(day)[0]);
  assert.equal(repository.importNotes([minutes]), 1);
  assert.equal(repository.importNotes([minutes]), 0);
  const note = repository.getSnapshot().notes[0];
  assert.equal(note.title, row.title);
  assert.equal(eventForNote(note), null);
  const moved = { ...row, start: row.start + 3600000, end: row.end + 3600000, title: "Перенос" };
  const updated = index([note], [moved]).on(day);
  assert.equal(updated[0].calendar?.noteId, note.id);
  assert.equal(updated[0].title, "Перенос");
  assert.equal(updated[0].time, "10:30");
  assert.throws(() => calendarNote(updated[0]));
  assert.ok(repository.attachMeetingRecording(note.id, note.id, { id: uuid(), startedAt: new Date().toISOString(), durationMs: 1500 }));
  await sync.refresh();
  assert.equal(bridge.writes.length, 0);
  assert.equal(index([note], []).on(day).length, 0);
  assert.equal(repository.getSnapshot().notes[0].title, row.title);
  assert.equal(repository.schedule(plan, note.id), note.id);
  await sync.refresh();
  assert.equal(bridge.writes.length, 0, "editing imported minutes must not publish the source as a new event");
  assert.equal(index(repository.getSnapshot().notes, [row]).on(day).length, 1);
  await sync.disconnect();
  assert.equal(repository.getSnapshot().notes.length, 1);
  stop();
});

test("ICS, exported meetings and other-account links never echo as new appointments", () => {
  const note = newNote();
  note.content = meetingDocument(note.id, plan);
  note.title = plan.title;
  const own = incoming({ link: noteURL(note.id, note.id) });
  const other = incoming({ link: noteURL(uuid(), uuid()) });
  assert.equal(index([note], [own, other]).on(day).length, 1);
  note.content.attrs!.importKey = note.id;
  const fallback = incoming({ title: plan.title });
  assert.equal(index([note], [incoming({ icsId: note.id }), fallback]).on(day).length, 1);
  assert.equal(index([note], [incoming({ title: plan.title + " 2" })]).on(day).length, 2);
  delete note.content.attrs!.eventDate;
  const linked = index([note], [own]).on(day)[0];
  assert.equal(linked.calendar?.noteId, note.id);
  assert.equal(linked.calendar?.meetingId, note.id);
});

test("all-day and overnight slots use local day boundaries across daylight saving changes", () => {
  const next = addDays(day, 1);
  const allDay = incoming({ start: dayStart(day), end: dayStart(next), allDay: true });
  const late = incoming({ start: dayStart(next) - 600000, end: dayStart(next) + 3600000 });
  const combined = index([], [late, allDay, incoming({ start: NaN }), incoming({ end: 0 }), incoming({ id: "invalid" })]);
  assert.deepEqual(combined.on(day).map((item) => [item.time, item.minutes]), [["00:00", 1440], ["23:50", 10]]);
  assert.deepEqual(combined.on(next).map((item) => [item.time, item.minutes]), [["00:00", 60]]);
  const note = newNote();
  note.content = meetingDocument(note.id, { ...plan, time: "00:00", minutes: 1440 });
  const exported = calendarWrite({ noteId: note.id, meetingId: note.id, kind: "plan" }, note, "local", false)!;
  assert.equal(exported.start, allDay.start);
  assert.equal(exported.end, allDay.end);
  assert.equal(exported.allDay, true);
});

test("distant weeks get a separate bounded window without removing the current day's events", async () => {
  const { sync, bridge, stop } = await setup();
  const later = "2030-07-14";
  sync.showMonth(day.slice(0, 7));
  bridge.rows = [incoming(), incoming({ start: dayStart(later), end: dayStart(addDays(later, 1)), allDay: true })];
  await sync.connect();
  sync.browseCalendar(later.slice(0, 7));
  await sync.ready();
  const state = sync.getSnapshot();
  assert.ok(state.extra);
  assert.equal(bridge.reads.length, 2);
  assert.ok(bridge.reads.every(([from, to]) => (to - from) / 86400000 < 130));
  const combined = calendarProjection(agendaIndex([]), [], state, state.extra);
  assert.equal(combined.on(day).length, 1);
  assert.equal(combined.on(later).length, 1);
  const overlap = calendarProjection(agendaIndex([]), [], state, { ...state, events: [] });
  assert.equal(overlap.on(day).length, 1, "the current window wins where periods overlap");
  sync.browseCalendar();
  assert.equal(sync.getSnapshot().extra, undefined);
  assert.equal(sync.getSnapshot().events.length, state.events.length);
  await sync.disconnect();
  stop();
});

test("pending private titles remain private, and externally removed event IDs are never recreated", async () => {
  const { sync, bridge, repository, stop } = await setup();
  await sync.connect();
  await sync.select("local");
  bridge.unavailable = true;
  const id = repository.schedule(plan);
  await sync.refresh();
  await sync.select("local", true);
  bridge.unavailable = false;
  await sync.refresh();
  assert.equal(bridge.writes[0].title, "Встреча");
  let attempts = 0;
  bridge.save = async () => { attempts++; throw { code: "calendar_detached" }; };
  repository.schedule({ ...plan, time: "15:00" }, id);
  await sync.ready();
  assert.match(sync.getSnapshot().error!, /изменено/);
  await sync.refresh();
  repository.schedule({ ...plan, time: "16:00" }, id);
  await sync.refresh();
  assert.equal(attempts, 1);
  assert.equal(repository.getSnapshot().notes.length, 1);
  stop();
});

test("revoked access during a fetch clears all projections and a failed disconnect can be retried", async () => {
  const { sync, bridge, storage, stop } = await setup();
  await sync.connect();
  assert.equal(sync.getSnapshot().events.length, 1);
  bridge.events = async () => { throw { code: "calendar_denied" }; };
  await sync.refresh();
  assert.equal(sync.getSnapshot().denied, true);
  assert.equal(sync.getSnapshot().events.length, 0);
  const store = storage.setItem;
  storage.setItem = async () => { throw new Error("storage"); };
  await sync.disconnect();
  assert.equal(sync.getSnapshot().disconnectFailed, true);
  storage.setItem = store;
  await sync.disconnect();
  assert.equal(await storage.getItem("doompile:calendar:workspace"), "");
  assert.equal(sync.getSnapshot().disconnectFailed, undefined);
  stop();
});

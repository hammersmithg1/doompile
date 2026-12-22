import type { JSONContent } from "@tiptap/core";
import { allDay, eventForNote, localTime, meetingDocument, type AgendaIndex, type Event, type Repeat } from "./agenda";
import { addDays, dateFromKey, localDateKey, uuidPattern, validDateKey } from "./daily";
import { noteURL, parseNoteURL } from "./note-link";
import type { Note } from "./model";
import type { LocalMeeting } from "./repository";

/** Only the visible range is read. No attendee list, address book, notes
 * or raw organizer/UID values cross the native bridge. */
export type DeviceEvent = {
  id: string;
  icsId?: string;
  title: string;
  calendar: string;
  start: number;
  end: number;
  allDay: boolean;
  link?: string;
  url?: string;
};
export type CalendarWindow = { start: number; end: number; events: DeviceEvent[] };

export type CalendarWrite = {
  target: string;
  identifier?: string;
  title: string;
  link: string;
  start: number;
  end: number;
  allDay: boolean;
  repeat: Repeat;
  weekdays?: string;
  until?: number;
};

export function dayStart(date: string) {
  return dateFromKey(date).setHours(0, 0, 0, 0);
}

function meetingBlock(content: JSONContent, id: string): JSONContent | undefined {
  if (content.type === "meeting" && content.attrs?.id === id) return content;
  for (const child of content.content ?? []) {
    const found = meetingBlock(child, id);
    if (found) return found;
  }
}

/** Re-read the current note for every retry. Never write arbitrary body
 * text, minutes, audio paths or an account identifier to a calendar. */
export function calendarWrite(
  change: LocalMeeting, note: Note, target: string, titles: boolean, identifier?: string,
): CalendarWrite | undefined {
  if (note.id !== change.noteId || note.deletedAt || !uuidPattern.test(note.id) || !uuidPattern.test(change.meetingId)) return;
  const block = meetingBlock(note.content, change.meetingId);
  if (!block || (note.content.attrs?.importKey === note.id && note.content.content?.[0] === block)) return;
  const proposed = block.attrs?.title;
  const common = {
    target,
    ...(identifier && { identifier }),
    title: titles && typeof proposed === "string" ? proposed.replace(/\s+/g, " ").trim().slice(0, 180) || "Встреча" : "Встреча",
    link: noteURL(note.id, change.meetingId),
  };
  if (change.kind === "recording") {
    const start = Date.parse(block.attrs?.startedAt);
    const length = block.attrs?.durationMs;
    if (!block.attrs?.audioId || !Number.isFinite(start) || !Number.isSafeInteger(length) || length <= 0) return;
    return { ...common, start, end: start + Math.max(length, 60000), allDay: false, repeat: "none" };
  }
  const plan = eventForNote(note);
  if (!plan || plan.rootId !== note.id || note.content.content?.[0] !== block) return;
  const [hours, minutes] = plan.time.split(":").map(Number);
  const start = dateFromKey(plan.date).setHours(hours, minutes, 0, 0);
  return {
    ...common,
    start,
    end: allDay(plan) ? dayStart(addDays(plan.date, 1)) : start + plan.minutes * 60000,
    allDay: allDay(plan),
    repeat: plan.repeat,
    ...(plan.weekdays && { weekdays: plan.weekdays }),
    ...(plan.until && { until: dateFromKey(plan.until).setHours(23, 59, 59, 0) }),
  };
}

/** A local projection uses the same opaque ID every time the event is
 * fetched. Only pressing “Создать заметку” persists the title and time.
 * Leave scheduling attributes out, so moved/cancelled events never leave
 * a stale slot or a second local notification behind. */
export function calendarNote(item: Event): Note {
  if (!item.calendar || item.calendar.noteId || item.note.id !== item.rootId) throw new Error();
  const started = new Date(item.calendar.start);
  const content = meetingDocument(item.rootId, {
    title: item.title,
    date: localDateKey(started),
    time: localTime(started),
    minutes: 1,
    repeat: "none",
  });
  content.attrs = { editorVersion: 2, importKey: item.rootId };
  content.content![0].attrs!.startedAt = started.toISOString();
  const now = new Date().toISOString();
  return { ...item.note, content, createdAt: now, updatedAt: now };
}

const matchingSlot = (a: Event, b: Event) =>
  a.note.content.attrs?.importKey === a.note.id &&
  a.title.trim() === b.title.trim() && a.time === b.time && a.minutes === b.minutes;

function wallMinutes(from: number, until: number, next: number) {
  const minutes = (value: number) => {
    const time = new Date(value);
    return time.getHours() * 60 + time.getMinutes();
  };
  // The agenda displays clock times. A DST jump can change elapsed duration.
  const diff = (until === next ? 1440 : minutes(until)) - minutes(from);
  return diff > 0 ? diff : Math.max(1, Math.min(1440, Math.round((until - from) / 60000)));
}

/** The index used for edits and reminders remains strictly app-owned.
 * Calendar events enrich Daily, the week and overlap hints only. */
export function withCalendar(
  agenda: AgendaIndex, notes: Note[], rows: DeviceEvent[], start: number, end: number,
): AgendaIndex {
  if (!rows.length) return agenda;
  const notesById = new Map(notes.map((note) => [note.id, note]));
  const days = new Map<string, Event[]>();
  const seen = new Set<string>();
  const hasImports = agenda.events.some(({ note }) => note.content.attrs?.importKey === note.id);
  for (const row of rows) {
    if (!uuidPattern.test(row.id) || !Number.isFinite(row.start) || !Number.isFinite(row.end) ||
      Math.abs(row.start) > 8640000000000000 || Math.abs(row.end) > 8640000000000000 ||
      row.start >= end || row.end <= start || row.end <= row.start || seen.has(row.id)) continue;
    const link = parseNoteURL(row.link);
    const own = link && notesById.get(link.id);
    const block = own && link?.meeting && meetingBlock(own.content, link.meeting);
    // App appointments with a schedule are already projected by agendaIndex.
    // Unknown links may belong to another account. Never follow them implicitly.
    if (link && (!own || !block || (own.content.content?.[0] === block && eventForNote(own)))) continue;
    const imported = row.icsId && notesById.get(row.icsId);
    if (imported && eventForNote(imported)) continue;
    const live = notesById.get(row.id);
    if (live && eventForNote(live)) continue;
    const attached = own || (live?.content.attrs?.importKey === row.id ? live : undefined);
    const first = localDateKey(new Date(Math.max(start, row.start)));
    const last = localDateKey(new Date(Math.min(end, row.end) - 1));
    if (!validDateKey(first) || !validDateKey(last)) continue;
    const time = new Date(row.start).toISOString();
    const note = attached || {
      id: row.id, title: row.title, content: { type: "doc" }, preview: "",
      createdAt: time, updatedAt: time, revision: 0, deletedAt: null,
    };
    seen.add(row.id);
    // Slice a multi-day appointment at local midnight (including DST).
    for (let date = first; date <= last; date = addDays(date, 1)) {
      const from = Math.max(row.start, dayStart(date));
      const following = addDays(date, 1);
      if (!validDateKey(following)) break;
      const next = dayStart(following);
      const until = Math.min(row.end, next);
      const item: Event = {
        date, time: row.allDay ? "00:00" : localTime(new Date(from)),
        minutes: row.allDay ? 1440 : wallMinutes(from, until, next),
        title: (block && block.attrs?.title) || row.title, note, rootId: row.id, occurrence: date, virtual: false, repeat: "none",
        calendar: {
          name: row.calendar, start: row.start, end: row.end, allDay: row.allDay,
          url: row.url, noteId: attached?.id, meetingId: link?.meeting,
        },
      };
      // Exchange and some ICS providers use different identifiers by device.
      // Fallback matching is limited to previously imported appointments.
      if (hasImports && agenda.on(date).some((other) => matchingSlot(other, item))) continue;
      const group = days.get(date) ?? [];
      group.push(item);
      days.set(date, group);
    }
  }
  for (const [date, events] of days) {
    events.push(...agenda.on(date));
    events.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
  }
  return { ...agenda, on: (date: string) => days.get(date) ?? agenda.on(date) };
}

/** Browsing a distant week must not blank today's agenda or fetch every
 * intervening month. Keep at most one extra window. */
export function calendarProjection(
  agenda: AgendaIndex, notes: Note[], selected: CalendarWindow, extra?: CalendarWindow,
) {
  const active = withCalendar(agenda, notes, selected.events, selected.start, selected.end);
  if (!extra) return active;
  const other = withCalendar(agenda, notes, extra.events, extra.start, extra.end);
  const first = localDateKey(new Date(selected.start)), last = localDateKey(new Date(selected.end - 1));
  return { ...active, on: (date: string) => date >= first && date <= last ? active.on(date) : other.on(date) };
}

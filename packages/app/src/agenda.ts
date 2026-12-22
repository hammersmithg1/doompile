import type { JSONContent } from "@tiptap/core";
import { documentText, type Note } from "./model";
import { addDays, dateFromKey, localDateKey, uuidPattern, validDateKey } from "./daily";

export const repeats = {
  none: "Один раз",
  daily: "Каждый день",
  weekdays: "По будням",
  weekly: "Каждую неделю",
  fortnightly: "Раз в две недели",
  monthly: "Каждый месяц",
  yearly: "Каждый год",
} as const;
export type Repeat = keyof typeof repeats;
export type Plan = {
  date: string;
  time: string;
  minutes: number;
  repeat: Repeat;
  weekdays?: string;
  until?: string;
  except?: string[];
};
export type MeetingDraft = Plan & { title: string; agenda?: string };
/** External appointments only live in the device calendar. Their optional
 * minutes are ordinary notes and never own the external schedule. */
export type CalendarSource = {
  name: string;
  start: number;
  end: number;
  allDay: boolean;
  url?: string;
  noteId?: string;
  meetingId?: string;
};
export type Event = Plan & {
  note: Note;
  rootId: string;
  occurrence: string;
  title: string;
  virtual: boolean;
  calendar?: CalendarSource;
};

/** Project a future slot without assigning a document until it is opened or changed. */
export function occurrenceDraft(event: Event): Event {
  return event.virtual ? { ...event, repeat: "none", weekdays: undefined, until: undefined, except: [] } : event;
}

export function validTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}
export function localTime(now = new Date()): string {
  return [now.getHours(), now.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
}
export function planValid(value: Plan): boolean {
  return (
    validDateKey(value.date) &&
    validTime(value.time) &&
    Number.isInteger(value.minutes) &&
    value.minutes >= 1 &&
    value.minutes <= 1440 &&
    typeof value.repeat === "string" &&
    Object.prototype.hasOwnProperty.call(repeats, value.repeat) &&
    (!value.weekdays ||
      (typeof value.weekdays === "string" &&
        ["weekly", "fortnightly"].includes(value.repeat) &&
        /^[0-6]{1,7}$/.test(value.weekdays))) &&
    (!value.until || (validDateKey(value.until) && value.until >= value.date)) &&
    (!value.except || (value.except.length <= 700 && value.except.every(validDateKey)))
  );
}
export function planAttrs(plan: Plan) {
  if (!planValid(plan)) throw new Error("Проверь дату и время встречи.");
  return {
    eventDate: plan.date,
    eventTime: plan.time,
    eventMinutes: plan.minutes,
    repeat: plan.repeat,
    repeatDays: plan.weekdays || null,
    repeatUntil: plan.until || null,
    exceptDates: plan.except?.join(",") || null,
  };
}
export const scheduleFields = [
  "eventDate",
  "eventTime",
  "eventMinutes",
  "repeat",
  "repeatDays",
  "repeatUntil",
  "exceptDates",
  "seriesId",
  "occurrence",
] as const;

/** A schedule is optional. When present it must describe a complete local
 * date and time, and an instance must identify its original series slot. */
export function validSchedule(attrs: JSONContent["attrs"]) {
  if (!attrs || !scheduleFields.some((key) => attrs[key] != null)) return true;
  if (attrs.dailyDate || (attrs.exceptDates != null && typeof attrs.exceptDates !== "string")) return false;
  if (attrs.seriesId != null || attrs.occurrence != null) {
    if (
      typeof attrs.seriesId !== "string" ||
      !uuidPattern.test(attrs.seriesId) ||
      !validDateKey(attrs.occurrence) ||
      attrs.repeat !== "none"
    )
      return false;
  }
  if (attrs.repeatDays != null && typeof attrs.repeatDays !== "string") return false;
  if (attrs.repeatUntil != null && !validDateKey(attrs.repeatUntil)) return false;
  return planValid({
    date: attrs.eventDate,
    time: attrs.eventTime,
    minutes: attrs.eventMinutes,
    repeat: attrs.repeat ?? "none",
    weekdays: attrs.repeatDays ?? undefined,
    until: attrs.repeatUntil ?? undefined,
    except: attrs.exceptDates?.split(",") ?? [],
  });
}

export function eventForNote(note: Note): Event | null {
  const attrs = note.content.attrs;
  if (!attrs || !attrs.eventDate || note.deletedAt) return null;
  const plan: Plan = {
    date: attrs.eventDate,
    time: attrs.eventTime,
    minutes: attrs.eventMinutes,
    repeat: attrs.repeat ?? "none",
    weekdays: attrs.repeatDays || undefined,
    until: attrs.repeatUntil || undefined,
    except: typeof attrs.exceptDates === "string" && attrs.exceptDates ? attrs.exceptDates.split(",") : [],
  };
  if (!planValid(plan)) return null;
  const rootId =
    typeof attrs.seriesId === "string" && uuidPattern.test(attrs.seriesId) ? attrs.seriesId : note.id;
  return {
    ...plan,
    rootId,
    note,
    title: note.title.trim() || "Встреча",
    virtual: false,
    occurrence: validDateKey(attrs.occurrence) ? attrs.occurrence : plan.date,
  };
}

export const allDay = (plan: Plan) => plan.time === "00:00" && plan.minutes === 1440;
export function endsAt(plan: Plan) {
  const [hours, minutes] = plan.time.split(":").map(Number);
  const end = hours * 60 + minutes + plan.minutes;
  return (
    [Math.floor(end / 60) % 24, end % 60].map((n) => String(n).padStart(2, "0")).join(":") +
    (end >= 1440 ? " +1" : "")
  );
}
const serialDay = (date: string) => Date.parse(date + "T00:00:00Z") / 86400000;
export function occurs(plan: Plan, date: string): boolean {
  if (date < plan.date || (plan.until && date > plan.until) || plan.except?.includes(date)) return false;
  if (date === plan.date) return true;
  switch (plan.repeat) {
    case "daily":
      return true;
    case "weekdays":
      return ![0, 6].includes(dateFromKey(date).getDay());
    case "weekly":
    case "fortnightly": {
      const interval = plan.repeat === "weekly" ? 7 : 14;
      if (!plan.weekdays) return (serialDay(date) - serialDay(plan.date)) % interval === 0;
      const weekday = dateFromKey(date).getDay();
      const mondayOffset = (dateFromKey(plan.date).getDay() + 6) % 7;
      return (
        plan.weekdays.includes(String(weekday)) &&
        (serialDay(date) - serialDay(plan.date) + mondayOffset) % interval < 7
      );
    }
    case "yearly":
      return date.slice(5) === plan.date.slice(5);
    // The 31st skips months without that day, without drifting to the 28th.
    case "monthly":
      return date.slice(-2) === plan.date.slice(-2);
    default:
      return false;
  }
}

/** A recurring note describes a schedule, not an infinite list of documents.
 * An edited occurrence replaces just its original slot, even after a move. */
export function agendaIndex(notes: Note[]) {
  const events = notes.flatMap((note) => {
    const item = eventForNote(note);
    return item ? [item] : [];
  });
  const series = new Map<string, Event>();
  const slots = new Map<string, Event>();
  const byDay = new Map<string, Event[]>();
  for (const event of events) {
    if (event.rootId === event.note.id && event.repeat !== "none") series.set(event.rootId, event);
    else {
      slots.set(event.rootId + "/" + event.occurrence, event);
      const group = byDay.get(event.date) ?? [];
      group.push(event);
      byDay.set(event.date, group);
    }
  }
  const cache = new Map<string, Event[]>();
  const on = (date: string): Event[] => {
    const cached = cache.get(date);
    if (cached) return cached;
    const items = [...(byDay.get(date) ?? [])];
    for (const root of series.values()) {
      if (!slots.has(root.rootId + "/" + date) && occurs(root, date))
        items.push(date === root.date ? root : { ...root, date, occurrence: date, virtual: true });
    }
    items.sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
    if (cache.size >= 160) cache.clear();
    cache.set(date, items);
    return items;
  };
  const nearby = (current: Event, step: 1 | -1): Event | undefined => {
    const root = series.get(current.rootId);
    if (!root) return;
    let date = current.occurrence;
    // Jump over years/months in sparse schedules. A leap day can skip seven years.
    const annual = root.repeat === "yearly";
    const monthly = root.repeat === "monthly";
    const maxSteps = (annual ? 8 : monthly ? 3 : 14) * (1 + (root.except?.length ?? 0));
    const pointer = dateFromKey(date);
    for (let i = 0; i < maxSteps; i++) {
      if (annual) {
        pointer.setFullYear(pointer.getFullYear() + step, 0, 1);
        date = localDateKey(pointer).slice(0, 4) + root.date.slice(4);
      } else if (monthly) {
        pointer.setMonth(pointer.getMonth() + step, 1);
        date = localDateKey(pointer).slice(0, 7) + root.date.slice(7);
      } else {
        pointer.setDate(pointer.getDate() + step);
        date = localDateKey(pointer);
      }
      if (date < root.date || (root.until && date > root.until && step > 0) || pointer.getFullYear() > 9999)
        return;
      if (!validDateKey(date)) continue;
      const slot = slots.get(root.rootId + "/" + date);
      if (slot) return slot;
      if (occurs(root, date))
        return date === root.date ? root : { ...root, date, occurrence: date, virtual: true };
    }
  };
  const before = (current: Event) =>
    events
      .filter((e) => e.rootId === current.rootId && e.occurrence < current.occurrence)
      .sort((a, b) => b.occurrence.localeCompare(a.occurrence));
  // A moved occurrence owns its original slot even on a different day.
  // Allow edits to an older root already hidden by an exception.
  const seriesStartConflict = (original: Event, draft: Plan) => {
    if (original.virtual || original.rootId !== original.note.id || original.date === draft.date ||
        draft.repeat === "none") return false;
    return slots.has(original.rootId + "/" + draft.date) ||
      !!(original.except?.includes(draft.date) || draft.except?.includes(draft.date));
  };
  return { on, nearby, series, events, before, seriesStartConflict };
}
export type AgendaIndex = ReturnType<typeof agendaIndex> & {
  /** Read an additional window while browsing without selecting a day. */
  browseCalendar?: (month?: string) => void;
};

/** Match independently opened occurrences across devices, including offline. */
export function slotId(rootId: string, date: string) {
  if (!uuidPattern.test(rootId) || !validDateKey(date)) throw new Error("Некорректная серия.");
  // A former instance can itself become a series. Its UUIDv8 suffix is
  // the old occurrence date. Fold it back into the namespace before
  // assigning a new date, or both series would share future documents.
  let prefix = rootId.slice(0, 8);
  if (rootId[14] === "8") {
    let hash = 0x811c9dc5;
    for (const digit of rootId) hash = Math.imul(hash ^ digit.charCodeAt(0), 0x01000193);
    prefix = (hash >>> 0).toString(16).padStart(8, "0");
  }
  return prefix + rootId.slice(8, 14) + "8" + rootId.slice(15, 28) + date.replace(/-/g, "");
}

export function happeningNow(item: Plan, today: string, time: string) {
  if (item.date !== today || allDay(item) || item.time > time) return false;
  const end = endsAt(item);
  return end.includes("+1") || end > time;
}

/** Daily highlights the current and nearest future appointments first.
 * "All" and the week view always keep the complete chronological order. */
export function dailyAgenda(events: Event[], limit: number, today: string, time: string) {
  if (events.length <= limit || events[0]?.date !== today) return events.slice(0, limit);
  const timed = events.filter((event) => !allDay(event));
  const pending = timed.filter((event) => event.time > time || happeningNow(event, today, time));
  const days = events.filter(allDay);
  const shown = [...pending.slice(0, limit), ...days.slice(0, Math.max(0, limit - pending.length))];
  if (shown.length < limit) {
    const next = new Set(pending);
    const elapsed = timed.filter((event) => !next.has(event));
    shown.push(...elapsed.slice(shown.length - limit));
  }
  const visible = new Set(shown);
  return events.filter((event) => visible.has(event));
}

export function paragraph(text = ""): JSONContent {
  return { type: "paragraph", ...(text ? { content: [{ type: "text", text }] } : {}) };
}
export function heading(text: string, level = 2): JSONContent {
  return { ...paragraph(text), type: "heading", attrs: { level } };
}
export function meetingDocument(id: string, plan: MeetingDraft, rootId?: string): JSONContent {
  const started = dateFromKey(plan.date);
  const [hour, minute] = plan.time.split(":").map(Number);
  started.setHours(hour, minute, 0, 0);
  const title = plan.title.trim().slice(0, 180) || "Встреча";
  return {
    type: "doc",
    attrs: {
      editorVersion: 2,
      ...planAttrs(plan),
      ...(rootId ? { seriesId: rootId, occurrence: plan.date, parentId: rootId } : {}),
    },
    content: [
      {
        type: "meeting",
        attrs: {
          id,
          title,
          startedAt: started.toISOString(),
          durationMs: 0,
          audioId: null,
          status: "ready",
        },
        content: (plan.agenda?.trim() || "").split(/\r?\n/).map((line) => paragraph(line)),
      },
      heading("Итоги"),
      paragraph(),
      heading("К следующей встрече"),
      paragraph(),
    ],
  };
}

export function meetingBrief(note: Note) {
  let section = "";
  const summary: string[] = [],
    next: string[] = [],
    notes: string[] = [];
  for (const block of note.content.content ?? []) {
    if (block.type === "heading") {
      section = documentText(block).trim().toLowerCase();
      continue;
    }
    const value =
      block.type === "meeting"
        ? (block.content ?? [])
            .filter((child) => child.type !== "audio")
            .map(documentText)
            .join("\n")
            .trim()
        : documentText(block).trim();
    if (!value) continue;
    if (section.startsWith("итог") || section.startsWith("решени")) summary.push(value);
    else if (section.startsWith("к следующ") || section.startsWith("повестк")) next.push(value);
    else notes.push(value);
  }
  return { summary: (summary.length ? summary : notes).join("\n"), next: next.join("\n") };
}
export function initialMeeting(date = localDateKey(), now = new Date()): MeetingDraft {
  const start = new Date(now);
  start.setMinutes(Math.ceil(now.getMinutes() / 15) * 15, 0, 0);
  const today = date === localDateKey(now);
  return {
    date: today ? localDateKey(start) : date,
    time: today ? localTime(start) : "10:00",
    minutes: 30,
    repeat: "none",
    title: "",
  };
}

/** Check only the chosen slot. All-day events don't reserve the whole day. */
export function overlaps(index: AgendaIndex, plan: Plan, original?: Event) {
  if (!planValid(plan) || allDay(plan)) return [];
  const minute = (event: Plan) => Number(event.time.slice(0, 2)) * 60 + Number(event.time.slice(3));
  const start = minute(plan);
  const end = start + plan.minutes;
  const days = end > 1440 ? [-1, 0, 1] : [-1, 0];
  return days.flatMap((offset) =>
    index.on(addDays(plan.date, offset)).filter((other) => {
      if (
        allDay(other) ||
        (original &&
          original.rootId === other.rootId &&
          (original.occurrence === other.occurrence || (original.repeat !== "none" && other.virtual)))
      )
        return false;
      const time = minute(other) + offset * 1440;
      return start < time + other.minutes && time < end;
    }),
  );
}

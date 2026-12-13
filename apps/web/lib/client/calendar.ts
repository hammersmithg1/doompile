import ICAL from "ical.js";
import {
  allDay,
  eventForNote,
  localTime,
  occurs,
  planValid,
  type MeetingDraft,
  type Plan,
} from "../../../../packages/app/src/agenda";
import { addDays, dateFromKey, localDateKey } from "../../../../packages/app/src/daily";
import type { Note } from "../../../../packages/app/src/model";

type Time = InstanceType<typeof ICAL.Time>;
type Component = InstanceType<typeof ICAL.Component>;
type Rule = InstanceType<typeof ICAL.Recur>;
type CalendarEntry = { key: string; plan: MeetingDraft; parent?: string; occurrence?: string };
const weekday = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

// Files from some calendar providers use IANA names without an embedded VTIMEZONE.
function local(value: Time, zone?: string) {
  if (value.isDate) return new Date(value.year, value.month - 1, value.day, 0, 0);
  if (!zone || value.zone.tzid !== "floating") return value.toJSDate();
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const wall = Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
  let instant = wall;
  for (let i = 0; i < 4; i++) {
    const p = Object.fromEntries(
      formatter.formatToParts(instant).map((part) => [part.type, Number(part.value)]),
    );
    const delta = wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    if (!delta) return new Date(instant);
    instant += delta;
  }
  throw new Error("Проверь часовой пояс");
}
function getTime(component: Component, name: string) {
  const prop = component.getFirstProperty(name);
  if (!prop) return;
  const value = prop.getFirstValue();
  if (!(value instanceof ICAL.Time)) throw new Error("Не удалось прочитать время");
  const zone = prop.getParameter("tzid");
  return { value, zone: typeof zone === "string" ? zone : undefined };
}
function recurrence(rule: Rule, start: Time, zone?: string): Partial<Plan> {
  const fields = Object.keys(rule.parts);
  let repeat: Plan["repeat"];
  let weekdays: string | undefined;
  const invalid = () => new Error("Правило повтора не поддерживается");
  const byDay = rule.parts.BYDAY;
  if (rule.freq === "WEEKLY" && [1, 2].includes(rule.interval) && fields.every((k) => k === "BYDAY")) {
    repeat = rule.interval === 2 ? "fortnightly" : "weekly";
    if (byDay?.length) {
      if (byDay.some((day) => !weekday.includes(day))) throw invalid();
      const delta = local(start, zone).getDay() - new Date(start.year, start.month - 1, start.day).getDay();
      weekdays = [...new Set(byDay.map((day) => String((weekday.indexOf(day) + delta + 7) % 7)))]
        .sort()
        .join("");
      if (weekdays === "12345" && repeat === "weekly") {
        repeat = "weekdays";
        weekdays = undefined;
      }
    }
  } else if (rule.interval === 1 && rule.freq === "DAILY" && fields.length === 0) repeat = "daily";
  else if (
    rule.interval === 1 &&
    rule.freq === "DAILY" &&
    fields.length === 1 &&
    byDay?.slice().sort().join(",") === "FR,MO,TH,TU,WE"
  )
    repeat = "weekdays";
  else if (
    rule.interval === 1 &&
    rule.freq === "MONTHLY" &&
    fields.every((k) => k === "BYMONTHDAY") &&
    (!rule.parts.BYMONTHDAY || rule.parts.BYMONTHDAY.join(",") === String(start.day))
  )
    repeat = "monthly";
  else if (
    rule.interval === 1 &&
    rule.freq === "YEARLY" &&
    fields.every((k) => k === "BYMONTHDAY" || k === "BYMONTH") &&
    (!rule.parts.BYMONTH || rule.parts.BYMONTH.join(",") === String(start.month)) &&
    (!rule.parts.BYMONTHDAY || rule.parts.BYMONTHDAY.join(",") === String(start.day))
  )
    repeat = "yearly";
  else throw invalid();
  let until = rule.until ? localDateKey(local(rule.until)) : undefined;
  if (rule.count != null) {
    if (!Number.isInteger(rule.count) || rule.count < 1 || rule.count > 10000) throw invalid();
    const iter = rule.iterator(start);
    for (let i = 0; i < rule.count; i++) {
      const current = iter.next();
      if (!current) throw invalid();
      if (i === rule.count - 1) until = localDateKey(local(current, zone));
    }
  }
  return { repeat, weekdays, until };
}

export function calendarEntries(input: string, warn: (message: string) => void): CalendarEntry[] {
  const calendar = new ICAL.Component(ICAL.parse(input));
  if (calendar.name !== "vcalendar") throw new Error("Это не календарь");
  const entries: CalendarEntry[] = [];
  const base = new Map<string, CalendarEntry>();
  const components = calendar.getAllSubcomponents("vevent");
  if (components.length > 5000) throw new Error("В календаре больше 5 000 встреч");
  // Process series masters first even if the export lists exceptions first.
  for (const child of [false, true])
    for (const item of components) {
      if (item.hasProperty("recurrence-id") !== child) continue;
      const title = String(item.getFirstPropertyValue("summary") || "Встреча");
      const uid = String(item.getFirstPropertyValue("uid") || "");
      try {
        if (!uid) throw new Error("Событие без идентификатора");
        if (!child && base.has(uid)) throw new Error("Повторяющийся идентификатор события");
        const parent = base.get(uid);
        const slot = getTime(item, "recurrence-id");
        const occurrence = slot && localDateKey(local(slot.value, slot.zone));
        const cancelled = item.getFirstPropertyValue("status") === "CANCELLED";
        if (child && (!parent || !occurrence || parent.plan.repeat === "none"))
          throw new Error("Не найдена серия для отдельной встречи");
        if (cancelled) {
          if (parent && occurrence) (parent.plan.except ??= []).push(occurrence);
          continue;
        }
        const start = getTime(item, "dtstart");
        if (!start) throw new Error("Нет времени начала");
        const end = getTime(item, "dtend");
        const date = local(start.value, start.zone);
        const value = item.getFirstPropertyValue("duration");
        const minutes = start.value.isDate
          ? 1440
          : end
            ? Math.round((local(end.value, end.zone).getTime() - date.getTime()) / 60000)
            : value instanceof ICAL.Duration
              ? Math.round(value.toSeconds() / 60)
              : 30;
        if (start.value.isDate && end && localDateKey(local(end.value)) !== addDays(localDateKey(date), 1))
          throw new Error("Событие на несколько дней");
        if (
          item.hasProperty("rdate") ||
          item.hasProperty("exrule") ||
          item.getAllProperties("rrule").length > 1
        )
          throw new Error("Несколько правил повтора");
        const rule = item.getFirstPropertyValue("rrule");
        if (rule && (!(rule instanceof ICAL.Recur) || child)) throw new Error("Некорректное правило повтора");
        const except = item.getAllProperties("exdate").flatMap((prop) => {
          const zone = prop.getParameter("tzid");
          return prop.getValues().map((time) => {
            if (!(time instanceof ICAL.Time)) throw new Error("Некорректная дата исключения");
            return localDateKey(local(time, typeof zone === "string" ? zone : undefined));
          });
        });
        const description = ["location", "url", "description"]
          .map((key) => item.getFirstPropertyValue(key))
          .filter(Boolean);
        const plan: MeetingDraft = {
          date: localDateKey(date),
          time: localTime(date),
          minutes,
          title,
          agenda: description.join("\n"),
          repeat: "none",
          except,
          ...(rule instanceof ICAL.Recur ? recurrence(rule, start.value, start.zone) : {}),
        };
        if (!planValid(plan)) throw new Error("Проверь длительность и даты");
        if (title.length > 180) {
          plan.title = title.slice(0, 180);
          plan.agenda = title + "\n" + plan.agenda;
          warn("Длинное название перенесено в повестку");
        }
        const entry = {
          key: "ics:" + uid + (occurrence ? "/" + occurrence : ""),
          plan,
          ...(occurrence ? { parent: "ics:" + uid, occurrence } : {}),
        };
        entries.push(entry);
        if (!child) base.set(uid, entry);
      } catch (error) {
        warn(
          "Пропуск · " +
            title.slice(0, 70) +
            " · " +
            (error instanceof Error ? error.message : "Проверь формат"),
        );
      }
    }
  if (calendar.hasProperty("method") && calendar.getFirstPropertyValue("method") === "CANCEL")
    throw new Error("Файл отмены встречи");
  if (calendar.getAllSubcomponents("vtodo").length) warn("Задачи VTODO пропущены");
  return entries.filter((item) => {
    if (planValid(item.plan)) return true;
    warn("Слишком много исключений · " + item.plan.title);
    return false;
  });
}

function timing(plan: Plan) {
  const start = dateFromKey(plan.date);
  const [hour, minute] = plan.time.split(":").map(Number);
  start.setHours(hour, minute, 0, 0);
  const end = new Date(start);
  end.setMinutes(end.getMinutes() + plan.minutes);
  const format = (d: Date) => localDateKey(d) + "T" + localTime(d) + ":00";
  const rule =
    plan.repeat === "none"
      ? null
      : ICAL.Recur.fromString(
          "FREQ=" +
            {
              daily: "DAILY",
              weekdays: "WEEKLY;BYDAY=MO,TU,WE,TH,FR",
              weekly: "WEEKLY",
              fortnightly: "WEEKLY;INTERVAL=2",
              monthly: "MONTHLY",
              yearly: "YEARLY",
            }[plan.repeat] +
            (plan.weekdays ? ";BYDAY=" + [...plan.weekdays].map((n) => weekday[Number(n)]).join(",") : "") +
            (plan.until ? ";UNTIL=" + plan.until.replace(/-/g, "") + (allDay(plan) ? "" : "T235959") : ""),
        );
  return { start: format(start), end: format(end), rule };
}
export function exportCalendar(notes: Note[]) {
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Doompile//Personal Calendar//RU");
  const events = notes.flatMap((note) => eventForNote(note) ?? []);
  // Keep moved and edited dates attached to their series. A surviving
  // appointment outside a changed rule must still export on its own.
  const masters = new Map(
    events.filter((item) => item.repeat !== "none").map((item) => [item.note.id, item]),
  );
  const overrides = new Map<string, Set<string>>();
  const originals = new Map<string, (typeof events)[number]>();
  for (const item of events) {
    const master = masters.get(item.rootId);
    if (!master || item === master || !occurs({ ...master, except: [] }, item.occurrence)) continue;
    originals.set(item.note.id, master);
    const days = overrides.get(master.note.id) ?? new Set<string>();
    days.add(item.occurrence);
    overrides.set(master.note.id, days);
  }
  for (const item of events) {
    const component = new ICAL.Component("vevent");
    calendar.addSubcomponent(component);
    const { start, end, rule } = timing(item);
    const master = originals.get(item.note.id);
    component.addPropertyWithValue("uid", (master ?? item).note.id + "@doompile");
    if (master) {
      // RECURRENCE-ID describes the original slot, not the new start time.
      const slot = item.occurrence + (allDay(master) ? "" : "T" + master.time + ":00");
      component.addPropertyWithValue("recurrence-id", ICAL.Time.fromString(slot, null));
    }
    component.addPropertyWithValue("summary", item.title);
    component.addPropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
    component.addPropertyWithValue(
      "dtstart",
      ICAL.Time.fromString(allDay(item) ? start.slice(0, 10) : start, null),
    );
    component.addPropertyWithValue(
      "dtend",
      ICAL.Time.fromString(allDay(item) ? end.slice(0, 10) : end, null),
    );
    if (rule) {
      component.addPropertyWithValue("rrule", rule);
      for (const day of new Set(item.except)) {
        if (overrides.get(item.note.id)?.has(day)) continue;
        component.addPropertyWithValue(
          "exdate",
          ICAL.Time.fromString(day + (allDay(item) ? "" : start.slice(10)), null),
        );
      }
    }
  }
  return calendar.toString() + "\r\n";
}

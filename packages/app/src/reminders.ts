import type { AgendaIndex } from "./agenda";
import { allDay } from "./agenda";
import { addDays, dateFromKey, localDateKey } from "./daily";

export type AlertTime = 0 | 5 | 10 | 15 | 30;
export type MeetingAlert = { key: string; date: string; at: number; time: string };
export type InboxCommand = { kind: "day" | "capture" | "photo" | "meeting"; date: string; text?: string };

export function meetingAlerts(index: AgendaIndex, lead: AlertTime, now = new Date()): MeetingAlert[] {
  const today = localDateKey(now);
  const items: MeetingAlert[] = [];
  if (!index.events.length) return items;
  for (let offset = 0; offset <= 90 && items.length < 48; offset++) {
    const date = addDays(today, offset);
    // One alert for coinciding meetings. The destination shows the whole day.
    let previous = "";
    for (const event of index.on(date)) {
      if (allDay(event) || event.time === previous) continue;
      const [hour, minute] = event.time.split(":").map(Number);
      const at = dateFromKey(date).setHours(hour, minute, 0, 0) - lead * 60000;
      if (at <= now.getTime()) continue;
      previous = event.time;
      items.push({ key: date + "." + event.time + "." + at, date, at, time: event.time });
      if (items.length >= 48) break;
    }
  }
  return items;
}

export function captureLink(url: string | null): string | null {
  if (!url || url.length > 48000) return null;
  const match = /^doompile:\/\/capture\/?(?:\?text=([^#&]*))?$/i.exec(url);
  if (!match) return null;
  try {
    const value = decodeURIComponent((match[1] || "").replace(/\+/g, " ")).trim();
    return value.length <= 8192 && !value.includes("\0") ? value : null;
  } catch {
    return null;
  }
}

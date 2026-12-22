import { addDays, localDateKey, uuidPattern, validDateKey } from "./daily";
import { calendarWrite, dayStart, type CalendarWindow, type CalendarWrite, type DeviceEvent } from "./calendar-events";
import type { LocalMeeting, NotesRepository } from "./repository";

export type CalendarTarget = { id: string; title: string; source: string };
export type CalendarAuthorization = { granted: boolean; calendars: CalendarTarget[] };
export type CalendarBridge = {
  authorize(request: boolean): Promise<CalendarAuthorization>;
  events(start: number, end: number): Promise<DeviceEvent[]>;
  save(event: CalendarWrite): Promise<string>;
  disconnect(): Promise<void>;
};

type Entry = LocalMeeting & { identifier?: string; pending: boolean; titles: boolean };
type Preferences = { target?: string; titles: boolean; enabledAt: number; entries: Entry[] };
export type CalendarState = CalendarWindow & {
  loading: boolean;
  enabled: boolean;
  denied: boolean;
  calendars: CalendarTarget[];
  target?: string;
  titles: boolean;
  error?: string;
  saved?: boolean;
  extra?: CalendarWindow;
  disconnectFailed?: boolean;
};

const initial = (): CalendarState => ({
  loading: false, enabled: false, denied: false, calendars: [], titles: false, start: 0, end: 0, events: [],
});

const unavailable = "Не удалось обновить календарь. Проверь доступ и попробуй ещё раз.";
const saveError = "Встреча в Doompile сохранена. Не удалось передать её в календарь.";
const preferenceError = "Не удалось сохранить настройки календаря на устройстве.";

function settings(raw: string): Preferences {
  const value = JSON.parse(raw);
  if (!value || typeof value.titles !== "boolean" || !Number.isSafeInteger(value.enabledAt) ||
    !(value.target === undefined || typeof value.target === "string") ||
    !Array.isArray(value.entries) || !value.entries.every((e: Entry) =>
      e && uuidPattern.test(e.noteId) && uuidPattern.test(e.meetingId) && typeof e.titles === "boolean" &&
      ["recording", "plan", "edit"].includes(e.kind) && typeof e.pending === "boolean" &&
      (e.identifier === undefined || typeof e.identifier === "string"))) throw new Error();
  return value;
}

/** One device, one signed-in workspace. Calendar projections stay in memory.
 * Persist only opt-in settings, app-owned IDs and the small pending export
 * queue. A newly connected device must never replay another device's history. */
export class CalendarSync {
  private prefs?: Preferences;
  private state = initial();
  private listeners = new Set<() => void>();
  private work: Promise<void> = Promise.resolve();
  private generation = 0;
  private active = false;
  private month = localDateKey().slice(0, 7);
  private browsing?: string;
  private key: string;

  constructor(private repository: NotesRepository, private bridge: CalendarBridge) {
    this.key = "doompile:calendar:" + repository.key;
  }

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<CalendarState>) {
    if (!this.active) return;
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((f) => f());
  }

  private denied() {
    this.update({ denied: true, calendars: [], events: [], extra: undefined, saved: undefined, error: undefined });
  }

  private enqueue(
    task: (current: () => boolean) => Promise<void>, error = unavailable, showBusy = false,
  ) {
    const generation = this.generation;
    const current = () => this.active && generation === this.generation;
    if (showBusy) this.update({ loading: true });
    this.work = this.work.then(async () => {
      if (!current()) return;
      try {
        await task(current);
      } catch (reason) {
        if (current()) {
          if ((reason as { code?: string })?.code === "calendar_denied") this.denied();
          else this.update({ error });
        }
      } finally {
        if (current() && showBusy) this.update({ loading: false });
      }
    });
    return this.work;
  }

  start() {
    this.active = true;
    this.prefs = undefined;
    this.state = initial();
    const stop = this.repository.onMeetingSaved((change) => this.record(change));
    void this.load();
    return () => {
      this.active = false;
      this.generation++;
      stop();
    };
  }

  private load() {
    return this.enqueue(async (current) => {
      const raw = await this.repository.storage.getItem(this.key);
      if (!current() || !raw) return;
      this.prefs = settings(raw);
      this.update({ enabled: true, titles: this.prefs.titles, target: this.prefs.target });
      await this.read(current);
    }, unavailable, true);
  }

  private store(prefs: Preferences | undefined) {
    return this.repository.storage.setItem(this.key, prefs ? JSON.stringify(prefs) : "");
  }

  connect = () => this.enqueue((current) => this.read(current, true), unavailable, true);

  refresh = () => !this.prefs ? this.work : this.enqueue(async (current) => {
    if (this.prefs) await this.read(current);
  });

  ready = () => this.enqueue((current) => this.send(current), saveError);

  showMonth = (month: string) => {
    if (!validDateKey(month + "-01") || this.month === month) return;
    this.month = month;
    this.browsing = undefined;
    if (this.prefs) void this.refresh();
  };

  browseCalendar = (month?: string) => {
    if (month && !validDateKey(month + "-01")) return;
    if (month === this.browsing) return;
    this.browsing = month;
    if (!month && this.state.extra) this.update({ extra: undefined });
    if (month && this.prefs && !this.state.denied) void this.enqueue((current) => this.readExtra(current));
  };

  private async window(month: string, margin: number) {
    const first = month + "-01";
    const start = dayStart(addDays(first, -margin)), end = dayStart(addDays(first, 32 + margin));
    return { start, end, events: await this.bridge.events(start, end) };
  }

  private async readExtra(current: () => boolean) {
    const month = this.browsing;
    if (!month || this.state.denied || !this.prefs) return;
    const first = month + "-01";
    if (this.state.start <= dayStart(addDays(first, -10)) && this.state.end >= dayStart(addDays(first, 42))) return;
    const extra = await this.window(month, 14);
    if (current() && month === this.browsing) this.update({ extra });
  }

  private async read(current: () => boolean, request = false) {
    const response = await this.bridge.authorize(request);
    if (!current()) return;
    if (!response.granted) return this.denied();
    if (request && !this.prefs) {
      const prefs = { titles: false, enabledAt: 0, entries: [] };
      await this.store(prefs);
      if (!current()) return;
      this.prefs = prefs;
    }
    if (!this.prefs) return;
    const calendars = response.calendars;
    const missing = this.prefs.target && !calendars.some((c) => c.id === this.prefs?.target);
    this.update({ enabled: true, denied: false, calendars, error: missing ? "Выбери доступный календарь для новых встреч." : undefined });
    // The visible month plus adjacent strips, weeks and previous days.
    const month = this.month;
    const window = await this.window(month, 45);
    if (!current()) return;
    if (month === this.month) this.update({ ...window, extra: this.browsing ? this.state.extra : undefined });
    if (!missing) await this.send(current);
    if (current()) await this.readExtra(current);
  }

  select = (target: string | undefined, titles = false) => this.enqueue(async (current) => {
    if (!this.prefs || this.state.denied || (target && !this.state.calendars.some((c) => c.id === target))) return;
    // Do not redirect pending writes to another calendar or copy old meetings.
    const same = this.prefs.target === target;
    const entries = same ? this.prefs.entries : [];
    const enabledAt = same ? this.prefs.enabledAt : Math.floor(Date.now() / 1000) * 1000;
    const next = { target, titles: !!target && titles, enabledAt, entries };
    await this.store(next);
    if (!current()) return;
    this.prefs = next;
    this.update({ target, titles: next.titles, saved: undefined, error: undefined });
  }, preferenceError, true);

  disconnect = () => {
    this.generation++;
    this.prefs = undefined;
    this.browsing = undefined;
    this.state = initial();
    return this.enqueue(async (current) => {
      try {
        await this.store(undefined);
        await this.bridge.disconnect();
      } catch {
        if (current()) this.update({ disconnectFailed: true, error: "Не удалось сохранить отключение. Повтори, чтобы календарь остался выключен после перезапуска." });
      }
    }, preferenceError, true);
  };

  private record(change: LocalMeeting) {
    void this.enqueue(async (current) => {
      if (!this.prefs?.target || this.state.denied) return;
      const entries = this.prefs.entries;
      const i = entries.findIndex((e) => e.noteId === change.noteId && e.meetingId === change.meetingId);
      // An edit to an existing meeting on another device is not a new export.
      if (i < 0 && change.kind === "edit") return;
      const item: Entry = { ...change, identifier: entries[i]?.identifier, pending: true, titles: this.prefs.titles };
      entries[i < 0 ? entries.length : i] = item;
      this.update({ saved: undefined });
      await this.store(this.prefs);
      if (current()) await this.send(current);
    }, saveError);
  }

  private async send(current: () => boolean) {
    const prefs = this.prefs;
    if (!prefs?.target || !prefs.entries.some((e) => e.pending) ||
      !this.state.calendars.some((calendar) => calendar.id === prefs.target)) return;
    const repo = this.repository;
    if (!repo.getSnapshot().ready || !current()) return;
    await repo.flush();
    let failed = false, detached = false;
    for (const entry of prefs.entries) {
      if (!entry.pending) continue;
      if (!current()) return;
      const note = repo.getSnapshot().notes.find((n) => n.id === entry.noteId);
      const event = note && calendarWrite(entry, note, prefs.target, prefs.titles && entry.titles, entry.identifier);
      // Recovered recordings can predate opt-in on this device.
      if (event && (entry.kind !== "recording" || event.start >= prefs.enabledAt)) {
        try {
          const id = await this.bridge.save(event);
          if (!current()) return;
          if (!id) throw new Error();
          entry.identifier = id;
          this.update({ saved: true });
        } catch (error) {
          if (!current()) return;
          const code = (error as { code?: string })?.code;
          if (code === "calendar_denied") return this.denied();
          if (code === "calendar_detached") {
            entry.pending = false;
            delete entry.identifier;
            detached = true;
            continue;
          }
          failed = true;
          continue;
        }
      }
      entry.pending = false;
    }
    if (!current()) return;
    prefs.entries = prefs.entries.filter((entry) => entry.pending || entry.identifier);
    await this.store(prefs);
    if (current()) this.update({
      error: failed ? saveError : detached ? "Событие удалено или изменено в календаре. Встреча осталась в Doompile." : undefined,
    });
  }
}

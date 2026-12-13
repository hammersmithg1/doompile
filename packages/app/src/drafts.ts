import type { Storage } from "./model";
import { localDateKey, validDateKey } from "./daily";
import { photoMime, type Photos } from "./photos";
import type { NotesRepository } from "./repository";

export type DailySession = {
  date: string;
  days: string[];
  drafts: Record<string, string>;
  taskDrafts: Record<string, string>;
  photoDrafts: Record<string, string>;
  taskInputs: Record<string, boolean>;
  scrollOffset: number;
  draftVersion?: number;
};
const initialDailySession = (): DailySession => ({
  date: localDateKey(),
  days: [localDateKey()],
  drafts: {},
  taskDrafts: {},
  photoDrafts: {},
  taskInputs: {},
  scrollOffset: 0,
});

/** Daily owns its typing state. Only the composer and persistence subscribe to
 * input, so the global navigation and unrelated editors stay quiet. The store
 * outlives the page, including navigation away while a save is in flight. */
export class DailySessionStore {
  private snapshot = initialDailySession();
  private listeners = new Set<() => void>();
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  update = (change: (previous: DailySession) => DailySession) => {
    const next = change(this.snapshot);
    if (this.snapshot === next) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  };
}

type Submission = {
  date: string;
  text: string;
  photo: string;
  kind: "message" | "task" | "note";
  inline?: boolean;
};
type Pending = Submission & { id: string; failed?: boolean };
const unconfirmed = new WeakMap<NotesRepository, Map<string, Pending>>();

// The app already displays a storage alert with a retry action for these.
export class PendingWrite extends Error {}
export class RejectedDraft extends Error {}

export function draftMessage(error: unknown) {
  return error instanceof RejectedDraft
    ? "Запись не поместилась. Раздели текст или выбери другой день."
    : "Не получилось сохранить. Проверь свободное место и попробуй снова.";
}

/** A retry in the global alert or another successful edit also commits the
 * pending write. Clear only its own unchanged input, even on a different day. */
export async function confirmRecoveredDrafts(repository: NotesRepository, store: DailySessionStore) {
  const pending = unconfirmed.get(repository);
  if (!pending?.size) return;
  const failed = [...pending].filter(([, value]) => value.failed);
  if (!failed.length) return;
  try {
    await repository.flush();
  } catch {
    return;
  }
  for (const [key, value] of failed) {
    if (pending.get(key) !== value) continue;
    pending.delete(key);
    const { date, inline, text, photo } = value;
    store.update((session) => {
      const current = (inline ? session.taskDrafts : session.drafts)[date] ?? "";
      if (current.trim() !== text) return session;
      if (inline)
        return {
          ...session,
          taskDrafts: { ...session.taskDrafts, [date]: "" },
          taskInputs: { ...session.taskInputs, [date]: false },
        };
      if ((session.photoDrafts[date] ?? "") !== photo) return session;
      return {
        ...session,
        drafts: { ...session.drafts, [date]: "" },
        photoDrafts: { ...session.photoDrafts, [date]: "" },
        draftVersion: (session.draftVersion ?? 0) + (date === session.date ? 1 : 0),
      };
    });
  }
}

/** The local mutation happens before the disk write. A second tap after a
 * storage failure acknowledges the same mutation even after changing tabs. */
export async function sendDraft(
  repository: NotesRepository,
  photos: Photos,
  input: Submission,
  reveal: (id: string) => void,
) {
  const { date, text, photo, kind } = input;
  const byDay = unconfirmed.get(repository) ?? new Map<string, Pending>();
  unconfirmed.set(repository, byDay);
  const key = date + ":" + (input.inline ? "inline" : kind);
  const previous = byDay.get(key);
  const repeat = previous && previous.text === text && previous.photo === photo && previous.kind === kind;
  let pending: Pending;
  if (repeat) {
    pending = previous;
  } else {
    const photoId = photo ? await photos.store(photo) : undefined;
    const id =
      kind === "note"
        ? repository.createFromDraft(date, text, photoId)
        : kind === "task"
          ? !photo && repository.addDailyTask(date, text)
            ? "task"
            : ""
          : repository.appendDailyCapture(date, text, photoId);
    if (!id) throw new RejectedDraft();
    pending = { ...input, id };
    byDay.set(key, pending);
    if (kind === "message") reveal(id);
  }
  try {
    if (repeat) await repository.retryLocalWrite();
    else await repository.flush();
  } catch {
    pending.failed = true;
    throw new PendingWrite();
  }
  if (byDay.get(key) === pending) byDay.delete(key);
  if (photo) void photos.sync();
  return pending.id;
}

type ByDate = Record<string, string>;
type Texts = { drafts: ByDate; taskDrafts: ByDate };
type Drafts = Texts & { photoDrafts: ByDate };

export const draftPrefix = (account: string, tab = "") => "doompile:drafts:" + account + ":" + tab + ":";

function map(raw: unknown, image = false): ByDate {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Unreadable draft");
  const values: ByDate = {};
  for (const [day, value] of Object.entries(raw)) {
    if (!value) continue;
    if (!validDateKey(day) || typeof value !== "string") throw new Error("Invalid draft");
    if (image) photoMime(value);
    values[day] = value;
  }
  return values;
}

/** Separate photo bytes so a keystroke never re-encodes megabytes of images.
 * The queue serializes a quick send behind any earlier nonempty draft. */
export class DailyDrafts {
  private queue = Promise.resolve();
  private previous: Partial<Drafts> = {};
  constructor(
    private storage: Storage,
    private prefix: string,
  ) {}
  async load(): Promise<Drafts> {
    const [text, images] = await Promise.all(
      ["text", "photos"].map((key) => this.storage.getItem(this.prefix + key)),
    );
    const fields = JSON.parse(text || '{"drafts":{},"taskDrafts":{}}');
    const result = {
      drafts: map(fields.drafts),
      taskDrafts: map(fields.taskDrafts),
      photoDrafts: map(JSON.parse(images || "{}"), true),
    };
    this.previous = result;
    return result;
  }
  save({ drafts, taskDrafts, photoDrafts }: Drafts) {
    const work = this.queue.then(async () => {
      if (this.previous.drafts !== drafts || this.previous.taskDrafts !== taskDrafts) {
        await this.storage.setItem(
          this.prefix + "text",
          JSON.stringify({ drafts: map(drafts), taskDrafts: map(taskDrafts) }),
        );
        this.previous = { ...this.previous, drafts, taskDrafts };
      }
      if (this.previous.photoDrafts !== photoDrafts) {
        await this.storage.setItem(this.prefix + "photos", JSON.stringify(map(photoDrafts, true)));
        this.previous = { ...this.previous, photoDrafts };
      }
    });
    this.queue = work.catch(() => {});
    return work;
  }
}

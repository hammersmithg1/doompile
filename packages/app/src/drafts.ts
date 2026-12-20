import type { JSONContent } from "@tiptap/core";
import { blocksFromText, documentText } from "../../editor/src/content";
import { documentKey } from "../../editor/src/document-key";
import { validDocument } from "./cache";
import { type Storage, uuid } from "./model";
import { localDateKey, validDateKey } from "./daily";
import { photoMime, type Photos } from "./photos";
import type { NotesRepository } from "./repository";

export type DailySession = {
  date: string;
  days: string[];
  drafts: Record<string, string>;
  taskDrafts: Record<string, string>;
  photoDrafts: Record<string, string>;
  documents?: Record<string, JSONContent>;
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

/** Expansion is a local view. The transient origin lets the existing editor
 * resume at the end, but no ID is published until the user creates a note. */
export function draftDocument(text: string, document?: JSONContent): JSONContent {
  return document ?? {
    type: "doc",
    attrs: { editorVersion: 2, inboxOriginId: uuid() },
    content: [...blocksFromText(text), { type: "paragraph" }],
  };
}

export function removeDocument(session: DailySession, date: string) {
  if (!session.documents?.[date]) return session.documents;
  const documents = { ...session.documents };
  delete documents[date];
  return documents;
}

/** Only return to a plain input if doing so is lossless. An embedded task,
 * indent, heading, link or emphasis must survive a collapse and restart. */
export function updateDraft(session: DailySession, date: string, document: JSONContent): DailySession {
  const blocks = document.content ?? [];
  const text = documentText(document).replace(/\n$/, "");
  const plain = blocksFromText(text);
  if (blocks.length === plain.length + 1) plain.push({ type: "paragraph" });
  const structured = documentKey({ type: "doc", content: blocks }) !== documentKey({ type: "doc", content: plain });
  return {
    ...session,
    drafts: { ...session.drafts, [date]: text },
    documents: structured ? { ...session.documents, [date]: document } : removeDocument(session, date),
  };
}

export function clearLocalDraft(session: DailySession, date: string): DailySession {
  return {
    ...session,
    drafts: { ...session.drafts, [date]: "" },
    photoDrafts: { ...session.photoDrafts, [date]: "" },
    documents: removeDocument(session, date),
    draftVersion: (session.draftVersion ?? 0) + (date === session.date ? 1 : 0),
  };
}

/** Daily owns its typing state. Only the composer and persistence subscribe to
 * input, so the global navigation and unrelated editors stay quiet. The store
 * outlives the page, including navigation away while a save is in flight. */
export class DailySessionStore {
  private snapshot = initialDailySession();
  private listeners = new Set<() => void>();
  private writing = new Map<string, { original: string }>();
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
    for (const date of this.writing.keys()) {
      if (next.drafts[date] || next.photoDrafts[date] || next.documents?.[date]) this.writing.delete(date);
    }
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  };

  /** The field is free as soon as the repository accepts a message. Keep the
   * last draft on disk until the note is durable or the user types again. */
  forStorage() {
    if (!this.writing.size) return this.snapshot;
    const drafts = { ...this.snapshot.drafts };
    for (const [date, pending] of this.writing) drafts[date] = pending.original;
    return { ...this.snapshot, drafts };
  }

  acceptText(date: string, text: string) {
    const original = this.snapshot.drafts[date];
    if (!original || original.trim() !== text || this.snapshot.photoDrafts[date]) return;
    const pending = { original };
    this.writing.set(date, pending);
    this.update((s) => ({ ...s, drafts: { ...s.drafts, [date]: "" } }));
    return (saved: boolean) => {
      // A newer draft, even an identical message, owns the field now.
      if (this.writing.get(date) !== pending) return false;
      this.writing.delete(date);
      this.update((s) =>
        saved
          ? { ...s }
          : {
              ...s,
              drafts: { ...s.drafts, [date]: original },
              draftVersion: (s.draftVersion ?? 0) + (s.date === date ? 1 : 0),
            },
      );
      return true;
    };
  }
}

type Submission = {
  date: string;
  text: string;
  photo: string;
  kind: "message" | "task" | "note";
  inline?: boolean;
  document?: JSONContent;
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
      if ((session.photoDrafts[date] ?? "") !== photo || session.documents?.[date] !== value.document) return session;
      return clearLocalDraft(session, date);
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
  composer?: DailySessionStore,
) {
  const { date, text, photo, kind } = input;
  const byDay = unconfirmed.get(repository) ?? new Map<string, Pending>();
  unconfirmed.set(repository, byDay);
  const key = date + ":" + (input.inline ? "inline" : kind);
  const previous = byDay.get(key);
  const quick = kind === "message" && !photo && composer;
  const repeat =
    previous &&
    (!quick || previous.failed) &&
    previous.text === text &&
    previous.document === input.document &&
    previous.photo === photo &&
    previous.kind === kind;
  let pending: Pending;
  if (repeat) {
    pending = previous;
    if (quick) pending.failed = false;
  } else {
    const photoId = photo ? await photos.store(photo) : undefined;
    const id =
      kind === "note"
        ? repository.createFromDraft(date, text, photoId, input.document)
        : kind === "task"
          ? !photo && repository.addDailyTask(date, text)
            ? "task"
            : ""
          : repository.appendDailyCapture(date, text, photoId);
    if (!id) throw new RejectedDraft();
    pending = { ...input, id };
    byDay.set(key, pending);
  }
  const settle = quick ? quick.acceptText(date, text) : undefined;
  if (kind === "message" && (!repeat || quick)) reveal(pending.id);
  try {
    if (repeat) await repository.retryLocalWrite();
    else await repository.flush();
  } catch {
    if (settle && !settle(false)) {
      if (byDay.get(key) === pending) byDay.delete(key);
    } else pending.failed = true;
    throw new PendingWrite();
  }
  settle?.(true);
  if (byDay.get(key) === pending) byDay.delete(key);
  if (photo) void photos.sync();
  return pending.id;
}

type ByDate = Record<string, string>;
type Texts = { drafts: ByDate; taskDrafts: ByDate; documents?: DailySession["documents"] };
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

function documentMap(raw: unknown) {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Unreadable drafts");
  const result: Record<string, JSONContent> = {};
  for (const [day, value] of Object.entries(raw)) {
    if (!validDateKey(day) || value?.type !== "doc" || !validDocument(value)) throw new Error("Invalid draft");
    result[day] = value;
  }
  return result;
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
      ...(fields.documents !== undefined ? { documents: documentMap(fields.documents) } : {}),
    };
    this.previous = result;
    return result;
  }
  save({ drafts, taskDrafts, photoDrafts, documents }: Drafts) {
    const work = this.queue.then(async () => {
      if (this.previous.drafts !== drafts || this.previous.taskDrafts !== taskDrafts || this.previous.documents !== documents) {
        await this.storage.setItem(
          this.prefix + "text",
          JSON.stringify({ drafts: map(drafts), taskDrafts: map(taskDrafts), documents: documentMap(documents) }),
        );
        this.previous = { ...this.previous, drafts, taskDrafts, documents };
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

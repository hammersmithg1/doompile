import {
  documentText,
  newNote,
  uuid,
  type Note,
  type Storage,
  type SaveStatus,
  type RecordingMetadata,
} from "./model";
import {
  agendaIndex,
  eventForNote,
  meetingBrief,
  meetingDocument,
  occurrenceDraft,
  paragraph,
  planAttrs,
  slotId,
  type Event,
  type MeetingDraft,
} from "./agenda";
import { activity, logStatus, withActivity } from "./activity";
import { validAttachment, type Attachment } from "../../editor/src/attachments";
import { planMove, type NoteDrop } from "./note-order";
import { library, patchTask, type Task, type TaskPatch } from "./library";
import { noteProperties, propertyNameKey, sameProperty, type NoteProperty } from "./properties";
import { contactDraft, isPerson, personDraft, withAssignment, type Assignment, type PersonTarget } from "./person-model";
import { personMergePlan, personRedirect, retiredPerson } from "./person-merge";
import { currentTask, inlineDocument, isTaskNote, legacyItemId, pageChanges, pageDocument, pageTask, statusAfter, taskOriginKey } from "./task-pages";
import { RemoteError, SyncUnavailable } from "./network";
import { samePart, type Delivery, type RowPart } from "./delivery";
import {
  dailyCaptures,
  dailyNoteDate,
  type DailyCapture,
  dailyNoteId,
  dailyTasks,
  emptyDailyDocument,
  isCaptureNode,
  isDailyTaskList,
  noteParentId,
  quickCaptureNode,
  meetingCaptureNode,
  meetingRecordingNode,
  uuidPattern,
  validRecordingMetadata,
  voiceCaptureNode,
  type NoteMetadata,
} from "./daily";
import { deletionFor, insertAt, inTrash, removedCapture, withoutTrash, type Deletion } from "./trash";
import { cutChecklistItem, restoreChecklistItem, validChecklistArchive } from "./task-trash";
import type { JSONContent } from "@tiptap/core";
import {
  blocksFromText,
  documentTitle,
  documentPreview,
  isBlockDocument,
  noteDocument,
} from "../../editor/src/content";
import {
  emptyCache,
  readCache,
  mergeCache,
  mergeForStorage,
  MergeLimitError,
  sameMutation,
  validNote,
  validVersion,
  type Cache,
  type Pending,
} from "./cache";
import { equal, versionKey } from "./merge";
import {
  checkpoint,
  archiveFits,
  mergeHistory,
  summarize,
  type CachedVersion,
  type NoteVersion,
  type VersionPage,
} from "./history";

export type Snapshot = {
  ready: boolean;
  notes: Note[];
  trash: Note[];
  status: SaveStatus;
  error: string | null;
};
/** Only explicit changes on this device are eligible for calendar export.
 * Network pulls, viewing an occurrence and ICS imports never emit a change. */
export type LocalMeeting = {
  noteId: string;
  meetingId: string;
  kind: "plan" | "edit" | "recording";
};
export interface Remote {
  list(): Promise<Note[]>;
  changes?(after?: string): Promise<{ notes: Note[]; cursor?: string }>;
  put(note: Note, baseRevision: number, baseNote?: Note): Promise<{ note: Note } | { current: Note | null }>;
  history?(id: string, before?: number): Promise<VersionPage>;
  version?(id: string, version: string): Promise<NoteVersion>;
  archive?(version: NoteVersion): Promise<void>;
}
const readError = "Не удалось прочитать заметки на устройстве. Попробуй открыть приложение ещё раз.";
const writeError = "Не удалось сохранить на устройстве. Освободи место и повтори сохранение.";
// Disk writes and network writes each have one worker. A network operation may
// only use a snapshot whose exact generation has already reached local storage.
export class NotesRepository {
  private notes = new Map<string, Note>();
  private index?: { generation: number; notes: Note[]; trash: Note[]; taskPagesBySource: Map<string, Note[]> };
  private pending = new Map<string, Pending>();
  private versions: CachedVersion[] = [];
  private checkpointAt = new Map<string, number>();
  private listeners = new Set<() => void>();
  private disk: Promise<void> = Promise.resolve();
  private syncing: Promise<void> | null = null;
  private loading: Promise<void> | null = null;
  private writable = false;
  private generation = 0;
  private durableGeneration = 0;
  private committed = emptyCache();
  private diskIndex?: { cache: Cache; notes: Map<string, Note> };
  private sending = new Map<string, Pending>();
  private lastConfirmed?: number;
  private responseStatus?: number;
  private submitted = emptyCache();
  // Only use a cursor for snapshots this process has received and persisted.
  private cursor?: string;
  private committedText: string | null = null;
  private blocked = new Map<string, { operation: Pending; error: RemoteError }>();
  private draftIds = new Map<string, string>();
  private undoOriginal: { id: string; note: Note } | null = null;
  private stopStorage?: () => void;
  private refreshing: Promise<void> | null = null;
  private storageRead: Promise<void> = Promise.resolve();
  private refreshRequested = false;
  private snapshot: Snapshot = {
    ready: false,
    notes: [],
    trash: [],
    status: "saving",
    error: null,
  };
  constructor(
    readonly storage: Storage,
    readonly key: string,
    private remote?: Remote,
  ) {}
  getSnapshot = () => this.snapshot;
  private meetingListener?: (change: LocalMeeting) => void;
  onMeetingSaved(listener: (change: LocalMeeting) => void) {
    this.meetingListener = listener;
    return () => {
      if (this.meetingListener === listener) this.meetingListener = undefined;
    };
  }
  transferSummary() {
    return {
      pending: [...this.pending.keys()],
      sending: this.sending.size,
      responseStatus: this.blocked.values().next().value?.error.status ?? this.responseStatus,
      lastConfirmed: this.lastConfirmed,
    };
  }
  delivery(note: Note, part?: RowPart): Delivery {
    const operation = this.pending.get(note.id);
    if (this.durableGeneration !== this.generation) {
      if (this.diskIndex?.cache !== this.committed)
        this.diskIndex = { cache: this.committed, notes: new Map(this.committed.notes.map(n => [n.id, n])) };
      if (!samePart(note, this.diskIndex.notes.get(note.id), part))
        return this.snapshot.status === "error" ? "failed" : "saving";
    }
    if (!this.remote) return "local";
    // Revision zero can be the previous *local* edit of an unsent day.
    // Only the accepted base can vouch for an unchanged sibling.
    if (!operation && note.revision > 0) return "confirmed";
    if (operation && operation.baseRevision > 0 && operation.baseRevision === operation.baseNote?.revision &&
      samePart(note, operation.baseNote, part)) return "confirmed";
    if (this.blocked.has(note.id) || this.responseStatus) return "failed";
    const active = this.sending.get(note.id);
    return active && samePart(note, active.note, part) ? "sending" : "local";
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.stopStorage && this.storage.subscribe)
      this.stopStorage = this.storage.subscribe(this.key, () => {
        void this.refreshStorage();
      });
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) {
        this.stopStorage?.();
        this.stopStorage = undefined;
      }
    };
  };
  private cache(): Cache {
    return {
      version: 3,
      notes: [...this.notes.values()],
      pending: [...this.pending.values()],
      history: this.versions,
    };
  }
  private install(cache: Cache) {
    this.index = undefined;
    this.notes = new Map(cache.notes.map((n) => [n.id, n]));
    this.pending = new Map(cache.pending.map((p) => [p.note.id, p]));
    this.versions = cache.history ?? [];
  }
  private pullStorage(): Promise<void> {
    const read = this.storageRead
      .catch(() => {})
      .then(async () => {
        if (!this.writable || !this.storage.updateItem) return;
        for (;;) {
          await this.settledDisk();
          const base = this.committed;
          const text = await this.storage.getItem(this.key);
          // A completed local transaction supersedes an older in-flight read.
          if (base !== this.committed) continue;
          if (text === this.committedText) return;
          const incoming = readCache(text);
          const merged = mergeCache(base, this.cache(), incoming);
          this.submitted = mergeCache(base, this.submitted, incoming).cache;
          this.committed = incoming;
          this.committedText = text;
          this.install(merged.cache);
          this.emit(
            this.durableGeneration !== this.generation
              ? "saving"
              : this.remote && this.pending.size
                ? "offline"
                : "saved",
            null,
          );
          return;
        }
      });
    this.storageRead = read;
    return read;
  }
  private refreshStorage(): Promise<void> {
    this.refreshRequested = true;
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      do {
        this.refreshRequested = false;
        await this.pullStorage();
      } while (this.refreshRequested);
    })()
      .catch((error) => {
        this.emit("error", error instanceof MergeLimitError ? error.message : readError);
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }
  /** A server acknowledgement can be newer than the last published snapshot
   * while its disk write is completing. Edits must use both its content and
   * revision, without exposing a download to the UI before it is durable. */
  private currentIndex() {
    if (this.index?.generation === this.generation) return this.index;
    const notes: Note[] = [];
    const trash: Note[] = [];
    const taskPagesBySource = new Map<string, Note[]>();
    for (const note of this.notes.values()) {
      if (note.deletedAt) continue;
      if (inTrash(note)) {
        trash.push(note);
        continue;
      }
      notes.push(note);
      const source = note.content.attrs?.taskSourceId;
      if (!source) continue;
      const pages = taskPagesBySource.get(source) ?? [];
      pages.push(note);
      taskPagesBySource.set(source, pages);
    }
    notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    trash.sort((a, b) => String(b.content.attrs?.trashedAt).localeCompare(String(a.content.attrs?.trashedAt)));
    this.index = { generation: this.generation, notes, trash, taskPagesBySource };
    return this.index;
  }
  private emit(status = this.snapshot.status, error = this.snapshot.error, force = false) {
    for (const [id, failure] of this.blocked)
      if (!sameMutation(this.pending.get(id), failure.operation)) this.blocked.delete(id);
    const blocked = this.blocked.values().next().value;
    if (error === null && blocked) {
      error = blocked.error.message;
      if (status === "saved" || status === "offline") status = "error";
    }
    const { notes, trash } = this.currentIndex();
    if (
      !force && notes === this.snapshot.notes &&
      status === this.snapshot.status &&
      error === this.snapshot.error &&
      this.snapshot.ready === this.writable
    )
      return;
    this.snapshot = { ready: this.writable, notes, trash, status, error };
    for (const listener of this.listeners) listener();
  }
  load(): Promise<void> {
    if (this.writable) return Promise.resolve();
    if (this.loading) return this.loading;
    this.loading = this.readCache().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }
  private async readCache() {
    try {
      const raw = await this.storage.getItem(this.key);
      const cache = readCache(raw);
      if (this.storage.updateItem) this.committedText = raw;
      this.install(cache);
      this.committed = cache;
      this.submitted = cache;
      this.writable = true;
      this.emit(this.remote && this.pending.size ? "offline" : "saved", null);
      if (this.remote) void this.sync();
    } catch {
      // Failed/corrupt reads never authorize an empty snapshot to replace disk.
      this.emit("error", readError);
    }
  }
  private persist(): Promise<void> {
    if (!this.writable) return Promise.reject(new Error("cache is unreadable"));
    const generation = this.generation;
    const local = this.cache();
    const base = this.submitted;
    this.submitted = local;
    const result = this.disk
      .then(
        () => base,
        () => this.committed,
      )
      .then(async (effectiveBase) => {
        if (this.storage.updateItem) {
          let saved: Cache = local;
          let serialized: string | undefined;
          const raw = await this.storage.updateItem(this.key, (current) => {
            const onDisk = current === this.committedText ? this.committed : readCache(current);
            // The common case is a single editor. Only reconcile if another
            // writer advanced the shared account cache since we last read it.
            saved = onDisk === effectiveBase ? local : mergeCache(effectiveBase, local, onDisk).cache;
            serialized = JSON.stringify(saved);
            return serialized;
          });
          const stored = raw === serialized ? saved : readCache(raw);
          this.committedText = raw;
          this.committed = stored;
          if (stored !== local) {
            const merged = mergeCache(local, this.cache(), stored);
            this.submitted =
              this.submitted === local ? stored : mergeCache(local, this.submitted, stored).cache;
            this.install(merged.cache);
          }
        } else {
          await this.storage.setItem(this.key, JSON.stringify(local));
          this.committed = local;
        }
        this.durableGeneration = Math.max(this.durableGeneration, generation);
      });
    this.disk = result;
    return result;
  }
  private async settledDisk() {
    // A new edit can queue a write while an earlier write is resolving.
    for (;;) {
      const current = this.disk;
      await current;
      if (current === this.disk) return;
    }
  }
  private mutate(note: Note) {
    this.mutateMany([note]);
  }
  /** A recording note and its inbox reference must reach disk together. */
  private mutateMany(notes: Note[], bulk = false) {
    if (!this.writable) {
      this.emit("error", readError);
      return;
    }
    if (!notes.every(validNote)) {
      this.emit("error", "Не удалось сохранить заметку. Проверь её размер и количество блоков.");
      return;
    }
    const history: CachedVersion[] = [];
    for (let note of notes) {
      this.blocked.delete(note.id);
      const previous = this.notes.get(note.id);
      if (!bulk && previous && note.content.attrs?.contactTitle && previous.title !== note.title) {
        const attrs = { ...note.content.attrs };
        delete attrs.contactTitle;
        note = { ...note, content: { ...note.content, attrs } };
      }
      if (previous && Date.now() - (this.checkpointAt.get(note.id) ?? 0) >= 60_000) {
        history.push(checkpoint(previous));
        this.checkpointAt.set(note.id, Date.now());
      } else if (!previous) this.checkpointAt.set(note.id, Date.now());
      this.notes.set(note.id, note);
      const previousDraft = this.draftIds.get(note.id);
      const draftId =
        previousDraft && [...this.pending.values()].some((p) => p.draftId === previousDraft)
          ? previousDraft
          : uuid();
      this.draftIds.set(note.id, draftId);
      this.pending.set(note.id, {
        note,
        baseRevision: this.pending.get(note.id)?.baseRevision ?? note.revision,
        mutationId: uuid(),
        draftId,
        ...(bulk ? { bulk: true } : {}),
        baseNote: this.pending.get(note.id)?.baseNote ?? previous,
      });
    }
    if (history.length) this.versions = mergeHistory(this.versions, history);
    const generation = ++this.generation;
    this.emit("saving", null);
    void this.persist()
      .then(() => {
        if (generation === this.generation)
          this.emit(this.remote && this.pending.size ? "offline" : "saved", null);
        if (this.remote) void this.sync();
      })
      .catch((error) => {
        if (generation === this.generation)
          this.emit("error", error instanceof MergeLimitError ? error.message : writeError);
      });
  }
  create(parentId?: string | null) {
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    const note = newNote();
    const parent = parentId ? this.notes.get(parentId) : null;
    if (parent && !parent.deletedAt && !inTrash(parent) && !dailyNoteDate(parent))
      note.content.attrs = { ...note.content.attrs, parentId: parent.id };
    this.mutate(note);
    return note.id;
  }
  /** A day backup keeps dailyDate for restoration. It must never become
   * the target of an editor, capture, shared item or arriving voice memo. */
  private activeDay(date: string) {
    return this.currentIndex().notes.find((note) => dailyNoteDate(note) === date);
  }
  ensureDaily(date: string): string {
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    const existing = this.activeDay(date);
    if (existing) return existing.id;
    const id = dailyNoteId(date);
    const previous = this.notes.get(id);
    if (previous) {
      // Opening a deleted day starts a new empty document. Only an explicit
      // undo restores the deleted body; its archived versions remain intact.
      this.mutate({
        ...previous,
        title: "",
        preview: "",
        content: emptyDailyDocument(date),
        deletedAt: null,
        updatedAt: new Date().toISOString(),
      });
      return id;
    }
    const note = { ...newNote(), id, content: emptyDailyDocument(date) };
    this.mutate(note);
    return id;
  }
  private saveDraftNotes(...notes: Note[]): boolean {
    // Preflight both sides of the link. A rejected draft stays in the composer.
    if (!this.writable || !notes.every((note) => validNote(note) && archiveFits(note))) return false;
    this.mutateMany(notes);
    return true;
  }
  private saveRecording(...notes: Note[]) {
    // A caller may acknowledge the underlying audio only after flush().
    if (!this.saveDraftNotes(...notes))
      throw new Error("Заметка заполнена. Аудио осталось на устройстве. Освободи место в заметке и повтори сохранение.");
  }
  appendDailyCapture(date: string, text: string, photoId?: string): string {
    const value = text.trim();
    if ((!value && !photoId) || (photoId && (!uuidPattern.test(photoId) || value.length > 8192))) return "";
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    const note = this.recordingDaily(date);
    const captureId = uuid();
    const capturedAt = new Date().toISOString();
    const node: JSONContent = photoId
      ? { type: "photo", attrs: { photoId, caption: value, captureId, capturedAt } }
      : quickCaptureNode(captureId, value, capturedAt);
    const next = this.changedDocument(note, {
      ...note.content,
      content: [...(note.content.content ?? []), node],
    });
    return this.saveDraftNotes(next) ? captureId : "";
  }

  createFromDraft(date: string, text: string, photoId?: string, document?: JSONContent) {
    if (!this.writable || (photoId && !uuidPattern.test(photoId))) return "";
    const note = newNote();
    const captureId = uuid();
    const body = text.trim();
    const content: JSONContent = {
      type: "doc",
      attrs: { editorVersion: 2, sourceDate: date, inboxOriginId: captureId },
      content: [
        ...(document?.content ?? (body || !photoId ? blocksFromText(body) : [])),
        ...(photoId ? [{ type: "photo", attrs: { photoId, caption: "" } }] : []),
        ...(document && !photoId && document.content?.at(-1)?.type === "paragraph" ? [] : [paragraph()]),
      ],
    };
    const daily = this.recordingDaily(date);
    const draft = this.changedDocument(note, content);
    const link = this.noteLink(draft, captureId, note.createdAt);
    const linked = this.changedDocument(daily, {
      ...daily.content,
      content: [...(daily.content.content ?? []), link],
    });
    return this.saveDraftNotes(draft, linked) ? note.id : "";
  }

  appendPhoto(id: string, photoId: string): boolean {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || !uuidPattern.test(photoId)) return false;
    const doc = noteDocument(note);
    return this.saveDraftNotes(this.changedDocument(note, {
      ...doc,
      content: [...(doc.content ?? []), { type: "photo", attrs: { photoId, caption: "" } }, paragraph()],
    }));
  }

  // A file picker can outlive its originating editor. Never insert into the
  // newly selected note when a user changes tabs while a file is being read.
  appendAttachments(id: string, files: Attachment[]) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || !files.length || !files.every(validAttachment)) return false;
    const doc = noteDocument(note);
    const blocks = files.map(file => file.photo
      ? { type: "photo", attrs: { photoId: file.fileId, caption: "" } }
      : { type: "attachment", attrs: { ...file } });
    return this.saveDraftNotes(this.changedDocument(note, {
      ...doc, content: [...(doc.content ?? []), ...blocks, paragraph()],
    }));
  }

  private noteLink(target: Note, captureId: string, capturedAt: string): JSONContent {
    return {
      type: "noteLink",
      attrs: {
        noteId: target.id,
        title: target.title || "Без названия",
        startedAt: capturedAt,
        captureId,
        capturedAt,
        durationMs: 0,
      },
    };
  }

  promoteCapture(date: string, captureId: string, expected?: JSONContent, targetId?: string): string {
    const daily = this.recordingDaily(date);
    const original = daily.content.content?.find((n) => n.attrs?.captureId === captureId);
    if (!this.writable || !original || !isCaptureNode(original) || (expected && !equal(original, expected)))
      return "";
    if (original.type === "noteLink" || original.type === "meetingLink")
      return original.attrs?.noteId as string;
    // Retain the immutable capture identity so its inbox link can find the
    // exact block again, even if the destination document has grown.
    const block = original;
    const target = targetId ? this.notes.get(targetId) : undefined;
    if (targetId && (!target || target.deletedAt || inTrash(target) || dailyNoteDate(target))) return "";
    const doc = target
      ? noteDocument(target)
      : {
          type: "doc",
          attrs: { editorVersion: 2, sourceDate: date, inboxOriginId: captureId },
          content: [],
        };
    const blocks = doc.content ?? [];
    const last = blocks.at(-1);
    // Keep the trailing editing line instead of adding a blank line between
    // every pair of filed items. Leave the first block and all anchors intact.
    // Tiptap writes indent: 0 when a document is first edited.
    const reuseEnd = blocks.length > 1 && last?.type === "paragraph" &&
      !last.content?.length && !last.marks?.length &&
      Object.entries(last.attrs ?? {}).every(([key, value]) => value == null || (key === "indent" && value === 0));
    const draft = this.changedDocument(target ?? newNote(), {
      ...doc,
      content: reuseEnd ? [...blocks.slice(0, -1), block, last] : [...blocks, block, paragraph()],
    });
    const link = this.noteLink(draft, captureId, original.attrs?.capturedAt || draft.createdAt);
    return this.saveDraftNotes(
      draft,
      this.changedDocument(daily, {
        ...daily.content,
        content: daily.content.content!.map((n) => (n === original ? link : n)),
      }),
    ) ? draft.id : "";
  }

  captureToTask(date: string, captureId: string, expected?: JSONContent) {
    const daily = this.recordingDaily(date);
    const node = daily.content.content?.find((n) => n.attrs?.captureId === captureId);
    if (
      !this.writable ||
      (expected && !equal(node, expected)) ||
      node?.type !== "paragraph" ||
      !isCaptureNode(node) ||
      !documentText(node).trim()
    )
      return false;
    const content = daily.content.content!.filter((n) => n !== node);
    return this.saveDraftNotes(
      this.withTask(daily, content, { ...node, attrs: undefined }, { taskId: captureId }),
    );
  }

  changeCapture(date: string, captureId: string, text: string | null, expected?: JSONContent) {
    const daily = this.recordingDaily(date);
    const node = daily.content.content?.find((n) => n.attrs?.captureId === captureId);
    if (!this.writable || !node || !isCaptureNode(node) || (expected && !equal(node, expected))) return false;
    if (text !== null && (node.type !== "paragraph" || !text.trim())) return false;
    const replacement =
      text === null
        ? []
        : [quickCaptureNode(captureId, text.trim(), node.attrs?.capturedAt || daily.createdAt)];
    this.versions = mergeHistory(this.versions, [checkpoint(daily)]);
    return this.saveDraftNotes(
      this.changedDocument(daily, {
        ...daily.content,
        content: daily.content.content!.flatMap((n) => (n === node ? replacement : [n])),
      }),
    );
  }

  /** One local batch hides the linked page or clips just the filed block,
   * removes its receipt, and retains the exact material needed for restoration. */
  deleteCapture(date: string, item: DailyCapture, expected: Deletion, expectedTarget?: Note): string {
    const daily = this.recordingDaily(date);
    const blocks = daily.content.content ?? [];
    const index = blocks.findIndex((n) => n.attrs?.captureId === item.id);
    if (!this.writable || index < 0 || !equal(blocks[index], item.node)) return "";
    const target = item.noteId ? this.notes.get(item.noteId) : undefined;
    const kind = deletionFor(item, date, target);
    if (kind !== expected || kind === "unlink" || (expectedTarget &&
        (!target || target.id !== expectedTarget.id || target.title !== expectedTarget.title ||
          !equal(target.content, expectedTarget.content)))) return "";
    const changed = this.changedDocument(daily, { ...daily.content, content: blocks.filter((_, i) => i !== index) });
    const trashedAt = new Date().toISOString();
    const receipt = { trashedAt, trashKind: kind, trashDay: date, trashIndex: index };
    if (kind === "note" || kind === "meeting") {
      if (!target || !item.capturedAt) return "";
      const archived = { ...target, updatedAt: trashedAt, content: {
        ...target.content,
        attrs: { ...target.content.attrs, ...receipt, trashCaptureId: item.id,
          trashCapturedAt: item.capturedAt, trashDuration: item.durationMs ?? 0 },
      } };
      const root = this.skippedOccurrence(target, true);
      return this.archiveWithTasks(target, archived, changed, ...(root ? [root] : [])) ? archived.id : "";
    }
    const archive: JSONContent = { type: "doc", attrs: { editorVersion: 2, ...receipt }, content: [blocks[index]] };
    const changes = [changed];
    if (kind === "fragment") {
      if (!target || target.deletedAt || inTrash(target)) return "";
      const original = target.content.content ?? [];
      const slot = original.findIndex((n) => n.attrs?.captureId === item.id);
      if (slot < 0) return "";
      archive.attrs!.trashTargetIndex = slot;
      archive.content!.push(original[slot]);
      const retained = original.filter((_, i) => i !== slot);
      changes.push(this.changedDocument(target, { ...target.content, content: retained.length ? retained : [paragraph()] }));
    }
    const saved = this.changedDocument(newNote(), archive);
    return this.saveDraftNotes(saved, ...changes) ? saved.id : "";
  }

  trashNote(id: string, expected?: Note): boolean {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note)) return false;
    if (expected && (expected.id !== id || expected.title !== note.title || !equal(expected.content, note.content))) return false;
    if (dailyNoteDate(note)) {
      // Keep the canonical day ID reusable if another message arrives before restoration.
      const now = new Date().toISOString();
      const backup = { ...note, id: uuid(), revision: 0, updatedAt: now, content: {
        ...note.content, attrs: { ...note.content.attrs, trashedAt: now, trashKind: "day", trashDayId: id },
      } };
      return this.archiveWithTasks(note, backup, { ...note, updatedAt: now, deletedAt: now });
    }
    for (const day of this.currentIndex().notes) {
      const date = dailyNoteDate(day);
      if (!date) continue;
      for (const item of dailyCaptures(day)) {
        if (item.noteId !== id) continue;
        const kind = deletionFor(item, date, note);
        if (kind === "meeting" || kind === "note") return !!this.deleteCapture(date, item, kind, note);
      }
    }
    const root = this.skippedOccurrence(note, true);
    const trashedAt = new Date().toISOString();
    const archived = { ...note, updatedAt: trashedAt, content: {
      ...note.content, attrs: { ...note.content.attrs, trashedAt, trashKind: "note" },
    } };
    return this.archiveWithTasks(note, archived, ...(root ? [root] : []));
  }

  /** Revalidate both sides of the link captured at menu/swipe time. A task
   * created meanwhile at the same path must never become the delete target. */
  trashChecklistItem(task: Task, expected: readonly Note[]): string {
    if (!task.path) return "";
    const unchanged = (id: string) => {
      const current = this.notes.get(id);
      const previous = expected.find(note => note.id === id);
      if (current && previous && !current.deletedAt && !inTrash(current) &&
          current.title === previous.title && equal(current.content, previous.content)) return current;
    };
    const owner = unchanged(task.noteId);
    if (!owner) return "";
    const links = this.currentIndex().taskPagesBySource.get(owner.id)?.filter(n => taskOriginKey(n) === task.key) ?? [];
    if (links.length > 1 || links[0]?.id !== task.pageId) return "";
    const id = task.taskId ?? uuid();
    const content = patchTask(owner, task, {}, id);
    if (!content) return "";
    const page = task.pageId ? unchanged(task.pageId) : this.taskDocument(task, id);
    if (!page || !isTaskNote(page) || page.id === owner.id) return "";
    const children = this.materializeTasks({ ...owner, content }, task.path);
    const details = this.materializeTasks(page);
    if (!children || !details) return "";
    const cut = cutChecklistItem(children.source.content, task.path);
    if (!cut) return "";
    const body = details.source.content;
    const archive = this.changedDocument(page, {
      ...body,
      attrs: { ...body.attrs, trashedAt: new Date().toISOString(), trashKind: "checklist", ...cut.attrs },
      content: [...(body.content ?? []), cut.saved],
    });
    if (!validChecklistArchive(archive.content)) return "";
    const edits = [archive, this.changedDocument(owner, cut.source), ...children.pages, ...details.pages];
    if (new Set(edits.map(note => note.id)).size !== edits.length) return "";
    return this.saveDraftNotes(...edits) ? archive.id : "";
  }

  /** Materialize unopened checkboxes before their source leaves the index.
   * Deleting a single item leaves its child tasks available independently. */
  private materializeTasks(source: Note, below?: string) {
    const linked = new Set(this.currentIndex().notes.map(taskOriginKey));
    const pages: Note[] = [];
    const used = new Set<string>();
    for (const task of library([source]).tasks) {
      if (!task.path || (below && !task.path.startsWith(below + "."))) continue;
      const proposed = task.taskId || legacyItemId(task);
      const id = used.has(proposed) || (!task.taskId && this.notes.has(proposed)) ? uuid() : proposed;
      used.add(id);
      if (id !== task.taskId) {
        const content = patchTask(source, task, {}, id);
        if (!content) return;
        source = { ...source, content };
      }
      if (!linked.has(source.id + "/" + id)) pages.push(this.taskDocument(task, id));
    }
    return { source, pages };
  }

  private archiveWithTasks(source: Note, archive: Note, ...others: Note[]) {
    const saved = this.materializeTasks(source);
    if (!saved) return false;
    // Keep the original day ID on links even when the backup has another ID.
    const content = { ...saved.source.content, attrs: archive.content.attrs };
    return this.saveDraftNotes(...saved.pages, { ...archive, content }, ...others);
  }

  /** Checkboxes may have been completed, rescheduled or renamed while their
   * parent was in Trash. Rejoin by stable item ID, never by title or index. */
  private rejoinTasks(source: Note): Note {
    const pages = new Map<string, Task>();
    for (const note of this.currentIndex().taskPagesBySource.get(source.id) ?? []) {
      const task = pageTask(note);
      const key = taskOriginKey(note);
      if (task && key) pages.set(key, task);
    }
    if (!pages.size) return source;
    for (const item of library([source]).tasks) {
      const current = pages.get(item.key);
      if (!current || !item.path || currentTask(item, current)) continue;
      const patch: TaskPatch = { status: current.status, pinned: current.pinned };
      if (item.date !== current.date) patch.date = current.date;
      if (item.canRename && item.text.length <= 500 && current.text !== item.text && current.canRename)
        patch.text = current.text;
      const content = patchTask(source, item, patch);
      if (content) source = this.changedDocument(source, content);
    }
    return source;
  }

  restoreTrash(id: string): boolean {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || !inTrash(note)) return false;
    const attrs = note.content.attrs!;
    if (attrs.trashKind === "checklist") {
      const owner = this.notes.get(attrs.taskSourceId);
      const key = taskOriginKey(note);
      if (!owner || owner.deletedAt || inTrash(owner) || !key || !isTaskNote(note) ||
          this.currentIndex().taskPagesBySource.get(owner.id)?.some(page => taskOriginKey(page) === key)) return false;
      const restored = restoreChecklistItem(owner.content, note.content);
      if (!restored) return false;
      return this.saveDraftNotes(this.rejoinTasks(this.changedDocument(owner, restored.source)),
        this.rejoinTasks(this.changedDocument(note, restored.page)));
    }
    if (attrs.trashKind === "day") {
      const current = this.notes.get(attrs.trashDayId);
      const day = dailyNoteDate(note);
      if (!current || !day || (dailyNoteDate(current) !== day && !current.deletedAt)) return false;
      const saved = withoutTrash(note.content);
      if (!current.deletedAt) {
        const previous = saved.content ?? [];
        const existing = new Set(previous.map((node) => node.attrs?.captureId).filter(Boolean));
        const recent = current.content.content ?? [];
        if (recent.some((node) => existing.has(node.attrs?.captureId))) return false;
        const oldList = previous.find(isDailyTaskList);
        const newList = recent.find(isDailyTaskList);
        const combined = oldList && newList ? {
          ...oldList, content: [...(oldList.content ?? []), ...(newList.content ?? [])],
        } : null;
        saved.content = combined
          ? [...previous.map((n) => n === oldList ? combined : n), ...recent.filter((n) => n !== newList)]
          : [...previous, ...recent];
      }
      const now = new Date().toISOString();
      return this.saveDraftNotes(this.rejoinTasks(this.changedDocument({ ...current, deletedAt: null }, saved)),
        { ...note, deletedAt: now, updatedAt: now });
    }
    const restored: Note[] = [];
    const block = removedCapture(note);
    if (attrs.trashDay) {
      if (!block) return false;
      const day = this.recordingDaily(attrs.trashDay);
      if (day.content.content?.some((n) => n.attrs?.captureId === block.attrs?.captureId)) return false;
      restored.push(this.changedDocument(day, insertAt(day.content, block, attrs.trashIndex)));
    }
    const now = new Date().toISOString();
    if (attrs.trashKind === "fragment" || attrs.trashKind === "message") {
      if (!block) return false;
      if (attrs.trashKind === "fragment") {
        const target = this.notes.get(block.attrs?.noteId);
        const fragment = note.content.content?.[1];
        if (!target || target.deletedAt || inTrash(target) || dailyNoteDate(target) ||
            !fragment || fragment.attrs?.captureId !== block.attrs?.captureId ||
            target.content.content?.some((n) => n.attrs?.captureId === block.attrs?.captureId)) return false;
        restored.push(this.changedDocument(target, insertAt(target.content, fragment, attrs.trashTargetIndex)));
      }
      restored.push({ ...note, deletedAt: now, updatedAt: now });
    } else {
      let page: Note = { ...note, updatedAt: now, content: withoutTrash(note.content) };
      const key = taskOriginKey(page);
      if (key) {
        const owner = this.currentIndex().notes.find((n) => taskOriginKey(n) === key);
        if (owner) {
          // A new rich page now owns this same checkbox. Restore the earlier
          // document as a separate note, leaving both documents untouched.
          const attrs = { ...page.content.attrs };
          for (const field of ["taskOnly", "taskStatus", "taskPinned", "taskDeadline", "taskSourceId", "taskSourceItem"]) delete attrs[field];
          page.content = { ...page.content, attrs };
        } else {
          const linked = library(this.currentIndex().notes).tasks.find((task) => task.key === key);
          if (linked) {
            const content = pageChanges(page, {
              date: linked.date, pinned: linked.pinned, status: linked.status,
              ...(pageTask(page)?.canRename && linked.text.length <= 500 && !linked.text.includes("\n")
                ? { text: linked.text } : {}),
            });
            if (content) page = this.changedDocument(page, content);
          }
        }
      }
      const root = this.skippedOccurrence(page, false);
      if (root) restored.push(root);
      restored.push(this.rejoinTasks(page));
    }
    return this.saveDraftNotes(...restored);
  }

  createTask(text: string, patch: TaskPatch = {}, parentId?: string) {
    const title = text.trim();
    if (!title || title.length > 500 || /[\r\n]/.test(title)) return "";
    if (parentId) {
      const parent = this.notes.get(parentId);
      if (!parent || parent.deletedAt || inTrash(parent) || dailyNoteDate(parent)) return "";
    }
    const page = this.changedDocument(newNote(), pageDocument(title, parentId ? { parentId } : { taskOnly: true }));
    const doc = pageChanges(page, patch);
    return doc && this.saveTaskChanges([this.changedDocument(page, doc)], patch.assignment) ? page.id : "";
  }

  addActivity(id: string, text: string, files: Attachment[] = [], kind: "comment" | "result" = "comment") {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || (!isTaskNote(note) && !activity(note.content).length)) return false;
    const doc = withActivity(note.content, {
      id: uuid(), at: new Date().toISOString(), kind, author: "me", text: text.trim(),
      ...(files.length ? { files } : {}),
    });
    return !!doc && this.saveDraftNotes(this.changedDocument(note, doc));
  }

  makeTask(id: string) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || dailyNoteDate(note)) return false;
    if (isTaskNote(note)) return true;
    const doc = noteDocument(note);
    return this.saveDraftNotes(this.changedDocument(note, {
      ...doc, attrs: { ...doc.attrs, taskStatus: "todo" },
    }));
  }

  removeTaskProperties(id: string, expected?: Task) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || taskOriginKey(note)) return false;
    const task = pageTask(note);
    if (!task || (expected && (expected.key !== task.key || !currentTask(task, expected)))) return false;
    const attrs = { ...note.content.attrs };
    for (const field of ["taskOnly", "taskPinned", "taskStatus", "taskDeadline", "taskUrl", "boardRank"]) delete attrs[field];
    return this.saveDraftNotes(this.changedDocument(note, { ...note.content, attrs }));
  }

  /** No migration writes on read. Give an inline task its own rich document
   * when it needs one, binding it to a stable item even in older checklists. */
  openTask(task: Task): string {
    if (task.pageId) {
      const current = this.notes.get(task.pageId);
      return current && !current.deletedAt && !inTrash(current) && isTaskNote(current) ? current.id : "";
    }
    const source = this.notes.get(task.noteId);
    if (!source || !task.path) return "";
    const existing = task.taskId && this.currentIndex().taskPagesBySource.get(source.id)?.find((n) => taskOriginKey(n) === task.key);
    if (existing) return existing.id;
    const proposed = task.taskId || legacyItemId(task);
    const id = !task.taskId && this.notes.has(proposed) ? uuid() : proposed;
    const verified = patchTask(source, task, {}, id);
    if (!verified) return "";
    const page = this.taskDocument(task, id);
    const origin = task.taskId ? [] : [this.changedDocument(source, verified)];
    return this.saveDraftNotes(page, ...origin) ? page.id : "";
  }

  private taskDocument(task: Task, id: string) {
    const page = { ...newNote(), id: this.notes.has(id) ? uuid() : id };
    return this.changedDocument(page, inlineDocument(task, id));
  }

  patchTask(task: Task, patch: TaskPatch) {
    const note = this.notes.get(task.noteId);
    // A card can move before its first open. Its first status change
    // materializes the same page that an Open or Assign would have created.
    const logTransition = !task.daily && statusAfter(task, patch) !== task.status &&
      !!task.taskId && !this.notes.has(task.taskId);
    const proposed = task.path && !task.pageId && (patch.assignment || patch.boardRank || logTransition)
      ? task.taskId ?? legacyItemId(task) : undefined;
    const item = proposed && !task.taskId && this.notes.has(proposed) ? uuid() : proposed;
    const content = note && patchTask(note, task, patch, item);
    if (!note || !content) return false;
    const edits = task.path && task.taskId && patch.boardRank && Object.keys(patch).length === 1 ? [] :
      [this.changedDocument(note, logStatus(note.content.attrs?.taskStatus, content))];
    if (task.path) {
      const page = task.pageId ? this.notes.get(task.pageId)
        : task.taskId ? this.currentIndex().taskPagesBySource.get(task.noteId)?.find((n) => taskOriginKey(n) === task.key) : undefined;
      if (page) {
        if (page.deletedAt || inTrash(page) || taskOriginKey(page) !== task.key ||
            (page.content.attrs?.taskUrl ?? undefined) !== task.sourceUrl) return false;
        const changed = pageChanges(page, { ...patch, ...(!pageTask(page)?.canRename ? { text: undefined } : {}) });
        if (!changed) return false;
        edits.push(this.changedDocument(page, logStatus(page.content.attrs?.taskStatus, changed)));
      } else if (task.pageId || patch.sourceUrl) return false;
      else if (item) {
        const draft = this.taskDocument(task, item);
        const changed = pageChanges(draft, patch);
        if (!changed) return false;
        edits.push(this.changedDocument(draft, logStatus(draft.content.attrs?.taskStatus, changed)));
      }
    }
    return this.saveTaskChanges(edits, patch.assignment);
  }

  private saveTaskChanges(edits: Note[], assignment?: Assignment) {
    if (!assignment) return this.saveDraftNotes(...edits);
    const page = edits[edits.length - 1];
    if (!isTaskNote(page)) return false;
    const content = withAssignment(page, assignment);
    if (!content) return false;
    // A person's own checklist may also be assigned to that person. Mark
    // the already edited source rather than replacing it with a stale copy.
    const source = edits.length === 2 ? edits[0] : undefined;
    if (source && assignment.target && source.id === assignment.target.id) {
      const person = personDraft(assignment.target, source);
      return !!person && this.saveDraftNotes(person, this.changedDocument(page, content));
    }
    const person = assignment.target ? this.personChanges(assignment.target) : [];
    return !!person && this.saveDraftNotes(...edits.slice(0, -1), this.changedDocument(page, content), ...person);
  }

  /** Changes made directly inside the rich editor also reach the linked
   * checkbox. Never flatten a formatted title or rewrite its nested items. */
  private taskEdits(before: Note, after: Note) {
    const edits = [after];
    const key = taskOriginKey(after);
    const source = key && this.notes.get(after.content.attrs!.taskSourceId);
    if (source && !source.deletedAt && !inTrash(source) && source.id !== after.id) {
      const task = library([source]).tasks.find((t) => t.key === key);
      const page = pageTask(after);
      const previous = pageTask(before);
      if (page && task && previous && !currentTask(page, previous)) {
        const update: TaskPatch = {};
        if (page.status !== previous.status) update.status = page.status;
        if (page.date !== previous.date) update.date = page.date;
        if (page.pinned !== previous.pinned) update.pinned = page.pinned;
        if (page.text !== previous.text && task.canRename && after.title.trim()) update.text = page.text;
        if (Object.keys(update).length) {
          const content = patchTask(source, task, update);
          if (content) edits.push(this.changedDocument(source, content));
        }
      }
    }
    const links = this.currentIndex().taskPagesBySource.get(after.id);
    if (!links?.length && !before.content.content?.some(node =>
      node.type === "taskList" && !node.attrs?.dailyTasks)) return edits;
    const old = new Map(library([before]).tasks.map((item) => [item.key, item]));
    const tasks = new Map(library([after]).tasks.map((item) => [item.key, item]));
    const linked = new Set(links?.map(taskOriginKey));
    for (const [key, task] of tasks) {
      const previous = old.get(key);
      // A linked page may be in Trash. Leave that link recoverable instead
      // of creating another page for a transition on its original row.
      if (!task.path || task.daily || !task.taskId || !previous || previous.status === task.status ||
          linked.has(key) || this.notes.has(task.taskId)) continue;
      const page = this.taskDocument(task, task.taskId);
      edits.push(this.changedDocument(page, logStatus(previous.status, page.content)));
    }
    if (!links?.length) return edits;
    const plain = new Set<string>();
    const visit = (node: JSONContent) => {
      if (node.type === "taskItem" && node.attrs?.checkOnly && node.attrs.taskId)
        plain.add(after.id + "/" + node.attrs.taskId);
      node.content?.forEach(visit);
    };
    visit(after.content);
    for (const page of links) {
      const key = taskOriginKey(page);
      if (!key || edits.some((n) => n.id === page.id)) continue;
      const task = tasks.get(key);
      const previous = old.get(key);
      if (!task && plain.has(key) && isTaskNote(page)) {
        // Keep the full page and its identity. Converting the row back to a
        // task can reconnect its body, files and activity, including on undo.
        const attrs = { ...page.content.attrs };
        delete attrs.taskStatus;
        delete attrs.taskOnly;
        edits.push(this.changedDocument(page, { ...page.content, attrs }));
        continue;
      }
      if (!task || (previous && currentTask(previous, task))) continue;
      const target = isTaskNote(page) ? page : { ...page, content: {
        ...page.content, attrs: { ...page.content.attrs, taskStatus: task.status, taskOnly: true },
      } };
      const doc = pageChanges(target, {
        date: task.date, pinned: task.pinned, status: task.status,
        ...(task.text !== previous?.text && pageTask(target)?.canRename && task.text.length <= 500 && !task.text.includes("\n")
          ? { text: task.text } : {}),
      });
      if (doc) edits.push(this.changedDocument(page, logStatus(page.content.attrs?.taskStatus, doc)));
    }
    return edits;
  }

  // Validate document forms against the note itself. A series root can
  // still be opened from the library when its first slot is hidden.
  private scheduleTarget(id: string, expected?: Note) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || dailyNoteDate(note)) return;
    if (expected && (expected.id !== id || expected.title !== note.title || !equal(expected.content, note.content))) return;
    return note;
  }

  schedule(plan: MeetingDraft, id?: string, expected?: Note): string {
    if (!this.writable) return "";
    if (!id) {
      const note = newNote();
      if (!this.saveDraftNotes(this.changedDocument(note, meetingDocument(note.id, plan)))) return "";
      this.meetingListener?.({ noteId: note.id, meetingId: note.id, kind: "plan" });
      return note.id;
    }
    const note = this.scheduleTarget(id, expected);
    if (!note) return "";
    const current = eventForNote(note);
    if (current && current.rootId !== id && plan.repeat !== "none") return "";
    if (current && current.rootId === id && current.date !== plan.date &&
        agendaIndex(this.currentIndex().notes).seriesStartConflict(current, plan)) return "";
    const template = meetingDocument(id, plan);
    const first = note.content.content?.[0]?.type === "meeting" ? note.content.content[0] : undefined;
    const block = template.content![0];
    const content = first
      ? [...note.content.content!]
      : [block, ...(noteDocument(note).content || []), ...template.content!.slice(1)];
    if (first) {
      // Assigning a date to retained minutes offers a new agenda. Keep every
      // existing block (including earlier clips) and append only on assignment.
      const body = first.content ?? [];
      const blank = body.length === 1 && body[0].type === "paragraph" && !body[0].content?.length;
      const addAgenda = !current && plan.agenda?.trim();
      content[0] = {
        ...first,
        attrs: {
          ...first.attrs,
          title: block.attrs!.title,
          ...(!first.attrs?.audioId ? { startedAt: block.attrs!.startedAt } : {}),
        },
        content: addAgenda ? [...(blank ? [] : body), ...block.content!] : first.content,
      };
    }
    if (!this.saveDraftNotes(this.changedDocument(note, {
      ...note.content,
      attrs: { ...note.content.attrs, editorVersion: 2, ...planAttrs(plan) },
      content,
    }))) return "";
    const meetingId = content[0].attrs?.id;
    if (typeof meetingId === "string" && uuidPattern.test(meetingId) &&
        note.content.attrs?.importKey !== id && (!current || current.rootId === id)) {
      this.meetingListener?.({ noteId: id, meetingId, kind: current ? "edit" : "plan" });
    }
    return id;
  }

  openOccurrence(event: Event): string {
    const index = agendaIndex(this.currentIndex().notes);
    const slot = index
      .on(event.date)
      .find((item) => item.rootId === event.rootId && item.occurrence === event.occurrence);
    if (!slot) return "";
    if (!slot.virtual) return slot.note.id;
    return this.createOccurrence(index, slot, occurrenceDraft(slot));
  }

  editOccurrence(event: Event, draft: MeetingDraft, series = false): boolean {
    if (!this.writable) return false;
    const index = agendaIndex(this.currentIndex().notes);
    const slot = index.on(event.date).find(
      (item) => item.rootId === event.rootId && item.occurrence === event.occurrence,
    );
    if (!slot || slot.virtual !== event.virtual || slot.note.id !== event.note.id ||
        slot.note.title !== event.note.title || !equal(slot.note.content, event.note.content)) return false;
    // The first meeting and the schedule share a single document. Editing
    // that document requires an explicit choice of the whole series.
    if (series !== (!slot.virtual && slot.repeat !== "none")) return false;
    if (!slot.virtual) return !!this.schedule(draft, slot.note.id);
    if (draft.repeat !== "none") return false;
    if (draft.title.trim() === slot.title && equal(planAttrs(draft), planAttrs(occurrenceDraft(slot)))) return true;
    return !!this.createOccurrence(index, slot, draft);
  }

  private createOccurrence(index: ReturnType<typeof agendaIndex>, slot: Event, draft: MeetingDraft): string {
    const id = slotId(slot.rootId, slot.occurrence);
    if (this.notes.has(id)) return "";
    const previous = index.before(slot)[0];
    const agenda = previous ? meetingBrief(previous.note).next : "";
    const doc = meetingDocument(id, { ...draft, agenda }, slot.rootId);
    // A rescheduled slot still replaces the original date in its series.
    doc.attrs!.occurrence = slot.occurrence;
    return this.saveDraftNotes(this.changedDocument({ ...newNote(), id }, doc)) ? id : "";
  }

  private skippedOccurrence(note: Note, skip: boolean) {
    const event = eventForNote(note);
    if (!event || event.rootId === note.id) return;
    const root = this.notes.get(event.rootId);
    const plan = root && eventForNote(root);
    if (!root || !plan || plan.repeat === "none") return;
    const excluded = new Set(plan.except);
    if (skip === excluded.has(event.occurrence)) return;
    if (skip) excluded.add(event.occurrence);
    else excluded.delete(event.occurrence);
    if (excluded.size > 700) throw new Error("Слишком много исключений в серии.");
    return this.changedDocument(root, {
      ...root.content,
      attrs: {
        ...root.content.attrs,
        ...planAttrs({ ...plan, except: [...excluded].sort() }),
      },
    });
  }
  // Removing a date from the agenda preserves any existing minutes and audio.
  unschedule(id: string, expected?: Note) {
    const note = this.scheduleTarget(id, expected);
    if (!note || !eventForNote(note)) return false;
    const root = this.skippedOccurrence(note, true);
    const updates: Note[] = root ? [root] : [];
    updates.push(
      this.changedDocument(note, {
        ...note.content,
        attrs: {
          ...note.content.attrs,
          eventDate: null,
          eventTime: null,
          eventMinutes: null,
          repeat: null,
          repeatDays: null,
          repeatUntil: null,
          exceptDates: null,
          occurrence: null,
          seriesId: null,
        },
      }),
    );
    return this.saveDraftNotes(...updates);
  }

  importNotes(candidates: Note[], messages: { day: string; node: JSONContent }[] = []) {
    if (!this.writable) throw new Error(readError);
    const seen = new Set(
      [...this.notes.values()].map((item) => item.content.attrs?.importKey).filter(Boolean),
    );
    const unique: Note[] = [];
    const ids = new Set(this.notes.keys());
    for (const note of candidates) {
      const key = note.content.attrs?.importKey;
      if (!key || !validNote(note) || note.revision !== 0 || note.deletedAt)
        throw new Error("Проверь формат заметок.");
      if (seen.has(key) || ids.has(note.id)) continue;
      seen.add(key);
      ids.add(note.id);
      unique.push(this.changedDocument(note, note.content));
    }
    let count = unique.length;
    const groups = new Map<string, JSONContent[]>();
    // Share may redeliver after the local write but before its acknowledgement.
    // The same UUID follows a message into Trash, a filed note or a day task.
    // Treat those as receipts too, without deduplicating by text or photo.
    const captures = new Set<string>();
    const rememberTask = (node: JSONContent) => {
      if (node.type === "taskItem" && node.attrs?.taskId) captures.add(node.attrs.taskId);
      for (const child of node.content ?? [])
        if (child.type === "taskList" || child.type === "taskItem") rememberTask(child);
    };
    if (messages.length) for (const note of this.notes.values()) {
      const attrs = note.content.attrs;
      if (attrs?.inboxOriginId) captures.add(attrs.inboxOriginId);
      if (taskOriginKey(note)) captures.add(attrs!.taskSourceItem);
      const removed = removedCapture(note);
      if (removed) captures.add(removed.attrs!.captureId);
      for (const block of note.content.content ?? []) {
        if (isCaptureNode(block)) captures.add(block.attrs!.captureId);
        else if (isDailyTaskList(block)) rememberTask(block);
      }
    }
    for (const { day, node } of messages) {
      const audio = node.type === "audio" && node.attrs?.id === node.attrs?.audioId &&
        node.attrs?.id === node.attrs?.captureId && node.attrs?.startedAt === node.attrs?.capturedAt &&
        validRecordingMetadata({ id: node.attrs?.id, startedAt: node.attrs?.startedAt, durationMs: node.attrs?.durationMs });
      if (!isCaptureNode(node) || (!audio && !["paragraph", "photo"].includes(node.type ?? "")))
        throw new Error("Проверь формат сообщения.");
      if (captures.has(node.attrs!.captureId)) continue;
      captures.add(node.attrs!.captureId);
      const group = groups.get(day) ?? [];
      group.push(node);
      groups.set(day, group);
      count++;
    }
    for (const [day, nodes] of groups) {
      const note = this.recordingDaily(day);
      const blocks = note.content.content ?? [];
      const messages = [...blocks.filter(isCaptureNode), ...nodes].sort((a, b) =>
        String(a.attrs?.capturedAt ?? "").localeCompare(String(b.attrs?.capturedAt ?? "")),
      );
      const next = this.changedDocument(note, {
        ...note.content,
        content: [...blocks.filter((n) => !isCaptureNode(n)), ...messages],
      });
      if (!validNote(next) || !archiveFits(next))
        throw new Error("Слишком много сообщений в одном дне. Раздели экспорт.");
      unique.push(next);
    }
    if (unique.length) this.mutateMany(unique, true);
    return count;
  }
  appendDailyVoice(date: string, recording: RecordingMetadata): string {
    if (!validRecordingMetadata(recording)) throw new Error("Некорректная запись.");
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    // Retries and Watch delivery can replay after a restart or date change.
    if (
      [...this.notes.values()].some((note) =>
        (note.content.content ?? []).some((node) => node.attrs?.captureId === recording.id),
      )
    )
      return recording.id;
    const note = this.recordingDaily(date);
    const content = {
      ...note.content,
      content: [...(note.content.content ?? []), voiceCaptureNode(recording)],
    };
    this.saveRecording(this.changedDocument(note, content));
    return recording.id;
  }
  /** The recorder's ID is durable across interruptions. Open a writable
   * meeting only on request, without scheduling a made-up calendar slot. */
  openLiveMeeting(id: string, startedAt: string) {
    if (!uuidPattern.test(id) || !Number.isFinite(Date.parse(startedAt))) return "";
    const existing = this.notes.get(id);
    if (existing)
      return !existing.deletedAt && !inTrash(existing) && existing.content.attrs?.inboxOriginId === id ? id : "";
    const block = meetingRecordingNode({ id, startedAt, durationMs: 0 });
    block.attrs!.audioId = null;
    const note = this.changedDocument({ ...newNote(), id, createdAt: startedAt }, {
      type: "doc", attrs: { editorVersion: 2, inboxOriginId: id }, content: [block, paragraph()],
    });
    return this.saveDraftNotes(note) ? id : "";
  }

  createDailyMeeting(date: string, recording: RecordingMetadata): string {
    if (!validRecordingMetadata(recording)) throw new Error("Некорректная запись.");
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    const existing = this.notes.get(recording.id);
    // A finished meeting is a receipt, even if its blocks were edited or
    // removed. Only a draft owned by this exact recorder may be completed.
    if (existing && (existing.deletedAt || existing.content.attrs?.inboxOriginId !== recording.id))
      return existing.id;
    const note = existing ?? { ...newNote(), id: recording.id, createdAt: recording.startedAt };
    const attrs = { ...note.content.attrs, editorVersion: 2, inboxOriginId: null };
    const block = meetingRecordingNode(recording);
    let matched = false;
    const attach = (node: JSONContent): JSONContent => {
      if (!matched && node.type === "meeting" && node.attrs?.id === recording.id && !node.attrs?.audioId) {
        matched = true;
        return { ...node, attrs: { ...node.attrs, ...block.attrs, title: node.attrs.title } };
      }
      return node.content ? { ...node, content: node.content.map(attach) } : node;
    };
    const body = existing?.content.content?.map(attach) ?? [paragraph()];
    if (!matched) body.unshift(block);
    const meeting = this.changedDocument(note, { type: "doc", attrs, content: body });
    if (inTrash(meeting)) {
      this.saveRecording(meeting);
      return meeting.id;
    }
    const daily = this.recordingDaily(date);
    const dailyContent = {
      ...daily.content,
      content: [...(daily.content.content ?? []), meetingCaptureNode(meeting.id, { ...recording, title: meeting.title })],
    };
    this.saveRecording(meeting, this.changedDocument(daily, dailyContent));
    this.meetingListener?.({ noteId: meeting.id, meetingId: recording.id, kind: "recording" });
    return meeting.id;
  }
  attachMeetingRecording(noteId: string, meetingId: string, recording: RecordingMetadata): boolean {
    if (!validRecordingMetadata(recording)) throw new Error("Некорректная запись.");
    if (!this.writable) {
      this.emit("error", readError);
      return false;
    }
    const note = this.notes.get(noteId);
    if (!note || note.deletedAt || inTrash(note)) return false;
    let matched = false,
      changed = false;
    const attach = (node: JSONContent): JSONContent => {
      if (node.type === "meeting" && node.attrs?.id === meetingId) {
        matched = true;
        if (
          (node.content ?? []).some(
            (child) => child.type === "audio" && child.attrs?.audioId === recording.id,
          )
        )
          return node;
        const attrs = {
          ...node.attrs,
          audioId: recording.id,
          startedAt: recording.startedAt,
          durationMs: recording.durationMs,
          status: recording.status ?? "ready",
        };
        if (
          ["audioId", "startedAt", "durationMs", "status"].every(
            (key) => attrs[key as keyof typeof attrs] === node.attrs?.[key],
          )
        )
          return node;
        changed = true;
        const previousAudio = node.attrs?.audioId;
        const content = [...(node.content ?? [{ type: "paragraph" }])];
        if (
          typeof previousAudio === "string" &&
          previousAudio !== recording.id &&
          !content.some((child) => child.type === "audio" && child.attrs?.audioId === previousAudio)
        ) {
          content.push({
            type: "audio",
            attrs: {
              id: uuid(),
              audioId: previousAudio,
              startedAt: node.attrs?.startedAt,
              durationMs: node.attrs?.durationMs,
            },
          });
        }
        return { ...node, attrs, content };
      }
      return node.content ? { ...node, content: node.content.map(attach) } : node;
    };
    const content = attach(note.content);
    if (changed) {
      this.saveRecording(this.changedDocument(note, content));
      // Recording an existing appointment is not a second appointment.
      const first = note.content.content?.[0];
      if (!(first?.type === "meeting" && first.attrs?.id === meetingId &&
          (eventForNote(note) || note.content.attrs?.importKey === noteId)))
        this.meetingListener?.({ noteId, meetingId, kind: "recording" });
    }
    return matched;
  }
  /** Wait only for local durability; network availability cannot block Watch ACK. */
  async flush(): Promise<void> {
    if (!this.writable) throw new Error(readError);
    await this.settledDisk();
  }
  /** A failed write leaves the pending mutation in memory. Persist that exact
   * state on a new tap, without duplicating the message or waiting for the API. */
  async retryLocalWrite(): Promise<void> {
    if (!this.writable) throw new Error(readError);
    try {
      await this.settledDisk();
    } catch {
      await this.persist();
      await this.settledDisk();
      this.emit(this.remote && this.pending.size ? "offline" : "saved", null);
      if (this.remote) void this.sync();
    }
  }
  private recordingDaily(date: string): Note {
    const id = dailyNoteId(date);
    const existing = this.activeDay(date);
    if (existing) return existing;
    const deleted = this.notes.get(id);
    return deleted
      ? { ...deleted, title: "", preview: "", content: emptyDailyDocument(date), deletedAt: null }
      : { ...newNote(), id, content: emptyDailyDocument(date) };
  }
  private changedDocument(note: Note, content: JSONContent): Note {
    return {
      ...note,
      content,
      title: isBlockDocument(content) ? documentTitle(content) : note.title,
      preview: isBlockDocument(content) ? documentPreview(content) : documentText(content).slice(0, 280),
      updatedAt: new Date().toISOString(),
    };
  }
  updateDailyBody(date: string, body: JSONContent) {
    const id = this.ensureDaily(date);
    const note = this.notes.get(id);
    if (!note || body.type !== "doc") return;
    const tasks = (note.content.content ?? []).filter(isDailyTaskList);
    const captures = (note.content.content ?? []).filter(isCaptureNode);
    this.update(id, {
      content: {
        ...note.content,
        content: [
          ...tasks,
          ...(body.content ?? []).filter((node) => !isCaptureNode(node) && !isDailyTaskList(node)),
          ...captures,
        ],
      },
    });
  }
  private withTask(
    note: Note,
    blocks: JSONContent[],
    body: JSONContent,
    options?: { undated?: boolean; pinned?: boolean; taskId?: string },
  ) {
    const content = [...blocks];
    const task: JSONContent = {
      type: "taskItem",
      attrs: {
        checked: false,
        taskId: options?.taskId ?? uuid(),
        ...(options?.undated ? { dueDate: "" } : {}),
        ...(options?.pinned ? { priority: true } : {}),
      },
      content: [body],
    };
    const index = content.findIndex(isDailyTaskList);
    if (index < 0) content.unshift({ type: "taskList", attrs: { dailyTasks: true }, content: [task] });
    else content[index] = { ...content[index], content: [...(content[index].content ?? []), task] };
    return this.changedDocument(note, { ...note.content, content });
  }
  addDailyTask(date: string, text: string, options?: { undated?: boolean; pinned?: boolean }) {
    if (!text.trim() || !this.writable) return "";
    const note = this.recordingDaily(date);
    const taskId = uuid();
    return this.saveDraftNotes(
      this.withTask(note, note.content.content ?? [], paragraph(text.trim()), { ...options, taskId }),
    ) ? taskId : "";
  }
  toggleDailyTask(date: string, taskId: string | number) {
    const id = this.ensureDaily(date);
    const note = this.notes.get(id);
    if (!note) return;
    const tasks = dailyTasks(note);
    const task = typeof taskId === "number" ? tasks[taskId] : tasks.find((task) => task.id === taskId);
    if (!task) return;
    const path = task.id.split(".").map(Number);
    const change = (node: JSONContent, depth: number): JSONContent =>
      depth === path.length
        ? { ...node, attrs: { ...node.attrs, checked: !task.checked } }
        : {
            ...node,
            content: node.content?.map((child, index) =>
              index === path[depth] ? change(child, depth + 1) : child,
            ),
          };
    this.update(id, { content: change(note.content, 0) });
  }
  private personChanges(target: PersonTarget) {
    const existing = this.notes.get(target.id);
    const draft = personDraft(target, existing);
    if (!draft) return null;
    return draft === existing ? [] : [this.changedDocument(draft, draft.content)];
  }
  savePerson(target: PersonTarget) {
    const changes = this.personChanges(target);
    return !!changes && (!changes.length || this.saveDraftNotes(...changes));
  }
  /** One local transaction, with the same bounded uploads as file imports.
   * Never recreate a trashed, retired or explicitly unmarked card. */
  syncContactNames(names: ReadonlyMap<string, string>) {
    if (!this.writable) throw new Error(readError);
    const changes: Note[] = [];
    for (const [id, name] of names) {
      // Don't fold a background rename into an unsent manual edit. It can
      // follow on the next refresh after the edit has reached the server.
      const pending = this.pending.get(id);
      if (this.remote && pending && !pending.bulk) continue;
      const draft = contactDraft(id, name, this.notes.get(id));
      if (draft) changes.push(this.changedDocument(draft, draft.content));
    }
    if (!changes.every(note => validNote(note) && archiveFits(note))) throw new Error(writeError);
    if (changes.length) this.mutateMany(changes, true);
    return changes.length;
  }
  resolvePersonId(id: string) {
    let note = this.notes.get(id);
    if (!note?.deletedAt) return id;
    const seen = new Set<string>();
    while (note?.deletedAt) {
      const to = personRedirect(note);
      if (!to || seen.has(to)) return id;
      seen.add(to);
      note = this.notes.get(to);
    }
    return note?.id ?? id;
  }
  mergePeople(primary: Note, duplicate: Note, origin?: string) {
    const current = this.notes.get(primary.id), other = this.notes.get(duplicate.id);
    if (!isPerson(current) || !isPerson(other) || current.title !== primary.title || other.title !== duplicate.title ||
        !equal(current.content, primary.content) || !equal(other.content, duplicate.content)) return false;
    const plan = personMergePlan(this.notes, current, other, origin);
    if (!plan) return false;
    const changes = [...plan].map(([note, content]) => this.changedDocument(note, content));
    return this.saveDraftNotes(...changes, retiredPerson(other, current.id));
  }
  unmarkPerson(id: string) {
    const note = this.notes.get(id);
    if (!isPerson(note)) return false;
    const attrs: Record<string, unknown> = { ...note.content.attrs };
    delete attrs.person;
    delete attrs.contactTitle;
    return this.saveDraftNotes(this.changedDocument(note, { ...note.content, attrs }));
  }
  /** Compare only the edited field so a remote title change or another field
   * never invalidates the form. A new reference and its target save together. */
  changeProperty(id: string, before: NoteProperty | null, after: NoteProperty | null, createTitle?: string | PersonTarget) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note) || (!before && !after)) return false;
    const fields = [...noteProperties(note)];
    const index = fields.findIndex((field) => field.id === (before ?? after)!.id);
    if (before ? index < 0 || !sameProperty(fields[index], before) : index >= 0) return false;
    if (after && before && (before.id !== after.id || before.kind !== after.kind)) return false;
    const nameKey = after && propertyNameKey(after.name);
    if (nameKey && fields.some((field, i) => i !== index && propertyNameKey(field.name) === nameKey)) return false;
    let target: Note | undefined;
    if (typeof createTitle === "object") {
      if (after?.kind !== "note" || createTitle.id !== after.value || createTitle.id === id) return false;
      const person = this.personChanges(createTitle);
      if (!person) return false;
      target = person[0];
    } else if (createTitle !== undefined) {
      const title = createTitle.trim();
      if (!title || title.length > 500 || /[\r\n]/.test(title) || after?.kind !== "note") return false;
      const draft = newNote();
      target = this.changedDocument(draft, { ...noteDocument(draft), content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] }, paragraph(),
      ] });
      after = { ...after, value: target.id };
    } else if (after?.kind === "note" && after.value && after.value !== before?.value) {
      const link = this.notes.get(after.value);
      if (!link || link.deletedAt || inTrash(link) || dailyNoteDate(link)) return false;
    }
    if (after) fields[index < 0 ? fields.length : index] = after;
    else fields.splice(index, 1);
    const attrs = { ...note.content.attrs };
    if (fields.length) attrs.properties = fields;
    else delete attrs.properties;
    const next = this.changedDocument(note, { ...note.content, attrs });
    return this.saveDraftNotes(next, ...(target ? [target] : []));
  }
  moveNote(id: string, drop: NoteDrop) {
    const rows = this.currentIndex().notes.filter(note => !dailyNoteDate(note)).map(note => ({
      id: note.id, parentId: noteParentId(note), createdAt: note.createdAt,
      treeOrder: note.content.attrs?.treeOrder,
    }));
    const plan = planMove(rows, id, drop);
    if (!plan) return false;
    if (!plan.length) return true;
    const edits = plan.map(move => {
      const current = this.notes.get(move.id)!;
      const attrs = { ...current.content.attrs, parentId: move.parentId, treeOrder: move.treeOrder };
      // A deliberately placed task must stay visible after being moved to the root.
      if (move.id === id && current.content.attrs?.taskOnly) Object.assign(attrs, { taskOnly: false });
      return this.changedDocument(current, { ...current.content, attrs });
    });
    return this.saveDraftNotes(...edits);
  }
  updateNoteMetadata(id: string, metadata: NoteMetadata) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note)) return;
    const attrs = { ...note.content.attrs };
    if (metadata.parentId !== undefined) {
      const parentId = metadata.parentId;
      if (parentId) {
        const parent = this.notes.get(parentId);
        if (!parent || parent.deletedAt || inTrash(parent) || parentId === id || dailyNoteDate(parent)) return;
        const visited = new Set([id]);
        let ancestor: Note | undefined = parent;
        while (ancestor) {
          if (visited.has(ancestor.id)) return;
          visited.add(ancestor.id);
          const nextId = noteParentId(ancestor);
          ancestor = nextId ? this.notes.get(nextId) : undefined;
        }
      }
      if (parentId !== noteParentId(note)) {
        attrs.treeOrder = null;
        if (attrs.taskOnly) attrs.taskOnly = false;
      }
      attrs.parentId = parentId;
    }
    if (metadata.favorite !== undefined) attrs.favorite = metadata.favorite;
    this.update(id, { content: { ...note.content, attrs } });
  }
  update(id: string, change: Partial<Pick<Note, "title" | "content">>) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt || inTrash(note)) return;
    const attrs = { ...note.content.attrs, ...change.content?.attrs };
    const content = change.content
      ? {
          ...change.content,
          ...(Object.keys(attrs).length ? { attrs } : {}),
        }
      : note.content;
    const next = {
      ...note,
      ...change,
      content,
      ...(change.content && isBlockDocument(content) ? { title: documentTitle(content) } : {}),
      preview: change.content
        ? isBlockDocument(content)
          ? documentPreview(content)
          : documentText(content).slice(0, 280)
        : note.preview,
      updatedAt: new Date().toISOString(),
    };
    this.mutateMany(this.taskEdits(note, next));
  }
  remove(id: string) {
    const note = this.notes.get(id);
    if (note && !note.deletedAt) {
      this.versions = mergeHistory(this.versions, [checkpoint(note)]);
      this.undoOriginal = { id, note };
      const root = this.skippedOccurrence(note, true);
      this.mutateMany([
        ...(root ? [root] : []),
        {
          ...note,
          deletedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);
    }
  }
  restore(id: string) {
    const note = this.notes.get(id);
    const original = this.undoOriginal?.id === id ? this.undoOriginal.note : null;
    // A stale undo action must never replace newer live content for this ID.
    if (note?.deletedAt && !personRedirect(note)) {
      const root = original && this.skippedOccurrence(original, false);
      this.mutateMany([
        ...(root ? [root] : []),
        {
          ...note,
          ...(original
            ? {
                title: original.title,
                content: original.content,
                preview: original.preview,
              }
            : {}),
          deletedAt: null,
          updatedAt: new Date().toISOString(),
        },
      ]);
      if (original) this.undoOriginal = null;
    }
  }
  localHistory(id: string): NoteVersion[] {
    return this.versions.filter((version) => version.note.id === id);
  }
  async history(id: string, before?: number): Promise<VersionPage> {
    const current = this.notes.get(id);
    const local = this.localHistory(id).map((version) => ({
      ...summarize(version),
      current: Boolean(current && versionKey(version.note) === versionKey(current)),
    }));
    if (this.remote?.history) {
      const page = await this.remote.history(id, before);
      if (!Array.isArray(page.versions) || (page.before !== null && !Number.isSafeInteger(page.before)))
        throw new Error("invalid history");
      const unpublished = new Set(
        this.versions
          .filter((version) => version.note.id === id && !version.published)
          .map((version) => version.id),
      );
      return {
        ...page,
        versions: [
          ...new Map(
            [
              ...(!before ? local.filter((version) => unpublished.has(version.id)) : []),
              ...page.versions,
            ].map((version) => [version.id, version]),
          ).values(),
        ],
      };
    }
    return { versions: local, before: null };
  }
  async version(id: string, versionID: string): Promise<NoteVersion> {
    const cached = this.versions.find(
      (version) => (version.id === versionID || version.serverId === versionID) && version.note.id === id,
    );
    if (cached) return { ...cached, id: versionID };
    if (!this.remote?.version) throw new Error("version unavailable");
    const version = await this.remote.version(id, versionID);
    if (!validVersion(version) || version.note.id !== id || version.id !== versionID)
      throw new Error("invalid version");
    this.versions = mergeHistory(this.versions, [{ ...version, published: true, serverId: version.id }]);
    ++this.generation;
    await this.persist();
    this.emit();
    return version;
  }
  restoreVersion(id: string, version: NoteVersion) {
    const current = this.notes.get(id);
    if (!current || current.deletedAt || inTrash(current) || version.note.id !== id || !validVersion(version) || inTrash(version.note)) return;
    this.versions = mergeHistory(this.versions, [checkpoint(current)]);
    // A version restores the note body and its fields. It must not roll
    // back comments or attachments posted since that version was written.
    const restored = version.note.content;
    const entries = activity(current.content);
    const content = entries.length
      ? { ...restored, attrs: { ...restored.attrs, activity: entries } }
      : restored;
    this.mutateMany(this.taskEdits(current, {
      ...current,
      title: version.note.title,
      content: logStatus(current.content.attrs?.taskStatus, content),
      preview: documentText(version.note.content).slice(0, 280),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    }));
  }
  async retry() {
    if (!this.writable) {
      await this.load();
      return;
    }
    this.blocked.clear();
    try {
      await this.persist();
      await this.settledDisk();
    } catch (error) {
      this.emit("error", error instanceof MergeLimitError ? error.message : writeError);
      return;
    }
    if (this.remote) await this.sync();
    else this.emit("saved", null);
  }
  async sync(): Promise<void> {
    if (!this.remote || !this.writable) return;
    if (this.syncing) return this.syncing;
    let completed = false;
    const work = async () => { completed = await this.performSync(); };
    this.syncing = (this.storage.runExclusive ? this.storage.runExclusive(this.key, work) : work()).finally(
      () => {
        this.syncing = null;
        // A durable edit can join this promise while history is uploading or
        // the browser is releasing the lock, after the last batch was read.
        // Reacquire only after success, skipping unchanged rejected drafts.
        if (completed && this.nextBatch(new Set()).length) return this.sync();
      },
    );
    return this.syncing;
  }
  /** A batch contains separate notes, each durable before transmission.
   * Group imports so a large archive never requires a full disk write per page.
   * Interactive edits take priority and retain their normal serial ordering. */
  private nextBatch(rejected: Set<string>) {
    const batch: Pending[] = [];
    for (const p of this.pending.values()) {
      if (rejected.has(p.note.id) || sameMutation(this.blocked.get(p.note.id)?.operation, p)) continue;
      // Offline edits may have queued the duplicate before the primary.
      // Never retire its server copy while the combined note is unsaved,
      // including when the server rejected the combined document.
      const target = personRedirect(p.note);
      if (target && this.pending.has(target)) continue;
      if (!p.bulk) return [p];
      if (batch.length < 48) batch.push(p);
    }
    return batch;
  }
  private acknowledge(
    operation: Pending,
    result: Awaited<ReturnType<Remote["put"]>>,
    history: CachedVersion[],
  ) {
    const latest = this.pending.get(operation.note.id);
    if ("current" in result) {
      // Compatibility with a server still using CAS during rolling updates.
      if (latest) {
        history.push(checkpoint(latest.note));
        if (result.current) history.push(checkpoint(result.current, true));
        const note = result.current
          ? mergeForStorage(operation.baseNote ?? null, latest.note, result.current)
          : { ...latest.note, revision: 0 };
        this.notes.set(note.id, note);
        this.pending.set(note.id, {
          ...latest,
          note,
          baseRevision: result.current?.revision ?? 0,
          baseNote: result.current ?? undefined,
          mutationId: uuid(),
        });
      }
      return;
    }
    if (!operation.note.deletedAt) history.push(checkpoint(operation.note, true));
    history.push(checkpoint(result.note, true));
    if (sameMutation(latest, operation)) {
      this.notes.set(result.note.id, result.note);
      this.pending.delete(result.note.id);
    } else if (latest) {
      history.push(checkpoint(latest.note));
      const note = {
        ...mergeForStorage(operation.note, latest.note, result.note),
        revision: result.note.revision,
      };
      this.notes.set(note.id, note);
      this.pending.set(note.id, {
        ...latest,
        note,
        baseRevision: result.note.revision,
        baseNote: result.note,
      });
    }
  }
  private async performSync(): Promise<boolean> {
    const rejected = new Set<string>();
    const rejections: RemoteError[] = [];
    try {
      await this.pullStorage();
      await this.settledDisk();
      const remote = this.remote!;
      const page = remote.changes ? await remote.changes(this.cursor) : { notes: await remote.list() };
      const incoming = page.notes;
      if (!Array.isArray(incoming) || !incoming.every(validNote))
        throw new Error("invalid remote collection");
      const recovering = this.responseStatus !== undefined;
      this.responseStatus = undefined;
      let changed = false;
      for (const server of incoming) {
        if (this.pending.has(server.id) || equal(this.notes.get(server.id), server)) continue;
        this.notes.set(server.id, server);
        changed = true;
      }
      if (changed) {
        ++this.generation;
        await this.persist();
      }
      this.cursor =
        typeof page.cursor === "string" && /^[a-f0-9]{32}$/.test(page.cursor) ? page.cursor : undefined;
      // Downloaded notes become visible as soon as their local save completes.
      if (this.durableGeneration === this.generation)
        this.emit(this.pending.size ? "offline" : "saved", null, recovering);
      for (;;) {
        await this.settledDisk();
        const batch = this.nextBatch(rejected);
        if (!batch.length) break;
        const accepted: { operation: Pending; result: Awaited<ReturnType<Remote["put"]>> }[] = [];
        let failed: { error: unknown } | undefined;
        // Limit concurrency, and stop sending new groups after a network failure.
        for (let i = 0; i < batch.length && !failed; i += 4) {
          const group = batch.slice(i, i + 4);
          for (const operation of group)
            if (sameMutation(this.pending.get(operation.note.id), operation))
              this.sending.set(operation.note.id, operation);
          this.emit(undefined, undefined, true);
          await Promise.all(
            group.map(async (operation) => {
              if (!sameMutation(this.pending.get(operation.note.id), operation)) return;
              try {
                const result = await remote.put(operation.note, operation.baseRevision, operation.baseNote);
                const ack = "current" in result ? result.current : result.note;
                if (ack !== null ? !validNote(ack) || ack.id !== operation.note.id : !("current" in result))
                  throw new Error("invalid acknowledgement");
                accepted.push({ operation, result });
              } catch (error) {
                if (!(error instanceof RemoteError) || ![400, 413].includes(error.status)) {
                  failed = { error };
                } else if (sameMutation(this.pending.get(operation.note.id), operation)) {
                  rejected.add(operation.note.id);
                  this.blocked.set(operation.note.id, { operation, error });
                  rejections.push(error);
                }
              }
            }),
          );
        }
        if (accepted.length) {
          const history: CachedVersion[] = [];
          for (const { operation, result } of accepted) this.acknowledge(operation, result, history);
          this.versions = mergeHistory(this.versions, history);
          ++this.generation;
          await this.persist();
          if (accepted.some(({ result }) => "note" in result && result.note.revision > 0))
            this.lastConfirmed = Date.now();
        }
        this.sending.clear();
        if (failed) throw failed.error;
        if (this.durableGeneration === this.generation)
          this.emit(this.pending.size ? "offline" : "saved", null, true);
      }
      if (remote.archive)
        for (const version of this.versions.filter(
          (version) => !version.published && archiveFits(version.note),
        )) {
          await this.settledDisk();
          if (this.pending.has(version.note.id)) continue;
          await remote.archive(version);
          const key = versionKey(version.note);
          this.versions = mergeHistory(
            this.versions.map((item) =>
              versionKey(item.note) === key ? { ...item, published: true } : item,
            ),
          );
          ++this.generation;
          await this.persist();
        }
      this.emit(
        rejections.length ? "error" : this.pending.size ? "offline" : "saved",
        rejections[0]?.message ?? null,
      );
      return true;
    } catch (error) {
      this.sending.clear();
      this.responseStatus = error instanceof RemoteError || error instanceof SyncUnavailable ? error.status : undefined;
      if (error instanceof MergeLimitError) this.emit("error", error.message);
      else if (this.durableGeneration !== this.generation) this.emit("error", writeError);
      else if (error instanceof RemoteError) this.emit("error", error.message);
      else this.emit("offline", null, true);
      return false;
    }
  }
}

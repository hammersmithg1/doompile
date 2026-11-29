import {
  documentText,
  newNote,
  uuid,
  type Note,
  type Storage,
  type SaveStatus,
  type RecordingMetadata,
} from "./model";
import { RemoteError } from "./network";
import {
  dailyNoteDate, dailyNoteId, dailyTasks, emptyDailyDocument, isCaptureNode, isDailyTaskList,
  noteParentId, quickCaptureNode, meetingCaptureNode, meetingRecordingNode,
  validRecordingMetadata, voiceCaptureNode, type NoteMetadata,
} from "./daily";
import type { JSONContent } from "@tiptap/core";
import { documentTitle, documentPreview, isBlockDocument } from "../../editor/src/content";
import {
  emptyCache,
  readCache,
  mergeCache,
  sameMutation,
  validNote,
  validVersion,
  type Cache,
  type Pending,
} from "./cache";
import { mergeNotes, versionKey } from "./merge";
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
  status: SaveStatus;
  error: string | null;
};
export interface Remote {
  list(): Promise<Note[]>;
  put(
    note: Note,
    baseRevision: number,
    baseNote?: Note,
  ): Promise<{ note: Note } | { current: Note | null }>;
  history?(id: string, before?: number): Promise<VersionPage>;
  version?(id: string, version: string): Promise<NoteVersion>;
  archive?(version: NoteVersion): Promise<void>;
}
const readError =
  "Не удалось прочитать заметки на устройстве. Попробуй открыть приложение ещё раз.";
const writeError =
  "Не удалось сохранить на устройстве. Освободи место и повтори сохранение.";
// Disk writes and network writes each have one worker. A network operation may
// only use a snapshot whose exact generation has already reached local storage.
export class NotesRepository {
  private notes = new Map<string, Note>();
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
  private submitted = emptyCache();
  private blocked = new Map<
    string,
    { operation: Pending; error: RemoteError }
  >();
  private draftIds = new Map<string, string>();
  private undoOriginal: { id: string; note: Note } | null = null;
  private stopStorage?: () => void;
  private refreshing: Promise<void> | null = null;
  private storageRead: Promise<void> = Promise.resolve();
  private refreshRequested = false;
  private snapshot: Snapshot = {
    ready: false,
    notes: [],
    status: "saving",
    error: null,
  };
  constructor(
    private storage: Storage,
    private key: string,
    private remote?: Remote,
  ) {}
  getSnapshot = () => this.snapshot;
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
          const incoming = readCache(await this.storage.getItem(this.key));
          // A completed local transaction supersedes an older in-flight read.
          if (base !== this.committed) continue;
          const merged = mergeCache(base, this.cache(), incoming);
          this.submitted = mergeCache(base, this.submitted, incoming).cache;
          this.committed = incoming;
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
      .catch(() => {
        this.emit("error", readError);
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }
  private emit(status = this.snapshot.status, error = this.snapshot.error) {
    for (const [id, failure] of this.blocked)
      if (!sameMutation(this.pending.get(id), failure.operation))
        this.blocked.delete(id);
    const blocked = this.blocked.values().next().value;
    if (error === null && blocked) {
      error = blocked.error.message;
      if (status === "saved" || status === "offline") status = "error";
    }
    this.snapshot = {
      ready: this.writable,
      notes: [...this.notes.values()]
        .filter((n) => !n.deletedAt)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
      status,
      error,
    };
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
      const cache = readCache(await this.storage.getItem(this.key));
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
          const raw = await this.storage.updateItem(this.key, (current) => {
            const merged = mergeCache(effectiveBase, local, readCache(current));
            return JSON.stringify(merged.cache);
          });
          const stored = readCache(raw);
          const merged = mergeCache(local, this.cache(), stored);
          this.submitted = mergeCache(local, this.submitted, stored).cache;
          this.committed = stored;
          this.install(merged.cache);
        } else await this.storage.setItem(this.key, JSON.stringify(local));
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
  private mutate(note: Note) { this.mutateMany([note]); }
  /** A recording note and its inbox reference must reach disk together. */
  private mutateMany(notes: Note[]) {
    if (!this.writable) {
      this.emit("error", readError);
      return;
    }
    for (const note of notes) {
      this.blocked.delete(note.id);
      const previous = this.notes.get(note.id);
      if (
        previous &&
        Date.now() - (this.checkpointAt.get(note.id) ?? 0) >= 60_000
      ) {
        this.versions = mergeHistory(this.versions, [checkpoint(previous)]);
        this.checkpointAt.set(note.id, Date.now());
      } else if (!previous) this.checkpointAt.set(note.id, Date.now());
      this.notes.set(note.id, note);
      const previousDraft = this.draftIds.get(note.id);
      const draftId =
        previousDraft &&
        [...this.pending.values()].some((p) => p.draftId === previousDraft)
          ? previousDraft
          : uuid();
      this.draftIds.set(note.id, draftId);
      this.pending.set(note.id, {
        note,
        baseRevision: this.pending.get(note.id)?.baseRevision ?? note.revision,
        mutationId: uuid(),
        draftId,
        baseNote: this.pending.get(note.id)?.baseNote ?? previous,
      });
    }
    const generation = ++this.generation;
    this.emit("saving", null);
    void this.persist()
      .then(() => {
        if (generation === this.generation)
          this.emit(
            this.remote && this.pending.size ? "offline" : "saved",
            null,
          );
        if (this.remote) void this.sync();
      })
      .catch(() => {
        if (generation === this.generation) this.emit("error", writeError);
      });
  }
  create(parentId?: string | null) {
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    const note = newNote();
    const parent = parentId ? this.notes.get(parentId) : null;
    if (parent && !parent.deletedAt && !dailyNoteDate(parent))
      note.content.attrs = { ...note.content.attrs, parentId: parent.id };
    this.mutate(note);
    return note.id;
  }
  ensureDaily(date: string): string {
    if (!this.writable) { this.emit("error", readError); return ""; }
    const existing = [...this.notes.values()].find(note => !note.deletedAt && dailyNoteDate(note) === date);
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
  appendDailyCapture(date: string, text: string): string {
    const value = text.trim();
    if (!value) return "";
    const id = this.ensureDaily(date);
    const note = this.notes.get(id);
    if (!note) return "";
    const captureId = uuid();
    this.update(id, { content: { ...note.content, content: [
      ...(note.content.content ?? []), quickCaptureNode(captureId, value, new Date().toISOString()),
    ] } });
    return captureId;
  }
  appendDailyVoice(date: string, recording: RecordingMetadata): string {
    if (!validRecordingMetadata(recording)) throw new Error("Некорректная запись.");
    if (!this.writable) { this.emit("error", readError); return ""; }
    // Retries and Watch delivery can replay after a restart or date change.
    if ([...this.notes.values()].some(note => (note.content.content ?? []).some(node => node.attrs?.captureId === recording.id))) return recording.id;
    const note = this.recordingDaily(date);
    const content = { ...note.content, content: [...(note.content.content ?? []), voiceCaptureNode(recording)] };
    this.mutate(this.changedDocument(note, content));
    return recording.id;
  }
  createDailyMeeting(date: string, recording: RecordingMetadata): string {
    if (!validRecordingMetadata(recording)) throw new Error("Некорректная запись.");
    if (!this.writable) { this.emit("error", readError); return ""; }
    const existing = this.notes.get(recording.id);
    if (existing) {
      // The stable imported note ID remains a receipt after its blocks are
      // edited or removed. A replay cannot replace or resurrect that document.
      return existing.id;
    }
    const note = { ...newNote(), id: recording.id, createdAt: recording.startedAt };
    const content: JSONContent = { type: "doc", attrs: { editorVersion: 2 }, content: [meetingRecordingNode(recording), { type: "paragraph" }] };
    const meeting = this.changedDocument(note, content);
    const daily = this.recordingDaily(date);
    const dailyContent = { ...daily.content, content: [...(daily.content.content ?? []), meetingCaptureNode(meeting.id, recording)] };
    this.mutateMany([meeting, this.changedDocument(daily, dailyContent)]);
    return meeting.id;
  }
  attachMeetingRecording(noteId: string, meetingId: string, recording: RecordingMetadata): boolean {
    if (!validRecordingMetadata(recording)) throw new Error("Некорректная запись.");
    if (!this.writable) { this.emit("error", readError); return false; }
    const note = this.notes.get(noteId);
    if (!note || note.deletedAt) return false;
    let matched = false, changed = false;
    const attach = (node: JSONContent): JSONContent => {
      if (node.type === "meeting" && node.attrs?.id === meetingId) {
        matched = true;
        if ((node.content ?? []).some(child => child.type === "audio" && child.attrs?.audioId === recording.id)) return node;
        const attrs = { ...node.attrs, audioId: recording.id, startedAt: recording.startedAt, durationMs: recording.durationMs, status: recording.status ?? "ready" };
        if (["audioId", "startedAt", "durationMs", "status"].every(key => attrs[key as keyof typeof attrs] === node.attrs?.[key])) return node;
        changed = true;
        const previousAudio = node.attrs?.audioId;
        const content = [...(node.content ?? [{ type: "paragraph" }])];
        if (typeof previousAudio === "string" && previousAudio !== recording.id &&
            !content.some(child => child.type === "audio" && child.attrs?.audioId === previousAudio)) {
          content.push({ type: "audio", attrs: { id: uuid(), audioId: previousAudio, startedAt: node.attrs?.startedAt, durationMs: node.attrs?.durationMs } });
        }
        return { ...node, attrs, content };
      }
      return node.content ? { ...node, content: node.content.map(attach) } : node;
    };
    const content = attach(note.content);
    if (changed) this.mutate(this.changedDocument(note, content));
    return matched;
  }
  /** Wait only for local durability; network availability cannot block Watch ACK. */
  async flush(): Promise<void> {
    if (!this.writable) throw new Error(readError);
    await this.settledDisk();
  }
  private recordingDaily(date: string): Note {
    const id = dailyNoteId(date);
    const existing = [...this.notes.values()].find(note => !note.deletedAt && dailyNoteDate(note) === date);
    if (existing) return existing;
    const deleted = this.notes.get(id);
    return deleted ? { ...deleted, title: "", preview: "", content: emptyDailyDocument(date), deletedAt: null } : { ...newNote(), id, content: emptyDailyDocument(date) };
  }
  private changedDocument(note: Note, content: JSONContent): Note {
    return { ...note, content, title: documentTitle(content), preview: documentPreview(content), updatedAt: new Date().toISOString() };
  }
  updateDailyBody(date: string, body: JSONContent) {
    const id = this.ensureDaily(date);
    const note = this.notes.get(id);
    if (!note || body.type !== "doc") return;
    const tasks = (note.content.content ?? []).filter(isDailyTaskList);
    const captures = (note.content.content ?? []).filter(isCaptureNode);
    this.update(id, { content: { ...note.content, content: [
      ...tasks, ...(body.content ?? []).filter(node => !isCaptureNode(node) && !isDailyTaskList(node)), ...captures,
    ] } });
  }
  addDailyTask(date: string, text: string) {
    if (!text.trim()) return;
    const id = this.ensureDaily(date);
    const note = this.notes.get(id);
    if (!note) return;
    const content = [...(note.content.content ?? [])];
    const task: JSONContent = { type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph", content: [{ type: "text", text: text.trim() }] }] };
    const index = content.findIndex(isDailyTaskList);
    if (index < 0) content.unshift({ type: "taskList", attrs: { dailyTasks: true }, content: [task] });
    else content[index] = { ...content[index], content: [...(content[index].content ?? []), task] };
    this.update(id, { content: { ...note.content, content } });
  }
  toggleDailyTask(date: string, taskId: string | number) {
    const id = this.ensureDaily(date);
    const note = this.notes.get(id);
    if (!note) return;
    const tasks = dailyTasks(note);
    const task = typeof taskId === "number" ? tasks[taskId] : tasks.find(task => task.id === taskId);
    if (!task) return;
    const path = task.id.split(".").map(Number);
    const change = (node: JSONContent, depth: number): JSONContent => depth === path.length
      ? { ...node, attrs: { ...node.attrs, checked: !task.checked } }
      : { ...node, content: node.content?.map((child, index) => index === path[depth] ? change(child, depth + 1) : child) };
    this.update(id, { content: change(note.content, 0) });
  }
  updateNoteMetadata(id: string, metadata: NoteMetadata) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt) return;
    const attrs = { ...note.content.attrs };
    if (metadata.parentId !== undefined) {
      const parentId = metadata.parentId;
      if (parentId) {
        const parent = this.notes.get(parentId);
        if (!parent || parent.deletedAt || parentId === id || dailyNoteDate(parent)) return;
        const visited = new Set([id]);
        let ancestor: Note | undefined = parent;
        while (ancestor) {
          if (visited.has(ancestor.id)) return;
          visited.add(ancestor.id);
          const nextId = noteParentId(ancestor);
          ancestor = nextId ? this.notes.get(nextId) : undefined;
        }
      }
      attrs.parentId = parentId;
    }
    if (metadata.favorite !== undefined) attrs.favorite = metadata.favorite;
    this.update(id, { content: { ...note.content, attrs } });
  }
  update(id: string, change: Partial<Pick<Note, "title" | "content">>) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt) return;
    const attrs = { ...note.content.attrs, ...change.content?.attrs };
    const content = change.content ? {
      ...change.content, ...(Object.keys(attrs).length ? { attrs } : {}),
    } : note.content;
    this.mutate({
      ...note,
      ...change,
      content,
      ...(change.content && isBlockDocument(content) ? { title: documentTitle(content) } : {}),
      preview: change.content
        ? isBlockDocument(content) ? documentPreview(content) : documentText(content).slice(0, 280)
        : note.preview,
      updatedAt: new Date().toISOString(),
    });
  }
  remove(id: string) {
    const note = this.notes.get(id);
    if (note && !note.deletedAt) {
      this.versions = mergeHistory(this.versions, [checkpoint(note)]);
      this.undoOriginal = { id, note };
      this.mutate({
        ...note,
        deletedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
  }
  restore(id: string) {
    const note = this.notes.get(id);
    const original =
      this.undoOriginal?.id === id ? this.undoOriginal.note : null;
    // A stale undo action must never replace newer live content for this ID.
    if (note?.deletedAt) {
      this.mutate({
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
      });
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
      current: Boolean(
        current && versionKey(version.note) === versionKey(current),
      ),
    }));
    if (this.remote?.history) {
      const page = await this.remote.history(id, before);
      if (
        !Array.isArray(page.versions) ||
        (page.before !== null && !Number.isSafeInteger(page.before))
      )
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
              ...(!before
                ? local.filter((version) => unpublished.has(version.id))
                : []),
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
      (version) =>
        (version.id === versionID || version.serverId === versionID) &&
        version.note.id === id,
    );
    if (cached) return { ...cached, id: versionID };
    if (!this.remote?.version) throw new Error("version unavailable");
    const version = await this.remote.version(id, versionID);
    if (
      !validVersion(version) ||
      version.note.id !== id ||
      version.id !== versionID
    )
      throw new Error("invalid version");
    this.versions = mergeHistory(this.versions, [
      { ...version, published: true, serverId: version.id },
    ]);
    ++this.generation;
    await this.persist();
    this.emit();
    return version;
  }
  restoreVersion(id: string, version: NoteVersion) {
    const current = this.notes.get(id);
    if (
      !current ||
      current.deletedAt ||
      version.note.id !== id ||
      !validVersion(version)
    )
      return;
    this.versions = mergeHistory(this.versions, [checkpoint(current)]);
    this.mutate({
      ...current,
      title: version.note.title,
      content: version.note.content,
      preview: documentText(version.note.content).slice(0, 280),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    });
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
    } catch {
      this.emit("error", writeError);
      return;
    }
    if (this.remote) await this.sync();
    else this.emit("saved", null);
  }
  async sync(): Promise<void> {
    if (!this.remote || !this.writable) return;
    if (this.syncing) return this.syncing;
    const work = () => this.performSync();
    this.syncing = (
      this.storage.runExclusive
        ? this.storage.runExclusive(this.key, work)
        : work()
    ).finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }
  private async performSync() {
    const rejected = new Set<string>();
    let rejection: RemoteError | null = null;
    try {
      await this.pullStorage();
      await this.settledDisk();
      const remote = this.remote!;
      const incoming = await remote.list();
      if (!Array.isArray(incoming) || !incoming.every(validNote))
        throw new Error("invalid remote collection");
      for (const server of incoming) {
        if (!this.pending.has(server.id)) this.notes.set(server.id, server);
      }
      ++this.generation;
      await this.persist();
      // Downloaded notes become visible as soon as their local save completes.
      if (this.durableGeneration === this.generation)
        this.emit(this.pending.size ? "offline" : "saved", null);
      for (;;) {
        await this.settledDisk();
        const operation = [...this.pending.values()].find(
          (p) =>
            !rejected.has(p.note.id) &&
            !sameMutation(this.blocked.get(p.note.id)?.operation, p),
        );
        if (!operation) break;
        let result: Awaited<ReturnType<Remote["put"]>>;
        try {
          result = await remote.put(
            operation.note,
            operation.baseRevision,
            operation.baseNote,
          );
        } catch (error) {
          if (
            !(error instanceof RemoteError) ||
            ![400, 413].includes(error.status)
          )
            throw error;
          if (sameMutation(this.pending.get(operation.note.id), operation)) {
            rejected.add(operation.note.id);
            this.blocked.set(operation.note.id, { operation, error });
            rejection = error;
          }
          continue;
        }
        const latest = this.pending.get(operation.note.id);
        if ("current" in result) {
          if (result.current && !validNote(result.current))
            throw new Error("invalid conflict");
          // Compatibility with a server still using CAS during rolling updates.
          if (latest) {
            this.versions = mergeHistory(this.versions, [
              checkpoint(latest.note),
              ...(result.current ? [checkpoint(result.current, true)] : []),
            ]);
            const note = result.current
              ? mergeNotes(
                  operation.baseNote ?? null,
                  latest.note,
                  result.current,
                )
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
        } else {
          if (!validNote(result.note) || result.note.id !== operation.note.id)
            throw new Error("invalid acknowledgement");
          this.versions = mergeHistory(this.versions, [
            ...(!operation.note.deletedAt
              ? [checkpoint(operation.note, true)]
              : []),
            checkpoint(result.note, true),
          ]);
          if (sameMutation(latest, operation)) {
            this.notes.set(result.note.id, result.note);
            this.pending.delete(result.note.id);
          } else if (latest) {
            this.versions = mergeHistory(this.versions, [
              checkpoint(latest.note),
            ]);
            const note = {
              ...mergeNotes(operation.note, latest.note, result.note),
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
        ++this.generation;
        await this.persist();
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
              versionKey(item.note) === key
                ? { ...item, published: true }
                : item,
            ),
          );
          ++this.generation;
          await this.persist();
        }
      this.emit(
        rejection ? "error" : this.pending.size ? "offline" : "saved",
        rejection?.message ?? null,
      );
    } catch (error) {
      if (this.durableGeneration !== this.generation)
        this.emit("error", writeError);
      else if (error instanceof RemoteError) this.emit("error", error.message);
      else this.emit("offline", null);
    }
  }
}

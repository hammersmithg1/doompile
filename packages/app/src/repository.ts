import {
  documentText,
  newNote,
  uuid,
  type Note,
  type Storage,
  type SaveStatus,
} from "./model";
import { RemoteError } from "./network";
import {
  emptyCache,
  readCache,
  mergeCache,
  sameMutation,
  validNote,
  type Cache,
  type Pending,
} from "./cache";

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
  ): Promise<{ note: Note } | { current: Note | null }>;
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
  private listeners = new Set<() => void>();
  private disk: Promise<void> = Promise.resolve();
  private syncing: Promise<void> | null = null;
  private loading: Promise<void> | null = null;
  private writable = false;
  private generation = 0;
  private durableGeneration = 0;
  private committed = emptyCache();
  private submitted = emptyCache();
  private localConflict = false;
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
      version: 2,
      notes: [...this.notes.values()],
      pending: [...this.pending.values()],
    };
  }
  private install(cache: Cache) {
    this.notes = new Map(cache.notes.map((n) => [n.id, n]));
    this.pending = new Map(cache.pending.map((p) => [p.note.id, p]));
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
          this.localConflict ||= merged.conflict;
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
    if (error === null && this.localConflict)
      error =
        "Заметка изменилась в другой вкладке. Твой вариант сохранён отдельной копией.";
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
          let conflict = false;
          const raw = await this.storage.updateItem(this.key, (current) => {
            const merged = mergeCache(effectiveBase, local, readCache(current));
            conflict = merged.conflict;
            return JSON.stringify(merged.cache);
          });
          const stored = readCache(raw);
          const merged = mergeCache(local, this.cache(), stored);
          this.submitted = mergeCache(local, this.submitted, stored).cache;
          this.committed = stored;
          this.install(merged.cache);
          this.localConflict ||= conflict || merged.conflict;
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
  private mutate(note: Note) {
    if (!this.writable) {
      this.emit("error", readError);
      return;
    }
    this.localConflict = false;
    this.blocked.delete(note.id);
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
    });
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
  create() {
    if (!this.writable) {
      this.emit("error", readError);
      return "";
    }
    const note = newNote();
    this.mutate(note);
    return note.id;
  }
  update(id: string, change: Partial<Pick<Note, "title" | "content">>) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt) return;
    this.mutate({
      ...note,
      ...change,
      preview: change.content
        ? documentText(change.content).slice(0, 280)
        : note.preview,
      updatedAt: new Date().toISOString(),
    });
  }
  remove(id: string) {
    const note = this.notes.get(id);
    if (note && !note.deletedAt) {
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
    if (note) {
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
    let conflict = false;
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
          result = await remote.put(operation.note, operation.baseRevision);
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
          // Preserve both versions: a conflict never silently replaces a draft.
          if (latest && !latest.note.deletedAt) {
            const local = {
              ...latest.note,
              id: uuid(),
              title: `${(latest.note.title || "Без названия").slice(0, 490)} — копия`,
              revision: 0,
            };
            this.notes.set(local.id, local);
            this.pending.set(local.id, {
              note: local,
              baseRevision: 0,
              mutationId: uuid(),
              draftId: uuid(),
            });
          }
          this.pending.delete(operation.note.id);
          if (result.current) this.notes.set(result.current.id, result.current);
          else this.notes.delete(operation.note.id);
          conflict = true;
        } else {
          if (!validNote(result.note) || result.note.id !== operation.note.id)
            throw new Error("invalid acknowledgement");
          if (sameMutation(latest, operation)) {
            this.notes.set(result.note.id, result.note);
            this.pending.delete(result.note.id);
          } else if (latest) {
            const note = { ...latest.note, revision: result.note.revision };
            this.notes.set(note.id, note);
            this.pending.set(note.id, {
              ...latest,
              note,
              baseRevision: result.note.revision,
            });
          }
        }
        ++this.generation;
        await this.persist();
      }
      this.emit(
        rejection ? "error" : "saved",
        rejection?.message ??
          (conflict
            ? "Заметка изменилась на другом устройстве. Проверь сохранённые варианты."
            : null),
      );
    } catch (error) {
      if (this.durableGeneration !== this.generation)
        this.emit("error", writeError);
      else if (error instanceof RemoteError) this.emit("error", error.message);
      else this.emit("offline", null);
    }
  }
}

import { documentText, newNote, uuid, type Note, type Storage, type SaveStatus } from './model';
import { RemoteError } from './network';

type Pending = { note: Note; baseRevision: number };
type Cache = { version: 2; notes: Note[]; pending: Pending[] };
export type Snapshot = { ready: boolean; notes: Note[]; status: SaveStatus; error: string | null };
export interface Remote {
  list(): Promise<Note[]>;
  put(note: Note, baseRevision: number): Promise<{ note: Note } | { current: Note | null }>;
}
const readError = 'Не удалось прочитать заметки на устройстве. Попробуй открыть приложение ещё раз.';
const writeError = 'Не удалось сохранить на устройстве. Освободи место и повтори сохранение.';
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function validDocument(value: unknown): boolean {
  let count = 0;
  const visit = (value: unknown, depth: number): boolean => {
    if (++count > 20000 || depth > 40 || !value || typeof value !== 'object' || Array.isArray(value)) return false;
    const node = value as Record<string, unknown>;
    if (typeof node.type !== 'string' || (node.type === 'text' && typeof node.text !== 'string') || (node.content !== undefined && !Array.isArray(node.content)) || (node.marks !== undefined && !Array.isArray(node.marks))) return false;
    return node.content === undefined || (node.content as unknown[]).every(child => visit(child, depth + 1));
  };
  return visit(value, 0);
}
function validNote(value: unknown): value is Note {
  if (!value || typeof value !== 'object') return false;
  const note = value as Note;
  return typeof note.id === 'string' && idPattern.test(note.id) && typeof note.title === 'string' && note.title.length <= 500 && typeof note.preview === 'string' && Boolean(note.content && note.content.type === 'doc' && validDocument(note.content)) && Number.isSafeInteger(note.revision) && note.revision >= 0 && [note.createdAt, note.updatedAt].every(date => typeof date === 'string' && Number.isFinite(Date.parse(date))) && (note.deletedAt === null || (typeof note.deletedAt === 'string' && Number.isFinite(Date.parse(note.deletedAt))));
}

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
  private snapshot: Snapshot = { ready: false, notes: [], status: 'saving', error: null };
  constructor(private storage: Storage, private key: string, private remote?: Remote) {}
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit(status = this.snapshot.status, error = this.snapshot.error) {
    this.snapshot = { ready: this.writable, notes: [...this.notes.values()].filter(n => !n.deletedAt).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), status, error };
    for (const listener of this.listeners) listener();
  }
  load(): Promise<void> {
    if (this.writable) return Promise.resolve();
    if (this.loading) return this.loading;
    this.loading = this.readCache().finally(() => { this.loading = null; });
    return this.loading;
  }
  private async readCache() {
    try {
      const raw = await this.storage.getItem(this.key);
      if (raw) {
        const cache = JSON.parse(raw) as Cache;
        if (cache?.version !== 2 || !Array.isArray(cache.notes) || !Array.isArray(cache.pending) || !cache.notes.every(validNote) || !cache.pending.every(p => p && validNote(p.note) && Number.isSafeInteger(p.baseRevision) && p.baseRevision >= 0)) throw new Error('cache');
        const notes = new Map(cache.notes.map(n => [n.id, n]));
        const pending = new Map(cache.pending.map(p => [p.note.id, p]));
        if (notes.size !== cache.notes.length || pending.size !== cache.pending.length || [...pending.values()].some(p => !notes.has(p.note.id))) throw new Error('cache');
        this.notes = notes;
        this.pending = pending;
        // The queue is the authoritative draft if recovery follows an old write.
        for (const operation of pending.values()) this.notes.set(operation.note.id, operation.note);
      }
      this.writable = true;
      this.emit(this.remote && this.pending.size ? 'offline' : 'saved', null);
      if (this.remote) void this.sync();
    } catch {
      // Failed/corrupt reads never authorize an empty snapshot to replace disk.
      this.emit('error', readError);
    }
  }
  private persist(): Promise<void> {
    if (!this.writable) return Promise.reject(new Error('cache is unreadable'));
    const generation = this.generation;
    const json = JSON.stringify({ version: 2, notes: [...this.notes.values()], pending: [...this.pending.values()] } satisfies Cache);
    const result = this.disk.catch(() => {}).then(() => this.storage.setItem(this.key, json)).then(() => { this.durableGeneration = Math.max(this.durableGeneration, generation); });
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
    if (!this.writable) { this.emit('error', readError); return; }
    this.notes.set(note.id, note);
    this.pending.set(note.id, { note, baseRevision: this.pending.get(note.id)?.baseRevision ?? note.revision });
    const generation = ++this.generation;
    this.emit('saving', null);
    void this.persist().then(() => {
      if (generation === this.generation) this.emit(this.remote && this.pending.size ? 'offline' : 'saved', null);
      if (this.remote) void this.sync();
    }).catch(() => { if (generation === this.generation) this.emit('error', writeError); });
  }
  create() { if (!this.writable) { this.emit('error', readError); return ''; } const note = newNote(); this.mutate(note); return note.id; }
  update(id: string, change: Partial<Pick<Note, 'title' | 'content'>>) {
    const note = this.notes.get(id);
    if (!note || note.deletedAt) return;
    this.mutate({ ...note, ...change, preview: change.content ? documentText(change.content).slice(0, 280) : note.preview, updatedAt: new Date().toISOString() });
  }
  remove(id: string) {
    const note = this.notes.get(id);
    if (note) this.mutate({ ...note, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  }
  restore(id: string) {
    const note = this.notes.get(id);
    if (note) this.mutate({ ...note, deletedAt: null, updatedAt: new Date().toISOString() });
  }
  async retry() {
    if (!this.writable) { await this.load(); return; }
    try { await this.persist(); await this.settledDisk(); }
    catch { this.emit('error', writeError); return; }
    if (this.remote) await this.sync();
    else this.emit('saved', null);
  }
  async sync(): Promise<void> {
    if (!this.remote || !this.writable) return;
    if (this.syncing) return this.syncing;
    this.syncing = this.performSync().finally(() => { this.syncing = null; });
    return this.syncing;
  }
  private async performSync() {
    let conflict = false;
    try {
      await this.settledDisk();
      const remote = this.remote!;
      const incoming = await remote.list();
      if (!Array.isArray(incoming) || !incoming.every(validNote)) throw new Error('invalid remote collection');
      for (const server of incoming) {
        if (!this.pending.has(server.id)) this.notes.set(server.id, server);
      }
      ++this.generation;
      await this.persist();
      // Downloaded notes become visible as soon as their local save completes.
      if (this.durableGeneration === this.generation) this.emit(this.pending.size ? 'offline' : 'saved', null);
      for (;;) {
        await this.settledDisk();
        const operation = this.pending.values().next().value as Pending | undefined;
        if (!operation) break;
        const result = await remote.put(operation.note, operation.baseRevision);
        const latest = this.pending.get(operation.note.id);
        if ('current' in result) {
          if (result.current && !validNote(result.current)) throw new Error('invalid conflict');
          // Preserve both versions: a conflict never silently replaces a draft.
          if (latest && !latest.note.deletedAt) {
            const local = { ...latest.note, id: uuid(), title: `${(latest.note.title || 'Без названия').slice(0, 490)} — копия`, revision: 0 };
            this.notes.set(local.id, local);
            this.pending.set(local.id, { note: local, baseRevision: 0 });
          }
          this.pending.delete(operation.note.id);
          if (result.current) this.notes.set(result.current.id, result.current);
          else this.notes.delete(operation.note.id);
          conflict = true;
        } else {
          if (!validNote(result.note) || result.note.id !== operation.note.id) throw new Error('invalid acknowledgement');
          if (latest === operation) {
            this.notes.set(result.note.id, result.note);
            this.pending.delete(result.note.id);
          } else if (latest) {
            const note = { ...latest.note, revision: result.note.revision };
            this.notes.set(note.id, note);
            this.pending.set(note.id, { note, baseRevision: result.note.revision });
          }
        }
        ++this.generation;
        await this.persist();
      }
      this.emit('saved', conflict ? 'Заметка изменилась на другом устройстве. Проверь сохранённые варианты.' : null);
    } catch (error) {
      if (this.durableGeneration !== this.generation) this.emit('error', writeError);
      else if (error instanceof RemoteError) this.emit('error', error.message);
      else this.emit('offline', null);
    }
  }
}

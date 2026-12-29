import { initializeAgents, protectMoves } from "./agent-access";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { mergeNotes, versionKey } from "../../../../packages/app/src/merge";
import { noteApiVersion, type Note } from "../../../../packages/app/src/model";
import { summarize, type NoteVersion, type VersionPage } from "../../../../packages/app/src/history";
import { validDateKey } from "../../../../packages/app/src/daily";
import { validSchedule } from "../../../../packages/app/src/agenda";
import { dataDirectory } from "./identity";
import { RequestError } from "./http";
import { webLink } from "../../../../packages/editor/src/external-links";
import { validActivity, type ActivityEntry } from "../../../../packages/app/src/activity";
import { validAttachment } from "../../../../packages/editor/src/attachments";
import { taskStatus } from "../../../../packages/app/src/task-pages";
import { validRank } from "../../../../packages/app/src/board-order";
import { validChecklistArchive } from "../../../../packages/app/src/task-trash";
import { validProperties, type NoteProperty } from "../../../../packages/app/src/properties";
import { documentTitle, documentPreview, isBlockDocument, metadataFields, pageFields, maxDocumentDepth, maxDocumentNodes } from "../../../../packages/editor/src/content";

/** Desktop, web and iOS before protocol 2.1 bind their user ID but omit
 * a protocol. Raw JSON tools do not load documents in a Tiptap editor.
 * This is a compatibility check only. Authorisation always happens in api(). */
type Legacy = boolean | "2.1" | "2.2" | "2.3" | "2.4";
export function legacyEditor(request: Request): Legacy {
  const version = request.headers.get("X-Doompile-API-Version");
  if (!request.headers.has("X-Doompile-User-ID") || version === noteApiVersion) return false;
  return version === "2.1" || version === "2.2" || version === "2.3" || version === "2.4" ? version : true;
}

function requiresUpgrade(node: Note["content"], legacy: Legacy): boolean {
  if (node.type === "attachment" || node.type === "doc" && (node.attrs?.activity?.length || node.attrs?.boardRank) ||
      node.type === "taskItem" && node.attrs?.checkOnly ||
      node.type === "taskList" && node.attrs?.board != null) return true;
  if (legacy !== "2.4" && node.type === "doc" && node.attrs?.trashKind === "checklist") return true;
  if (legacy !== "2.4" && legacy !== "2.3" && node.type === "doc" && (node.attrs?.properties?.length || node.attrs?.person)) return true;
  if (legacy === "2.4" || legacy === "2.3" || legacy === "2.2")
    return node.content?.some((child) => requiresUpgrade(child, legacy)) ?? false;
  if (node.type === "doc" && (node.attrs?.trashedAt || pageFields.some(field => node.attrs?.[field] != null))) return true;
  if (node.type === "taskItem" && node.attrs?.inProgress) return true;
  if (node.type === "audio" && node.attrs?.waveform) return true;
  if (legacy !== "2.1") {
    if (node.type === "photo" || node.type === "noteLink") return true;
    if (node.type === "doc" && metadataFields.some(field => node.attrs?.[field] != null)) return true;
    if (node.type === "taskItem" && (node.attrs?.taskId || node.attrs?.dueDate != null || node.attrs?.priority)) return true;
  }
  return node.content?.some((child) => requiresUpgrade(child, legacy)) ?? false;
}

export function checkLegacyDocument(note: Note, legacy: Legacy = true) {
  if (legacy && !note.deletedAt && requiresUpgrade(note.content, legacy)) {
    throw new RequestError("Обнови Doompile для синхронизации. В заметках есть данные, которые эта версия не поддерживает.", 426);
  }
}

export type DocumentNode = {
  type: string;
  text?: string;
  attrs?: Record<string, string | number | boolean | null | NoteProperty[] | ActivityEntry[]>;
  marks?: { type: string; attrs?: Record<string, string | number | boolean | null> }[];
  content?: DocumentNode[];
};
export type { Note } from "../../../../packages/app/src/model";
export const noteID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const nodeTypes = new Set(["doc", "paragraph", "text", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock", "hardBreak", "horizontalRule", "taskList", "taskItem", "meeting", "audio", "meetingLink", "noteLink", "photo", "attachment"]);
const markTypes = new Set(["bold", "italic", "underline", "strike", "code", "link"]);
const timestamp = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
function attributes(value: unknown, owner?: string): value is DocumentNode["attrs"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, entry]) => {
    if (key === "activity") return !!owner && validActivity(entry);
    if (key === "properties") return !!owner && validProperties(entry, owner);
    if (key === "boardRank") return !!owner && validRank(entry);
    if (key === "treeOrder") return !!owner && (entry === null || (typeof entry === "number" && Number.isFinite(entry)));
    if (key === "person" || key === "contactTitle") return !!owner && typeof entry === "boolean";
    if (key === "personMergedInto") return !!owner && typeof entry === "string" && noteID.test(entry) && entry !== owner;
    return key.length < 100 && !["__proto__", "constructor", "prototype"].includes(key) &&
      (entry === null || typeof entry === "boolean" || (typeof entry === "number" && Number.isFinite(entry)) ||
        (typeof entry === "string" && entry.length <= 8192));
  });
}
function recordingAttributes(type: string, attrs: DocumentNode["attrs"], content: unknown) {
  if (!["meeting", "audio", "meetingLink", "noteLink"].includes(type)) return;
  const id = (value: unknown) => typeof value === "string" && noteID.test(value);
  const title = (value: unknown) => typeof value === "string" && value.length <= 500;
  if (!attrs || !Number.isSafeInteger(attrs.durationMs) || (attrs.durationMs as number) < 0 || (attrs.durationMs as number) > 7 * 24 * 60 * 60 * 1000 || !timestamp(attrs.startedAt)) throw new RequestError("Некорректные данные записи.");
  if (attrs.captureId !== undefined && attrs.captureId !== null && !id(attrs.captureId)) throw new RequestError("Некорректный идентификатор записи.");
  if (attrs.capturedAt !== undefined && attrs.capturedAt !== null && !timestamp(attrs.capturedAt)) throw new RequestError("Некорректная дата записи.");
  if (type === "meeting") {
    if (!id(attrs.id) || !title(attrs.title) || (attrs.audioId !== null && !id(attrs.audioId)) || !["ready", "interrupted"].includes(String(attrs.status)) || !Array.isArray(content) || !content.length) throw new RequestError("Некорректный блок встречи.");
    if (content.some(child => !child || typeof child !== "object" || ["doc", "text", "hardBreak"].includes(String((child as Record<string, unknown>).type)))) throw new RequestError("Встреча должна содержать блоки заметки.");
  } else if (type === "audio") {
    if (!id(attrs.id) || !id(attrs.audioId) || (Array.isArray(content) && content.length)) throw new RequestError("Некорректный аудиоблок.");
  } else if (!id(attrs.noteId) || !title(attrs.title) || (Array.isArray(content) && content.length)) throw new RequestError("Некорректная ссылка на встречу.");
}

export function parseNote(value: unknown, id: string): Omit<Note, "revision"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Некорректная заметка.");
  const note = value as Record<string, unknown>;
  if (!noteID.test(id) || note.id !== id || typeof note.title !== "string" || note.title.length > 500 || !timestamp(note.updatedAt) || (note.createdAt !== undefined && !timestamp(note.createdAt)) || (note.deletedAt !== null && note.deletedAt !== undefined && !timestamp(note.deletedAt))) throw new RequestError("Некорректные поля заметки.");
  let count = 0;
  const text: string[] = [];
  function visit(value: unknown, depth: number): DocumentNode {
    if (++count > maxDocumentNodes || depth > maxDocumentDepth || !value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Некорректный документ заметки.");
    const node = value as Record<string, unknown>;
    if (typeof node.type !== "string" || !nodeTypes.has(node.type) || (node.text !== undefined && typeof node.text !== "string") || (node.attrs !== undefined && !attributes(node.attrs, depth === 0 && node.type === "doc" ? id : undefined)) || (node.content !== undefined && !Array.isArray(node.content)) || (node.marks !== undefined && !Array.isArray(node.marks))) throw new RequestError("Некорректный документ заметки.");
    const metadata = node.attrs as DocumentNode["attrs"];
    if (node.type === "doc" && metadata) {
      if (["inboxOriginId", "taskSourceId", "taskSourceItem", "trashDayId", "trashCaptureId"].some(
            (key) => metadata[key] != null && (typeof metadata[key] !== "string" || !noteID.test(metadata[key]))) ||
          (metadata.personMergedInto != null && !note.deletedAt) || metadata.taskSourceId === id ||
          (metadata.taskSourceId == null) !== (metadata.taskSourceItem == null) ||
          (metadata.taskStatus != null && !taskStatus(metadata.taskStatus)) ||
          (metadata.taskDeadline != null && !validDateKey(metadata.taskDeadline)) ||
          (metadata.taskUrl != null && !webLink(metadata.taskUrl)) ||
          (metadata.taskPinned != null && typeof metadata.taskPinned !== "boolean") ||
          (metadata.taskOnly != null && typeof metadata.taskOnly !== "boolean") ||
          (metadata.trashedAt != null && !timestamp(metadata.trashedAt)) ||
          (metadata.trashDay != null && !validDateKey(metadata.trashDay)) ||
          (metadata.trashCapturedAt != null && !timestamp(metadata.trashCapturedAt)) ||
          (metadata.trashKind != null && !["note", "meeting", "message", "fragment", "day", "checklist"].includes(String(metadata.trashKind))) ||
          ["trashIndex", "trashTargetIndex", "trashDuration"].some((key) =>
            metadata[key] != null && (!Number.isSafeInteger(metadata[key]) || Number(metadata[key]) < 0))) {
        throw new RequestError("Некорректные свойства заметки.");
      }
      if (!validSchedule(metadata) || metadata.seriesId === id ||
          (metadata.sourceDate != null && !validDateKey(metadata.sourceDate)) ||
          (metadata.importKey != null && metadata.importKey !== id)) {
        throw new RequestError("Некорректные данные расписания или источника заметки.");
      }
    }
    if (node.type === "audio" && metadata?.waveform != null && (typeof metadata.waveform !== "string" || !/^[a-f0-9]{36}$/.test(metadata.waveform))) {
      throw new RequestError("Некорректная форма аудиосигнала.");
    }
    if (node.type === "taskList" && metadata?.board != null && typeof metadata.board !== "boolean")
      throw new RequestError("Некорректный вид списка.");
    if (node.type === "taskItem" && metadata) {
      if ((metadata.checkOnly != null && typeof metadata.checkOnly !== "boolean") ||
          (metadata.taskId != null && (typeof metadata.taskId !== "string" || !noteID.test(metadata.taskId))) ||
          (metadata.dueDate != null && metadata.dueDate !== "" && !validDateKey(metadata.dueDate)) ||
          (metadata.inProgress != null && typeof metadata.inProgress !== "boolean") ||
          (metadata.priority != null && typeof metadata.priority !== "boolean")) {
        throw new RequestError("Проверь срок и приоритет задачи.");
      }
    }
    if (node.type === "attachment" && (!validAttachment(metadata) || metadata.photo !== undefined ||
        Object.keys(metadata).some(key => !["name", "size", "fileId", "indent"].includes(key)) ||
        (Array.isArray(node.content) && node.content.length)))
      throw new RequestError("Некорректные данные вложения.");
    if (node.type === "photo") {
      const photo = node.attrs as DocumentNode["attrs"];
      if (!photo || typeof photo.photoId !== "string" || !noteID.test(photo.photoId) ||
          (photo.caption != null && typeof photo.caption !== "string") ||
          (photo.captureId != null && (typeof photo.captureId !== "string" || !noteID.test(photo.captureId))) ||
          (photo.capturedAt != null && !timestamp(photo.capturedAt)) ||
          Object.keys(photo).some(key => !["photoId", "caption", "captureId", "capturedAt", "indent"].includes(key)) ||
          (Array.isArray(node.content) && node.content.length)) throw new RequestError("Некорректная фотография.");
    }
    recordingAttributes(node.type, node.attrs as DocumentNode["attrs"], node.content);
    const result: DocumentNode = { type: node.type };
    if (typeof node.text === "string") { result.text = node.text; text.push(node.text); }
    if (node.attrs) result.attrs = node.attrs as DocumentNode["attrs"];
    if (node.marks) result.marks = (node.marks as Record<string, unknown>[]).map(mark => {
      if (!mark || typeof mark !== "object" || typeof mark.type !== "string" || !markTypes.has(mark.type) || (mark.attrs !== undefined && !attributes(mark.attrs))) throw new RequestError("Некорректное форматирование заметки.");
      const attrs = mark.attrs as NonNullable<DocumentNode["marks"]>[number]["attrs"];
      if (mark.type === "link" && (typeof attrs?.href !== "string" || !/^(https?:|mailto:)/i.test(attrs.href))) throw new RequestError("Недопустимая ссылка.");
      return { type: mark.type, ...(attrs ? { attrs } : {}) };
    });
    if (node.content) result.content = (node.content as unknown[]).map(child => visit(child, depth + 1));
    if (["paragraph", "heading", "listItem", "blockquote"].includes(node.type)) text.push(" ");
    return result;
  }
  const content = visit(note.content, 0);
  if (content.type !== "doc") throw new RequestError("Документ должен начинаться с doc.");
  if (content.attrs?.trashKind === "checklist" && !validChecklistArchive(content))
    throw new RequestError("Не удалось определить удалённый пункт списка.");
  return { id, title: isBlockDocument(content) ? documentTitle(content) : note.title, content, preview: isBlockDocument(content) ? documentPreview(content) : text.join("").replace(/\s+/g, " ").trim().slice(0, 280), createdAt: typeof note.createdAt === "string" ? new Date(note.createdAt).toISOString() : new Date(note.updatedAt).toISOString(), updatedAt: new Date(note.updatedAt).toISOString(), deletedAt: typeof note.deletedAt === "string" ? new Date(note.deletedAt).toISOString() : null };
}

export class Notes {
  readonly db: DatabaseSync;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolve(directory, "notes.sqlite"));
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL)");
    this.db.exec(`CREATE TABLE IF NOT EXISTS note_versions (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      note_id TEXT NOT NULL, fingerprint TEXT NOT NULL, payload TEXT NOT NULL,
      recorded_at TEXT NOT NULL, kind TEXT NOT NULL, UNIQUE(note_id, fingerprint));
      CREATE INDEX IF NOT EXISTS note_versions_page ON note_versions(note_id, sequence DESC);
      CREATE TABLE IF NOT EXISTS note_revisions (note_id TEXT NOT NULL, revision INTEGER NOT NULL,
        payload TEXT NOT NULL, PRIMARY KEY(note_id, revision));
      CREATE TABLE IF NOT EXISTS note_mutations (note_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        base_revision INTEGER NOT NULL, PRIMARY KEY(note_id, fingerprint, base_revision));
      INSERT OR IGNORE INTO note_revisions(note_id, revision, payload)
        SELECT id, json_extract(payload, '$.revision'), payload FROM notes;
      CREATE TABLE IF NOT EXISTS note_changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE,
        note_id TEXT);
      INSERT INTO note_changes(token, note_id)
        SELECT lower(hex(randomblob(16))), NULL WHERE NOT EXISTS (SELECT 1 FROM note_changes);
      CREATE TRIGGER IF NOT EXISTS track_note_insert AFTER INSERT ON notes BEGIN
        INSERT INTO note_changes(token, note_id) VALUES(lower(hex(randomblob(16))), NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS track_note_update AFTER UPDATE OF payload ON notes BEGIN
        INSERT INTO note_changes(token, note_id) VALUES(lower(hex(randomblob(16))), NEW.id);
      END;
      CREATE TRIGGER IF NOT EXISTS trim_note_changes AFTER INSERT ON note_changes
        WHEN NEW.seq % 1024 = 0 BEGIN
        DELETE FROM note_changes WHERE seq <= NEW.seq - 10000;
      END;`);
    initializeAgents(this.db);
  }
  /** Opaque markers belong to one account and one database history. A restored
   * backup or expired marker falls back to the full snapshot. Read both the
   * marker and the corresponding bodies in a single SQLite snapshot. */
  changes(after?: string | null): { notes: Note[]; cursor: string } {
    this.db.exec("BEGIN");
    try {
      const row = after && /^[a-f0-9]{32}$/.test(after)
        ? this.db.prepare("SELECT seq FROM note_changes WHERE token=?").get(after) : undefined;
      const cursor = this.db.prepare("SELECT token FROM note_changes ORDER BY seq DESC LIMIT 1").get()!.token as string;
      const notes = !row ? this.list() : after === cursor ? [] :
        this.db.prepare(`SELECT payload FROM notes WHERE id IN
          (SELECT note_id FROM note_changes WHERE seq>?) ORDER BY updated_at DESC,id`)
          .all(row.seq).map(item => JSON.parse(item.payload as string) as Note);
      this.db.exec("COMMIT");
      return { notes, cursor };
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  list(): Note[] { return (this.db.prepare("SELECT payload FROM notes ORDER BY updated_at DESC,id").all() as { payload: string }[]).map(row => JSON.parse(row.payload)); }
  get(id: string): Note | null { const row = this.db.prepare("SELECT payload FROM notes WHERE id=?").get(id) as { payload: string } | undefined; return row ? JSON.parse(row.payload) : null; }
  private record(note: Note, kind: NoteVersion["kind"] = "edit", id: string = randomUUID()): NoteVersion {
    const fingerprint = createHash("sha256").update(versionKey(note)).digest("hex");
    const existing = this.db.prepare("SELECT id, payload, recorded_at, kind FROM note_versions WHERE note_id = ? AND fingerprint = ?").get(note.id, fingerprint) as { id: string; payload: string; recorded_at: string; kind: NoteVersion["kind"] } | undefined;
    if (existing) return { id: existing.id, note: JSON.parse(existing.payload), recordedAt: existing.recorded_at, kind: existing.kind };
    // A client UUID cannot overwrite a different archived snapshot.
    if (this.db.prepare("SELECT id FROM note_versions WHERE id = ?").get(id)) id = randomUUID();
    const recordedAt = new Date().toISOString();
    this.db.prepare("INSERT INTO note_versions(id, note_id, fingerprint, payload, recorded_at, kind) VALUES (?, ?, ?, ?, ?, ?)").run(id, note.id, fingerprint, JSON.stringify(note), recordedAt, kind);
    return { id, note, recordedAt, kind };
  }
  currentVersion(id: string): NoteVersion {
    const note = this.get(id);
    if (!note || note.deletedAt || note.content.attrs?.trashedAt) throw new RequestError("Заметка не найдена.", 404);
    return { ...this.record(note), note };
  }
  history(id: string, before?: number): VersionPage {
    const current = this.get(id);
    if (!current) throw new RequestError("Заметка не найдена.", 404);
    this.record(current);
    const rows = this.db.prepare(`SELECT sequence, id, payload, recorded_at, kind,
      (SELECT e.name FROM agent_edits e WHERE e.note=v.note_id AND e.fingerprint=v.fingerprint ORDER BY e.revision DESC LIMIT 1) author
      FROM note_versions v WHERE note_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT 21`).all(id, before ?? Number.MAX_SAFE_INTEGER) as { sequence: number; id: string; payload: string; recorded_at: string; kind: NoteVersion["kind"]; author?: string }[];
    const page = rows.slice(0, 20);
    return { versions: page.map(row => {
      const note: Note = JSON.parse(row.payload);
      return { ...summarize({ id: row.id, note, recordedAt: row.recorded_at, kind: row.kind }), ...(row.author ? {agent:row.author} : {}), current: versionKey(note) === versionKey(current) };
    }), before: rows.length > 20 ? page.at(-1)!.sequence : null };
  }
  version(id: string, versionID: string): NoteVersion {
    const row = this.db.prepare("SELECT payload, recorded_at, kind FROM note_versions WHERE note_id = ? AND id = ?").get(id, versionID) as { payload: string; recorded_at: string; kind: NoteVersion["kind"] } | undefined;
    if (!row) throw new RequestError("Версия не найдена.", 404);
    return { id: versionID, note: JSON.parse(row.payload), recordedAt: row.recorded_at, kind: row.kind };
  }
  archive(note: Note, id: string): NoteVersion {
    if (!this.get(note.id)) throw new RequestError("Заметка не найдена.", 404);
    return this.record(note, "edit", id);
  }
  save(incoming: Omit<Note, "revision">, baseRevision: number, suppliedBase?: Note, legacy: Legacy = false, options?: { exact: true; source?: Pick<Note, "id" | "revision"> | null }): { ok: true; note: Note } {
    return this.transaction(() => {
      const current = this.get(incoming.id);
      if (options?.exact && ((current?.revision ?? 0) !== baseRevision ||
          (options.source && this.get(options.source.id)?.revision !== options.source.revision)))
        throw new RequestError("Задача изменилась. Повтори запрос.", 409);
      if (current && legacy) checkLegacyDocument(current, legacy);
      if (current) this.record(current);
      const draft: Note = { ...incoming, createdAt: current?.createdAt ?? incoming.createdAt, revision: baseRevision };
      const fingerprint = createHash("sha256").update(versionKey(draft)).digest("hex");
      if (current && this.db.prepare("SELECT 1 FROM note_mutations WHERE note_id = ? AND fingerprint = ? AND base_revision = ?").get(draft.id, fingerprint, baseRevision)) {
        return { ok: true, note: current };
      }
      const processed = () => this.db.prepare("INSERT OR IGNORE INTO note_mutations(note_id, fingerprint, base_revision) VALUES (?, ?, ?)").run(draft.id, fingerprint, baseRevision);
      // The first save of a file or contact is insert-only. A replay must never
      // overwrite a more recent edit or resurrect a deleted page. Local edits
      // made before that first save carry a base and use normal merging.
      const attrs = draft.content.attrs;
      if (current && !suppliedBase && baseRevision === 0 &&
          (attrs?.importKey === draft.id || (attrs?.person && attrs.contactTitle))) {
        processed();
        return {ok:true,note:current};
      }
      this.record(draft);
      // Retry after a lost response must not create a conflict or extra revision.
      if (current && versionKey(current) === versionKey(draft)) { processed(); return { ok: true, note: current }; }
      if (baseRevision > (current?.revision ?? 0)) throw new RequestError("Некорректная исходная версия заметки.");
      let note = draft;
      const stale = current && current.revision !== baseRevision;
      if (stale) {
        const row = this.db.prepare("SELECT payload FROM note_revisions WHERE note_id = ? AND revision = ?").get(draft.id, baseRevision) as { payload: string } | undefined;
        const base = row ? JSON.parse(row.payload) as Note : baseRevision === 0 ? suppliedBase ?? null : null;
        note = mergeNotes(base, draft, current);
        parseNote(note, note.id);
        if (Buffer.byteLength(JSON.stringify(note)) > 2 * 1024 * 1024) throw new RequestError("Слишком большая заметка.", 413);
        if (versionKey(note) === versionKey(current)) { processed(); return { ok: true, note: current }; }
      }
      note = { ...note, revision: (current?.revision ?? 0) + 1 };
      protectMoves(this.db, current, note);
      this.db.prepare("INSERT INTO notes VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").run(note.id, JSON.stringify(note), note.updatedAt);
      this.db.prepare("INSERT INTO note_revisions(note_id, revision, payload) VALUES (?, ?, ?)").run(note.id, note.revision, JSON.stringify(note));
      this.record(note, stale ? "merge" : "edit");
      processed();
      return { ok: true, note };
    });
  }
  transaction<T>(work: () => T): T {
    // All nested note saves participate in the same synchronous transaction.
    if (this.db.isTransaction) return work();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  close() { this.db.close(); }
}

const globals = globalThis as typeof globalThis & { doompileMVPNotes?: Map<string, Notes> };
export function notes(userId: string): Notes {
  if (!noteID.test(userId)) throw new Error("Invalid authenticated user ID.");
  const directory = resolve(dataDirectory(), "users", userId);
  const stores = globals.doompileMVPNotes ??= new Map();
  if (!stores.has(directory)) stores.set(directory, new Notes(directory));
  return stores.get(directory)!;
}

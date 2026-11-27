import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { dataDirectory } from "./identity";
import { RequestError } from "./http";

export type DocumentNode = {
  type: string;
  text?: string;
  attrs?: Record<string, string | number | boolean | null>;
  marks?: { type: string; attrs?: Record<string, string | number | boolean | null> }[];
  content?: DocumentNode[];
};
export type Note = { id: string; title: string; content: DocumentNode; preview: string; createdAt: string; updatedAt: string; revision: number; deletedAt: string | null };
export const noteID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const nodeTypes = new Set(["doc", "paragraph", "text", "heading", "bulletList", "orderedList", "listItem", "blockquote", "codeBlock", "hardBreak", "horizontalRule", "taskList", "taskItem"]);
const markTypes = new Set(["bold", "italic", "underline", "strike", "code", "link"]);
const timestamp = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
function attributes(value: unknown): value is DocumentNode["attrs"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([key, entry]) => key.length < 100 && !["__proto__", "constructor", "prototype"].includes(key) && (entry === null || typeof entry === "boolean" || (typeof entry === "number" && Number.isFinite(entry)) || (typeof entry === "string" && entry.length <= 8192)));
}

export function parseNote(value: unknown, id: string): Omit<Note, "revision"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Некорректная заметка.");
  const note = value as Record<string, unknown>;
  if (!noteID.test(id) || note.id !== id || typeof note.title !== "string" || note.title.length > 500 || !timestamp(note.updatedAt) || (note.createdAt !== undefined && !timestamp(note.createdAt)) || (note.deletedAt !== null && note.deletedAt !== undefined && !timestamp(note.deletedAt))) throw new RequestError("Некорректные поля заметки.");
  let count = 0;
  const text: string[] = [];
  function visit(value: unknown, depth: number): DocumentNode {
    if (++count > 20000 || depth > 40 || !value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Некорректный документ заметки.");
    const node = value as Record<string, unknown>;
    if (typeof node.type !== "string" || !nodeTypes.has(node.type) || (node.text !== undefined && typeof node.text !== "string") || (node.attrs !== undefined && !attributes(node.attrs)) || (node.content !== undefined && !Array.isArray(node.content)) || (node.marks !== undefined && !Array.isArray(node.marks))) throw new RequestError("Некорректный документ заметки.");
    const result: DocumentNode = { type: node.type };
    if (typeof node.text === "string") { result.text = node.text; text.push(node.text); }
    if (node.attrs) result.attrs = node.attrs as DocumentNode["attrs"];
    if (node.marks) result.marks = (node.marks as Record<string, unknown>[]).map(mark => {
      if (!mark || typeof mark !== "object" || typeof mark.type !== "string" || !markTypes.has(mark.type) || (mark.attrs !== undefined && !attributes(mark.attrs))) throw new RequestError("Некорректное форматирование заметки.");
      const attrs = mark.attrs as DocumentNode["attrs"];
      if (mark.type === "link" && (typeof attrs?.href !== "string" || !/^(https?:|mailto:)/i.test(attrs.href))) throw new RequestError("Недопустимая ссылка.");
      return { type: mark.type, ...(attrs ? { attrs } : {}) };
    });
    if (node.content) result.content = (node.content as unknown[]).map(child => visit(child, depth + 1));
    if (["paragraph", "heading", "listItem", "blockquote"].includes(node.type)) text.push(" ");
    return result;
  }
  const content = visit(note.content, 0);
  if (content.type !== "doc") throw new RequestError("Документ должен начинаться с doc.");
  return { id, title: note.title, content, preview: text.join("").replace(/\s+/g, " ").trim().slice(0, 280), createdAt: typeof note.createdAt === "string" ? new Date(note.createdAt).toISOString() : new Date(note.updatedAt).toISOString(), updatedAt: new Date(note.updatedAt).toISOString(), deletedAt: typeof note.deletedAt === "string" ? new Date(note.deletedAt).toISOString() : null };
}

export class Notes {
  private db: DatabaseSync;
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolve(directory, "notes.sqlite"));
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated_at TEXT NOT NULL)");
  }
  list(): Note[] { return (this.db.prepare("SELECT payload FROM notes ORDER BY updated_at DESC,id").all() as { payload: string }[]).map(row => JSON.parse(row.payload)); }
  get(id: string): Note | null { const row = this.db.prepare("SELECT payload FROM notes WHERE id=?").get(id) as { payload: string } | undefined; return row ? JSON.parse(row.payload) : null; }
  save(incoming: Omit<Note, "revision">, baseRevision: number): { ok: true; note: Note } | { ok: false; current: Note | null } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.get(incoming.id);
      // Retry after a lost response must not create a conflict or extra revision.
      if (current && current.title === incoming.title && JSON.stringify(current.content) === JSON.stringify(incoming.content) && current.deletedAt === incoming.deletedAt && current.updatedAt === incoming.updatedAt) { this.db.exec("COMMIT"); return { ok: true, note: current }; }
      if ((current?.revision ?? 0) !== baseRevision) { this.db.exec("ROLLBACK"); return { ok: false, current }; }
      const note: Note = { ...incoming, createdAt: current?.createdAt ?? incoming.createdAt, revision: baseRevision + 1 };
      this.db.prepare("INSERT INTO notes VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at").run(note.id, JSON.stringify(note), note.updatedAt);
      this.db.exec("COMMIT"); return { ok: true, note };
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

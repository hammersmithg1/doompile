import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { z } from "zod";
import {
  maxFileBytes,
  type DriveChange,
  type DriveItem,
} from "../../../../packages/app/src/sharing";
import { RequestError } from "./http";
import { dataDirectory } from "./identity";
import { noteID, notes } from "./notes";
import {
  asDownload,
  objectResponse,
  storeObject,
  type StoredObject,
} from "./objects";

const id = z.string().regex(noteID);
const parentId = id.nullable();
const name = z
  .string()
  .trim()
  .normalize()
  .min(1)
  .max(255)
  .refine(
    (text) =>
      !/[/\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(text) &&
      text !== "." &&
      text !== ".." &&
      text.isWellFormed(),
  );
const ids = z.array(id).min(1).max(500);
const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("folder"), name, parentId }),
  z.strictObject({ action: z.literal("rename"), id, name }),
  z.strictObject({ action: z.literal("move"), ids, parentId }),
  z.strictObject({ action: z.literal("trash"), ids }),
  z.strictObject({ action: z.literal("restore"), ids }),
]);

type Row = Pick<
  DriveItem,
  "id" | "parentId" | "name" | "updatedAt" | "trashedAt"
> & { asset: string | null; shared: number; trashRoot: string | null };
const select = `SELECT f.id,f.name,f.parent AS parentId,f.asset,f.updated AS updatedAt,
  f.trashed AS trashedAt,f.trash_root AS trashRoot, p.slug IS NOT NULL AS shared
  FROM drive_entries f LEFT JOIN publications p ON p.kind='file' AND p.target=f.id`;
function item(row: Row): DriveItem {
  const { id, name, parentId, updatedAt, trashedAt } = row;
  return {
    id,
    name,
    parentId,
    updatedAt,
    trashedAt,
    kind: row.asset ? "file" : "folder",
    size: row.asset ? JSON.parse(row.asset).size : null,
    shared: !!row.shared,
  };
}

export class Files {
  readonly db: DatabaseSync;
  readonly directory: string;
  constructor(readonly userId: string) {
    // File changes approved in chat and the event receipt must commit together.
    this.db = notes(userId).db;
    this.directory = resolve(dataDirectory(), "users", userId);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS drive_entries (
        id TEXT PRIMARY KEY, parent TEXT REFERENCES drive_entries(id),
        name TEXT NOT NULL, asset TEXT, updated TEXT NOT NULL, trashed TEXT, trash_root TEXT
      );
      CREATE INDEX IF NOT EXISTS drive_parent ON drive_entries(parent);
      CREATE TABLE IF NOT EXISTS publications (
        kind TEXT NOT NULL CHECK(kind IN ('note','file')), target TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE, version TEXT REFERENCES note_versions(id),
        published_at TEXT NOT NULL, token TEXT NOT NULL, filename TEXT,
        PRIMARY KEY(kind,target)
      );
      CREATE TRIGGER IF NOT EXISTS unpublish_trashed_note AFTER UPDATE OF payload ON notes
      WHEN json_extract(NEW.payload,'$.deletedAt') IS NOT NULL OR
        json_extract(NEW.payload,'$.content.attrs.trashedAt') IS NOT NULL BEGIN
        DELETE FROM publications WHERE kind='note' AND target=NEW.id;
      END;
      CREATE TRIGGER IF NOT EXISTS unpublish_trashed_file AFTER UPDATE OF trashed ON drive_entries
      WHEN NEW.trashed IS NOT NULL BEGIN
        DELETE FROM publications WHERE kind='file' AND target=NEW.id;
      END;`);
  }
  write<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  list(): DriveItem[] {
    // Each removed directory appears once. Its subtree is restored in one operation.
    return (
      this.db
        .prepare(select + " WHERE f.trashed IS NULL OR f.trash_root=f.id")
        .all() as Row[]
    ).map(item);
  }
  private find(id: string): Row | undefined {
    return this.db.prepare(select + " WHERE f.id=?").get(id) as Row | undefined;
  }
  private require(id: string, trash = false) {
    const row = this.find(id);
    if (!row || (trash ? row.trashRoot !== row.id : row.trashedAt))
      throw new RequestError(
        "Папка или файл больше не доступны. Обнови список.",
        404,
      );
    return row;
  }
  file(id: string) {
    const row = this.require(id);
    if (!row.asset) throw new RequestError("Файл не найден.", 404);
    return { name: row.name, asset: JSON.parse(row.asset) as StoredObject };
  }
  private checkParent(parent: string | null, excluded = new Set<string>()) {
    const seen = new Set(excluded);
    while (parent) {
      if (seen.has(parent))
        throw new RequestError(
          "Нельзя переместить папку в себя или внутрь её подпапки.",
          409,
        );
      seen.add(parent);
      const folder = this.require(parent);
      if (folder.asset) throw new RequestError("Выбери папку для перемещения.");
      parent = folder.parentId;
    }
  }
  private insert(
    id: string,
    parent: string | null,
    name: string,
    asset: StoredObject | null,
  ) {
    this.checkParent(parent);
    this.db
      .prepare(
        "INSERT INTO drive_entries(id,parent,name,asset,updated) VALUES(?,?,?,?,?)",
      )
      .run(
        id,
        parent,
        name,
        asset && JSON.stringify(asset),
        new Date().toISOString(),
      );
    return item(this.require(id));
  }
  change(input: unknown) {
    const parsed = changeSchema.safeParse(input);
    if (!parsed.success)
      throw new RequestError("Проверь название и выбранные файлы.");
    const action: DriveChange = parsed.data;
    return this.write(() => {
      const now = new Date().toISOString();
      if (action.action === "folder") {
        return this.insert(randomUUID(), action.parentId, action.name, null);
      }
      if (action.action === "rename") {
        this.require(action.id);
        this.db
          .prepare("UPDATE drive_entries SET name=?,updated=? WHERE id=?")
          .run(action.name, now, action.id);
        return item(this.require(action.id));
      }
      const selected = new Set(action.ids);
      const rows = [...selected].map((key) =>
        this.require(key, action.action === "restore"),
      );
      if (action.action === "move") this.checkParent(action.parentId, selected);
      for (const row of rows) {
        if (action.action === "move") {
          this.db
            .prepare("UPDATE drive_entries SET parent=?,updated=? WHERE id=?")
            .run(action.parentId, now, row.id);
        } else if (action.action === "trash") {
          this.db
            .prepare(
              `WITH RECURSIVE tree(id) AS (
            VALUES(?) UNION SELECT entry.id FROM drive_entries entry JOIN tree ON entry.parent=tree.id
            WHERE entry.trashed IS NULL)
            UPDATE drive_entries SET trashed=?,trash_root=? WHERE id IN tree AND trashed IS NULL`,
            )
            .run(row.id, now, row.id);
        } else {
          if (
            row.parentId &&
            this.find(row.parentId)?.trashedAt &&
            !selected.has(row.parentId)
          )
            this.db
              .prepare("UPDATE drive_entries SET parent=NULL WHERE id=?")
              .run(row.id);
          this.db
            .prepare(
              "UPDATE drive_entries SET trashed=NULL,trash_root=NULL WHERE trash_root=?",
            )
            .run(row.id);
        }
      }
      return null;
    });
  }
  async upload(fileId: string, request: Request) {
    let title: string;
    try {
      title = decodeURIComponent(
        request.headers.get("X-Doompile-Filename") ?? "",
      );
    } catch {
      throw new RequestError("Проверь название файла.");
    }
    const input = z.object({ id, name, parentId }).safeParse({
      id: fileId,
      name: title,
      parentId: request.headers.get("X-Doompile-Folder"),
    });
    if (!input.success)
      throw new RequestError("Проверь название файла и папку.");
    const { name: filename, parentId: parent } = input.data;
    this.checkParent(parent);
    const previous = this.find(fileId);
    if (previous && (!previous.asset || previous.trashedAt))
      throw new RequestError("Этот файл уже перемещён или удалён.", 409);
    const asset = await storeObject(
      this.directory,
      this.userId,
      fileId,
      request,
      {
        mimeType: "application/octet-stream",
        limit: maxFileBytes,
        tooLarge: "Файл больше 512 МБ.",
        previous: previous?.asset && JSON.parse(previous.asset),
      },
    );
    if ("uploadId" in asset) return asset;
    return this.write(() => {
      const existing = this.find(fileId);
      if (existing) {
        if (
          existing.trashedAt ||
          !existing.asset ||
          JSON.parse(existing.asset).sha256 !== asset.sha256
        )
          throw new RequestError("Этот файл уже изменился.", 409);
        return item(existing);
      }
      return this.insert(fileId, parent, filename, asset);
    });
  }
  download(id: string, request: Request, publishedName?: string) {
    const file = this.file(id);
    return objectResponse(
      this.directory,
      this.userId,
      file.asset,
      request,
      asDownload(publishedName ?? file.name),
    );
  }
  close() {
    // The notebook owns the shared connection.
    globals.doompileFiles?.delete(this.directory);
  }
}

const globals = globalThis as typeof globalThis & {
  doompileFiles?: Map<string, Files>;
};
export function files(userId: string): Files {
  if (!noteID.test(userId)) throw new Error("Invalid authenticated user ID.");
  const key = resolve(dataDirectory(), "users", userId);
  const stores = (globals.doompileFiles ??= new Map());
  if (!stores.has(key)) stores.set(key, new Files(userId));
  return stores.get(key)!;
}

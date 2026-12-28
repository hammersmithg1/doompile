import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  asDownload,
  objectResponse,
  storeObject,
  type StoredObject,
} from "./objects";
import { dataDirectory } from "./identity";
import { RequestError } from "./http";
import { noteID } from "./notes";
import type { Pending } from "./upload-parts";

import {
  fileMime,
  maxFileBytes,
  maxPhotoBytes,
} from "../../../../packages/editor/src/attachments";

export const maxAudioBytes = 512 * 1024 * 1024;
export const maxImageBytes = maxPhotoBytes;
export type MediaAsset = Omit<StoredObject, "storage" | "bucket">;
const mimeAliases: Record<string, string> = {
  [fileMime]: fileMime,
  "image/jpeg": "image/jpeg",
  "image/png": "image/png",
  "audio/mp4": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/aac": "audio/aac",
  "audio/webm": "audio/webm",
  "audio/ogg": "audio/ogg",
  "audio/wav": "audio/wav",
  "audio/wave": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/mpeg": "audio/mpeg",
  "audio/mp3": "audio/mpeg",
};
const extensions: Record<string, string> = {
  [fileMime]: "bin",
  "image/jpeg": "jpg",
  "image/png": "png",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
};
export function mediaMimeType(value: string | null): string {
  const type = value?.split(";", 1)[0].trim().toLowerCase();
  const mimeType =
    type && Object.hasOwn(mimeAliases, type) ? mimeAliases[type] : undefined;
  if (!mimeType)
    throw new RequestError("Этот формат файла не поддерживается.", 415);
  return mimeType;
}
function mediaSignature(bytes: Buffer, mimeType: string): boolean {
  if (mimeType === fileMime) return bytes.length > 0;
  if (mimeType === "image/jpeg")
    return (
      bytes.length >= 12 &&
      bytes[0] === 255 &&
      bytes[1] === 216 &&
      bytes[2] === 255
    );
  if (mimeType === "image/png")
    return (
      bytes.length >= 24 &&
      bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
      bytes.subarray(12, 16).toString("ascii") === "IHDR"
    );
  if (mimeType === "audio/mp4")
    return (
      bytes.length >= 12 && bytes.subarray(4, 8).toString("ascii") === "ftyp"
    );
  if (mimeType === "audio/webm")
    return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mimeType === "audio/ogg")
    return bytes.subarray(0, 4).toString("ascii") === "OggS";
  if (mimeType === "audio/wav")
    return (
      bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
      bytes.subarray(8, 12).toString("ascii") === "WAVE"
    );
  if (mimeType === "audio/aac")
    return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
  return (
    bytes.subarray(0, 3).toString("ascii") === "ID3" ||
    (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  );
}
const publicAsset = ({
  id,
  mimeType,
  size,
  sha256,
  createdAt,
}: StoredObject): MediaAsset => ({ id, mimeType, size, sha256, createdAt });

/** Immutable account-owned files; metadata shares the backed-up notebook database. */
export class MediaAssets {
  private db: DatabaseSync;
  constructor(
    private directory: string,
    private userId: string,
  ) {
    if (!noteID.test(userId)) throw new Error("Invalid authenticated user ID.");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(resolve(directory, "notes.sqlite"));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,payload TEXT NOT NULL,updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audio_assets(id TEXT PRIMARY KEY,payload TEXT NOT NULL);`);
  }
  private get(id: string): StoredObject | null {
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес файла.");
    const row = this.db
      .prepare("SELECT payload FROM audio_assets WHERE id=?")
      .get(id) as { payload: string } | undefined;
    return row ? (JSON.parse(row.payload) as StoredObject) : null;
  }
  attachment(fileId: string, name: string) {
    const asset = this.get(fileId);
    if (
      !asset ||
      ![fileMime, "image/jpeg", "image/png"].includes(asset.mimeType)
    )
      throw new RequestError("Вложение не найдено.", 404);
    return {
      fileId,
      name,
      size: asset.size,
      ...(asset.mimeType !== fileMime && { photo: true }),
    };
  }
  async upload(id: string, request: Request): Promise<MediaAsset | Pending> {
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес файла.");
    const mimeType = mediaMimeType(request.headers.get("content-type"));
    const limit =
      mimeType === fileMime
        ? maxFileBytes
        : mimeType.startsWith("image/")
          ? maxImageBytes
          : maxAudioBytes;
    const tooLarge =
      mimeType === fileMime
        ? "Файл больше 16 МБ."
        : limit === maxImageBytes
          ? "Фотография больше 4 МБ."
          : "Запись больше 512 МБ. Она остаётся на устройстве.";
    const metadata = await storeObject(
      this.directory,
      this.userId,
      id,
      request,
      {
        mimeType,
        limit,
        tooLarge,
        valid: (bytes) => mediaSignature(bytes, mimeType),
        previous: this.get(id),
      },
    );
    if ("uploadId" in metadata) return metadata;
    this.db
      .prepare("INSERT OR IGNORE INTO audio_assets(id,payload) VALUES (?,?)")
      .run(id, JSON.stringify(metadata));
    const saved = this.get(id)!;
    if (
      saved.sha256 !== metadata.sha256 ||
      saved.mimeType !== mimeType ||
      saved.size !== metadata.size
    )
      throw new RequestError(
        "Этот файл уже сохранён с другим содержимым.",
        409,
      );
    return publicAsset(saved);
  }
  has(id: string, type: "audio" | "image" | "file") {
    const asset = this.get(id);
    return type === "file"
      ? asset?.mimeType === fileMime
      : (asset?.mimeType.startsWith(type + "/") ?? false);
  }
  async response(
    id: string,
    request: Request,
    name?: string,
  ): Promise<Response> {
    const asset = this.get(id);
    if (!asset) throw new RequestError("Файл не найден.", 404);
    return objectResponse(
      this.directory,
      this.userId,
      asset,
      request,
      asset.mimeType === fileMime
        ? asDownload(name ?? asset.id + ".bin")
        : `inline; filename="${asset.id}.${extensions[asset.mimeType]}"`,
    );
  }
  close() {
    this.db.close();
  }
}

const globals = globalThis as typeof globalThis & {
  doompileMedia?: Map<string, MediaAssets>;
};
export function media(userId: string): MediaAssets {
  if (!noteID.test(userId)) throw new Error("Invalid authenticated user ID.");
  const directory = resolve(dataDirectory(), "users", userId);
  const stores = (globals.doompileMedia ??= new Map());
  if (!stores.has(directory))
    stores.set(directory, new MediaAssets(directory, userId));
  return stores.get(directory)!;
}

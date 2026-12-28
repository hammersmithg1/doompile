import { createHash } from "node:crypto";
import { createReadStream, mkdirSync } from "node:fs";
import {
  link,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  type FileHandle,
} from "node:fs/promises";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import {
  S3Client,
  CreateBucketCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { dataDirectory } from "./identity";
import { RequestError } from "./http";
import { noteID } from "./notes";
import { parseByteRange, type ByteRange } from "./range";

import { fileMime, maxFileBytes, maxPhotoBytes } from "../../../../packages/editor/src/attachments";

export const maxAudioBytes = 512 * 1024 * 1024;
export const maxImageBytes = maxPhotoBytes;
export type MediaAsset = {
  id: string;
  mimeType: string;
  size: number;
  sha256: string;
  createdAt: string;
};
type StoredMedia = MediaAsset & {
  storage: "filesystem" | "s3";
  bucket: string | null;
};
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
  const mimeType = type && Object.hasOwn(mimeAliases, type) ? mimeAliases[type] : undefined;
  if (!mimeType)
    throw new RequestError("Этот формат файла не поддерживается.", 415);
  return mimeType;
}
function mediaSignature(bytes: Buffer, mimeType: string): boolean {
  // Generic files are opaque. They are never streamed inline as their
  // original type or interpreted by either the browser or the editor.
  if (mimeType === fileMime) return bytes.length > 0;
  if (mimeType === "image/jpeg") return bytes.length >= 12 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (mimeType === "image/png")
    return bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
      && bytes.subarray(12, 16).toString("ascii") === "IHDR";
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
function s3Client(): S3Client {
  if (
    !process.env.DOOMPILE_S3_ENDPOINT ||
    !process.env.DOOMPILE_S3_ACCESS_KEY ||
    !process.env.DOOMPILE_S3_SECRET_KEY
  )
    throw new RequestError(
      "Хранилище временно недоступно. Файл остаётся на устройстве.",
      503,
    );
  return new S3Client({
    endpoint: process.env.DOOMPILE_S3_ENDPOINT,
    region: process.env.DOOMPILE_S3_REGION || "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.DOOMPILE_S3_ACCESS_KEY,
      secretAccessKey: process.env.DOOMPILE_S3_SECRET_KEY,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}
const publicAsset = ({
  id,
  mimeType,
  size,
  sha256,
  createdAt,
}: StoredMedia): MediaAsset => ({ id, mimeType, size, sha256, createdAt });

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
  private get(id: string): StoredMedia | null {
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес файла.");
    const row = this.db
      .prepare("SELECT payload FROM audio_assets WHERE id=?")
      .get(id) as { payload: string } | undefined;
    return row ? (JSON.parse(row.payload) as StoredMedia) : null;
  }
  attachment(fileId: string, name: string) {
    const asset = this.get(fileId);
    if (!asset || ![fileMime, "image/jpeg", "image/png"].includes(asset.mimeType))
      throw new RequestError("Вложение не найдено.", 404);
    return { fileId, name, size: asset.size, ...(asset.mimeType !== fileMime && { photo: true }) };
  }
  async upload(id: string, request: Request): Promise<MediaAsset> {
    if (!noteID.test(id)) throw new RequestError("Некорректный адрес файла.");
    const mimeType = mediaMimeType(request.headers.get("content-type"));
    const limit = mimeType === fileMime ? maxFileBytes : mimeType.startsWith("image/") ? maxImageBytes : maxAudioBytes;
    const tooLarge = mimeType === fileMime ? "Файл больше 16 МБ." : limit === maxImageBytes ? "Фотография больше 4 МБ." : "Запись больше 512 МБ. Она остаётся на устройстве.";
    const declared = request.headers.get("content-length");
    if (
      declared !== null &&
      (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))
    )
      throw new RequestError("Некорректный размер файла.");
    if (declared !== null && Number(declared) > limit)
      throw new RequestError(
        tooLarge,
        413,
      );
    const reader = request.body?.getReader();
    if (!reader) throw new RequestError("Файл пуст.");
    let temporary: string;
    try {
      temporary = await mkdtemp(resolve(this.directory, ".audio-upload-"));
    } catch (error) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      throw error;
    }
    const path = resolve(temporary, "audio");
    let file: FileHandle | undefined;
    let size = 0,
      prefix = Buffer.alloc(0);
    const digest = createHash("sha256");
    try {
      file = await open(path, "wx", 0o600);
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) {
          await reader.cancel();
          throw new RequestError(
            tooLarge,
            413,
          );
        }
        if (prefix.length < 32)
          prefix = Buffer.concat([
            prefix,
            Buffer.from(value.subarray(0, 32 - prefix.length)),
          ]);
        digest.update(value);
        // FileHandle.write can make a partial write; writeFile drains this chunk.
        await file.writeFile(value);
      }
      if (!size) throw new RequestError("Файл пуст.");
      if (declared !== null && Number(declared) !== size)
        throw new RequestError("Файл получен не полностью.");
      if (!mediaSignature(prefix, mimeType))
        throw new RequestError("Файл не соответствует формату файла.", 415);
      await file.sync();
      await file.close();
      file = undefined;
      const sha256 = digest.digest("hex");
      const previous = this.get(id);
      if (
        previous &&
        (previous.sha256 !== sha256 ||
          previous.mimeType !== mimeType ||
          previous.size !== size)
      )
        throw new RequestError(
          "Этот файл уже сохранён с другим содержимым.",
          409,
        );
      const filesystem = previous
        ? previous.storage === "filesystem"
        : process.env.DOOMPILE_STORAGE === "filesystem" ||
          !process.env.DOOMPILE_S3_ENDPOINT;
      let bucket: string | null = previous?.bucket ?? null;
      if (filesystem) {
        const folder = resolve(this.directory, "media");
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const target = resolve(folder, sha256);
        try {
          await link(path, target);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          const storedHash = createHash("sha256");
          for await (const chunk of createReadStream(target))
            storedHash.update(chunk);
          if (storedHash.digest("hex") !== sha256) await rename(path, target);
        }
        const savedDirectory = await open(folder, "r");
        try {
          await savedDirectory.sync();
        } finally {
          await savedDirectory.close();
        }
        const parentDirectory = await open(this.directory, "r");
        try {
          await parentDirectory.sync();
        } finally {
          await parentDirectory.close();
        }
      } else {
        const prefix = process.env.DOOMPILE_S3_BUCKET_PREFIX || "doompile";
        if (!/^[a-z][a-z0-9-]{0,24}$/.test(prefix))
          throw new Error("Invalid object-storage bucket prefix.");
        bucket ??= `${prefix}-${this.userId}`;
        const client = s3Client();
        const body = createReadStream(path);
        try {
          try {
            await client.send(new CreateBucketCommand({ Bucket: bucket }));
          } catch (error) {
            if ((error as Error).name !== "BucketAlreadyOwnedByYou")
              throw error;
          }
          await client.send(
            new PutObjectCommand({
              Bucket: bucket,
              Key: sha256,
              Body: body,
              ContentLength: size,
              ContentType: mimeType,
            }),
          );
        } finally {
          body.destroy();
          client.destroy();
        }
      }
      const metadata: StoredMedia = previous ?? {
        id,
        mimeType,
        size,
        sha256,
        createdAt: new Date().toISOString(),
        storage: filesystem ? "filesystem" : "s3",
        bucket,
      };
      this.db
        .prepare("INSERT OR IGNORE INTO audio_assets(id,payload) VALUES (?,?)")
        .run(id, JSON.stringify(metadata));
      const saved = this.get(id)!;
      if (
        saved.sha256 !== sha256 ||
        saved.mimeType !== mimeType ||
        saved.size !== size
      )
        throw new RequestError(
          "Этот файл уже сохранён с другим содержимым.",
          409,
        );
      return publicAsset(saved);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      try {
        await file?.close();
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    }
  }
  async response(id: string, request: Request): Promise<Response> {
    const asset = this.get(id);
    if (!asset) throw new RequestError("Файл не найден.", 404);
    const etag = `"${asset.sha256}"`;
    const range =
      request.method === "HEAD" ||
      (request.headers.has("if-range") &&
        request.headers.get("if-range") !== etag)
        ? null
        : parseByteRange(request.headers.get("range"), asset.size);
    const headers = new Headers({
      "Content-Type": asset.mimeType,
      "Accept-Ranges": "bytes",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `${asset.mimeType === fileMime ? "attachment" : "inline"}; filename="${asset.id}.${extensions[asset.mimeType]}"`,
    });
    if (range === false) {
      headers.set("Content-Range", `bytes */${asset.size}`);
      return new Response(null, { status: 416, headers });
    }
    const selection: ByteRange = range || { start: 0, end: asset.size - 1 };
    headers.set("Content-Length", String(selection.end - selection.start + 1));
    if (range)
      headers.set(
        "Content-Range",
        `bytes ${selection.start}-${selection.end}/${asset.size}`,
      );
    if (request.method === "HEAD") return new Response(null, { headers });
    let body: ReadableStream;
    if (asset.storage === "filesystem") {
      const path = resolve(this.directory, "media", asset.sha256);
      const file = await stat(path).catch(() => {
        throw new RequestError("Файл временно недоступен.", 503);
      });
      if (file.size !== asset.size)
        throw new RequestError("Файл временно недоступен.", 503);
      body = Readable.toWeb(
        createReadStream(path, selection),
      ) as ReadableStream;
    } else {
      const client = s3Client();
      try {
        const result = await client.send(
          new GetObjectCommand({
            Bucket: asset.bucket!,
            Key: asset.sha256,
            ...(range
              ? { Range: `bytes=${selection.start}-${selection.end}` }
              : {}),
          }),
        );
        if (!result.Body)
          throw new RequestError("Файл временно недоступен.", 503);
        const source = result.Body.transformToWebStream().getReader();
        body = new ReadableStream({
          async pull(controller) {
            try {
              const { done, value } = await source.read();
              if (done) {
                client.destroy();
                controller.close();
              } else controller.enqueue(value);
            } catch (error) {
              client.destroy();
              controller.error(error);
            }
          },
          async cancel(reason) {
            try {
              await source.cancel(reason);
            } finally {
              client.destroy();
            }
          },
        });
      } catch (error) {
        client.destroy();
        throw error;
      }
    }
    return new Response(body, { status: range ? 206 : 200, headers });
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

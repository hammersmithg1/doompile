import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdir, mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import {
  accountBucket,
  copySource,
  objectTarget,
  storageClient,
} from "../../../../infra/s3-target.mjs";
import { RequestError } from "./http";
import { partRange, uploadPart, type Pending } from "./upload-parts";
import { parseByteRange } from "./range";

export type StoredObject = {
  id: string;
  size: number;
  mimeType: string;
  sha256: string;
  storage: "s3" | "filesystem";
  bucket: string | null;
  createdAt: string;
};

function s3Client() {
  try {
    return storageClient();
  } catch {
    throw new RequestError("Хранилище временно недоступно.", 503);
  }
}

async function syncDirectory(directory: string) {
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function localWrite(
  directory: string,
  chunks: AsyncIterable<Buffer>,
  hash: () => string,
) {
  const temporary = await mkdtemp(resolve(directory, ".upload-"));
  const path = resolve(temporary, "content");
  try {
    const file = await open(path, "wx", 0o600);
    try {
      for await (const chunk of chunks) await file.writeFile(chunk);
      await file.sync();
    } finally {
      await file.close();
    }
    const folder = resolve(directory, "media");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const target = resolve(folder, hash());
    try {
      await link(path, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const saved = createHash("sha256");
      for await (const chunk of createReadStream(target)) saved.update(chunk);
      if (saved.digest("hex") !== hash()) await rename(path, target);
    }
    await syncDirectory(folder);
    await syncDirectory(directory);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

// Bound memory to a few parts. Large uploads go to a random, private S3 key
// until the entire stream has been validated and its final digest is known.
async function s3Write(
  bucket: string,
  chunks: AsyncGenerator<Buffer>,
  hash: () => string,
  mimeType: string,
) {
  const client = s3Client();
  try {
    if (!process.env.DOOMPILE_S3_BUCKET) {
      try {
        await client.send(new CreateBucketCommand({ Bucket: bucket }));
      } catch (error) {
        if ((error as Error).name !== "BucketAlreadyOwnedByYou") throw error;
      }
    }
    const partSize = 5 * 1024 * 1024;
    const start: Buffer[] = [];
    let length = 0;
    while (length < partSize) {
      const next = await chunks.next();
      if (next.done) {
        const Body = Buffer.concat(start, length);
        await client.send(
          new PutObjectCommand({
            ...objectTarget(bucket, hash()),
            Body,
            ContentType: mimeType,
          }),
        );
        return;
      }
      start.push(next.value);
      length += next.value.length;
    }
    const incoming = objectTarget(
      bucket,
      randomBytes(32).toString("hex"),
      process.env.DOOMPILE_S3_BUCKET ? "incoming" : "live",
    );
    const Body = Readable.from(
      (async function* () {
        yield* start;
        start.length = 0;
        yield* chunks;
      })(),
      { objectMode: false },
    );
    try {
      await new Upload({
        client,
        params: { ...incoming, Body, ContentType: mimeType },
        queueSize: 1,
        partSize,
        leavePartsOnError: false,
      }).done();
      await client.send(
        new CopyObjectCommand({
          ...objectTarget(bucket, hash()),
          CopySource: copySource(incoming),
        }),
      );
    } finally {
      Body.destroy();
      await client.send(new DeleteObjectCommand(incoming));
    }
  } finally {
    client.destroy();
  }
}

export async function storeObject(
  directory: string,
  userId: string,
  id: string,
  request: Request,
  {
    mimeType,
    limit,
    tooLarge,
    valid,
    previous,
  }: {
    mimeType: string;
    limit: number;
    tooLarge: string;
    valid?: (prefix: Buffer) => boolean;
    previous?: StoredObject | null;
  },
): Promise<StoredObject | Pending> {
  const declared = request.headers.get("content-length");
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || !Number.isSafeInteger(Number(declared)))
  )
    throw new RequestError("Некорректный размер файла.");
  if (Number(declared) > limit) throw new RequestError(tooLarge, 413);
  const filesystem = previous
    ? previous.storage === "filesystem"
    : process.env.DOOMPILE_STORAGE === "filesystem" ||
      (!process.env.DOOMPILE_S3_ENDPOINT &&
        !process.env.DOOMPILE_S3_BUCKET &&
        process.env.DOOMPILE_STORAGE !== "s3");
  const bucket = filesystem ? null : accountBucket(userId);
  const verify = (size: number, prefix: Buffer, sha256: string) => {
    if (!size && valid) throw new RequestError("Файл пуст.");
    if (valid && !valid(prefix))
      throw new RequestError("Файл не соответствует формату файла.", 415);
    if (
      previous &&
      (previous.sha256 !== sha256 ||
        previous.size !== size ||
        previous.mimeType !== mimeType)
    )
      throw new RequestError(
        "Этот файл уже сохранён с другим содержимым.",
        409,
      );
  };
  const saved = (size: number, sha256: string): StoredObject =>
    previous ?? {
      id,
      size,
      mimeType,
      sha256,
      createdAt: new Date().toISOString(),
      storage: filesystem ? "filesystem" : "s3",
      bucket,
    };
  if (request.method === "POST") {
    const range = partRange(request, limit, tooLarge);
    // Older and local servers accept a single PUT. Never treat a partial
    // request as a standalone file, even if a client retries out of order.
    if (!bucket || !process.env.DOOMPILE_S3_BUCKET)
      throw new RequestError("Загрузи файл целиком.", 405);
    const client = s3Client();
    try {
      const part = await uploadPart(
        client,
        bucket,
        id,
        request,
        range,
        mimeType,
        !!valid,
        verify,
      );
      return "uploadId" in part ? part : saved(part.size, part.sha256);
    } finally {
      client.destroy();
    }
  }
  if (
    request.headers.has("content-range") ||
    request.headers.has("X-Doompile-Upload-ID")
  )
    throw new RequestError("Неполный файл.");
  const reader = request.body?.getReader();
  if (!reader && (valid || declared === null))
    throw new RequestError("Файл пуст.");
  let size = 0,
    sha256 = "";
  async function* checked() {
    const digest = createHash("sha256");
    let prefix = Buffer.alloc(0);
    while (reader) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value.byteLength) continue;
      size += value.byteLength;
      if (size > limit) throw new RequestError(tooLarge, 413);
      if (prefix.length < 32)
        prefix = Buffer.concat([prefix, value.subarray(0, 32 - prefix.length)]);
      digest.update(value);
      yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    if (declared !== null && Number(declared) !== size)
      throw new RequestError("Файл получен не полностью.");
    sha256 = digest.digest("hex");
    verify(size, prefix, sha256);
  }
  try {
    if (bucket) await s3Write(bucket, checked(), () => sha256, mimeType);
    else await localWrite(directory, checked(), () => sha256);
    return saved(size, sha256);
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

export function asDownload(name: string) {
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return "attachment; filename=\"download\"; filename*=UTF-8''" + encoded;
}

export async function objectResponse(
  directory: string,
  userId: string,
  asset: StoredObject,
  request: Request,
  disposition: string,
): Promise<Response> {
  if (
    !/^[a-f0-9]{64}$/.test(asset.sha256) ||
    (asset.storage === "s3" && asset.bucket !== accountBucket(userId))
  )
    throw new RequestError("Файл недоступен.", 503);
  const etag = '"' + asset.sha256 + '"';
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
    "Content-Disposition": disposition,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, no-store",
  });
  if (range === false) {
    headers.set("Content-Range", "bytes */" + asset.size);
    return new Response(null, { status: 416, headers });
  }
  const selection = range || { start: 0, end: asset.size - 1 };
  const expected = selection.end - selection.start + 1;
  headers.set("Content-Length", String(expected));
  if (range)
    headers.set(
      "Content-Range",
      "bytes " + selection.start + "-" + selection.end + "/" + asset.size,
    );
  if (request.method === "HEAD" || !expected)
    return new Response(null, { headers });
  let body: ReadableStream;
  if (asset.storage === "filesystem") {
    const path = resolve(directory, "media", asset.sha256);
    const file = await stat(path).catch(() => null);
    if (!file || file.size !== asset.size)
      throw new RequestError("Файл временно недоступен.", 503);
    body = Readable.toWeb(createReadStream(path, selection)) as ReadableStream;
  } else {
    const client = s3Client();
    try {
      const result = await client.send(
        new GetObjectCommand({
          ...objectTarget(asset.bucket!, asset.sha256),
          ...(range ? { Range: "bytes=" + range.start + "-" + range.end } : {}),
        }),
      );
      if (!result.Body || result.ContentLength !== expected)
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
    } catch {
      client.destroy();
      throw new RequestError("Файл временно недоступен.", 503);
    }
  }
  return new Response(body, { status: range ? 206 : 200, headers });
}

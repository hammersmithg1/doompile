import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListPartsCommand,
  UploadPartCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { copySource, objectTarget } from "../../../../infra/s3-target.mjs";
import { RequestError } from "./http";

// Keep every HTTP request below the ingress limit. S3 owns the pending
// parts, so neither the app server's disk nor a particular worker is needed.
const partSize = 8 * 1024 * 1024;
export type Pending = { uploadId: string; received: number };
const invalid = () =>
  new RequestError("Проверь размер и порядок частей файла.", 400);

export function partRange(request: Request, limit: number, tooLarge: string) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
    request.headers.get("content-range") ?? "",
  );
  if (!match) throw invalid();
  const [start, end, total] = match.slice(1).map(Number);
  if (total > limit) throw new RequestError(tooLarge, 413);
  const length = end - start + 1;
  if (
    ![start, end, total].every(Number.isSafeInteger) ||
    start % partSize !== 0 ||
    total <= partSize ||
    start >= total ||
    end !== Math.min(start + partSize, total) - 1 ||
    (request.headers.has("content-length") &&
      Number(request.headers.get("content-length")) !== length)
  )
    throw invalid();
  const continuation = request.headers.get("X-Doompile-Upload-ID");
  if (
    start
      ? !continuation ||
        !/^[0-9a-f]{32}\.[a-zA-Z0-9_-]{1,2048}$/.test(continuation)
      : continuation !== null
  )
    throw invalid();
  return { start, length, total, continuation };
}

async function partBytes(request: Request, length: number) {
  const reader = request.body?.getReader();
  if (!reader) throw invalid();
  const body = Buffer.allocUnsafe(length);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > length) throw invalid();
      body.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== length) throw invalid();
    return body;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function uploadPart(
  client: S3Client,
  bucket: string,
  id: string,
  request: Request,
  range: ReturnType<typeof partRange>,
  mimeType: string,
  media: boolean,
  verify: (size: number, prefix: Buffer, sha256: string) => void,
): Promise<Pending | { size: number; sha256: string }> {
  const { start, total, length, continuation } = range;
  const [nonce, encoded] = continuation?.split(".") ?? [
    randomBytes(16).toString("hex"),
  ];
  const key = createHash("sha256")
    .update(
      JSON.stringify([
        nonce,
        id,
        media,
        mimeType,
        total,
        request.headers.get("X-Doompile-Filename"),
        request.headers.get("X-Doompile-Folder"),
      ]),
    )
    .digest("hex");
  // An S3 upload ID is only valid for its original bucket + object. The
  // account, resource, name, folder and declared size cannot change mid-stream.
  const target = objectTarget(bucket, key, "incoming");
  const part = start / partSize + 1;
  const body = await partBytes(request, length);
  const UploadId = encoded
    ? Buffer.from(encoded, "base64url").toString("utf8")
    : (
        await client.send(
          new CreateMultipartUploadCommand({
            ...target,
            ContentType: mimeType,
          }),
        )
      ).UploadId;
  if (!UploadId) throw invalid();
  const pending = { ...target, UploadId };
  let completed = false;
  try {
    await client.send(
      new UploadPartCommand({ ...pending, PartNumber: part, Body: body }),
    );
    if (start + length < total) {
      return {
        uploadId: nonce + "." + Buffer.from(UploadId).toString("base64url"),
        received: start + length,
      };
    }
    // A sequence can only complete when every preceding part is present.
    // Ask storage for the actual ETags instead of accepting them from clients.
    const { Parts, IsTruncated } = await client.send(
      new ListPartsCommand(pending),
    );
    if (
      IsTruncated ||
      Parts?.length !== part ||
      Parts.some(
        (p, i) =>
          !p.ETag ||
          p.PartNumber !== i + 1 ||
          p.Size !== (i === part - 1 ? length : partSize),
      )
    )
      throw invalid();
    await client.send(
      new CompleteMultipartUploadCommand({
        ...pending,
        MultipartUpload: {
          Parts: Parts.map(({ ETag, PartNumber }) => ({ ETag, PartNumber })),
        },
      }),
    );
    completed = true;
    const { Body, ETag } = await client.send(new GetObjectCommand(target));
    if (!(Body instanceof Readable) || !ETag) throw invalid();
    const digest = createHash("sha256");
    let size = 0,
      prefix = Buffer.alloc(0);
    for await (const chunk of Body) {
      size += chunk.length;
      if (size > total) throw invalid();
      if (prefix.length < 32)
        prefix = Buffer.concat([prefix, chunk.subarray(0, 32 - prefix.length)]);
      digest.update(chunk);
    }
    const sha256 = digest.digest("hex");
    if (size !== total) throw invalid();
    verify(size, prefix, sha256);
    await client.send(
      new CopyObjectCommand({
        ...objectTarget(bucket, sha256),
        CopySource: copySource(target),
        CopySourceIfMatch: ETag,
      }),
    );
    return { size, sha256 };
  } catch (error) {
    if (!completed)
      await client
        .send(new AbortMultipartUploadCommand(pending))
        .catch(() => {});
    if ((error as Error).name === "NoSuchUpload")
      throw new RequestError("Начни загрузку заново.", 409);
    throw error;
  } finally {
    if (completed) await client.send(new DeleteObjectCommand(target));
  }
}

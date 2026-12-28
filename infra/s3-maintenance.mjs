import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AbortMultipartUploadCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListMultipartUploadsCommand,
} from "@aws-sdk/client-s3";
import { copySource, objectTarget } from "./s3-target.mjs";

export async function* listObjects(client, bucket, prefix = "") {
  let token;
  do {
    const page = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: token,
      }),
    );
    for (const object of page.Contents ?? []) {
      if (
        !object.Key?.startsWith(prefix) ||
        !Number.isSafeInteger(object.Size) ||
        object.Size < 0
      )
        throw new Error("Invalid S3 object listing.");
      yield {
        key: object.Key.slice(prefix.length),
        size: object.Size,
        etag: object.ETag,
        modified: object.LastModified,
      };
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    if (page.IsTruncated && !token) throw new Error("Incomplete S3 listing.");
  } while (token);
}

// A terminated worker or a client disappearing between requests may leave
// an open multipart upload. Only sweep temporary keys owned by this instance.
// Neither live objects nor backup content can match this exact namespace.
export async function expireIncoming(client) {
  const Bucket = process.env.DOOMPILE_S3_BUCKET;
  const prefix = process.env.DOOMPILE_S3_BUCKET_PREFIX || "doompile";
  if (!Bucket || !/^[a-z][a-z0-9-]{0,24}$/.test(prefix))
    throw new Error("Missing storage prefix.");
  const Prefix = prefix + "/incoming/";
  const temporary =
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-f0-9]{64}$/;
  const cutoff = Date.now() - 48 * 60 * 60 * 1000;
  let KeyMarker, UploadIdMarker;
  do {
    const page = await client.send(
      new ListMultipartUploadsCommand({
        Bucket,
        Prefix,
        KeyMarker,
        UploadIdMarker,
      }),
    );
    for (const { Key, UploadId, Initiated } of page.Uploads ?? []) {
      if (
        Key?.startsWith(Prefix) &&
        temporary.test(Key.slice(Prefix.length)) &&
        UploadId &&
        Initiated?.getTime() < cutoff
      )
        await client.send(
          new AbortMultipartUploadCommand({ Bucket, Key, UploadId }),
        );
    }
    if (!page.IsTruncated) break;
    if (
      !page.NextKeyMarker ||
      (page.NextKeyMarker === KeyMarker &&
        page.NextUploadIdMarker === UploadIdMarker)
    )
      throw new Error("Incomplete multipart listing.");
    KeyMarker = page.NextKeyMarker;
    UploadIdMarker = page.NextUploadIdMarker;
  } while (true);
  for await (const { key, modified, etag } of listObjects(
    client,
    Bucket,
    Prefix,
  )) {
    if (temporary.test(key) && modified?.getTime() < cutoff && etag)
      await client.send(
        new DeleteObjectCommand({ Bucket, Key: Prefix + key, IfMatch: etag }),
      );
  }
}

export async function verifyBytes(body, key, size) {
  const digest = createHash("sha256");
  let length = 0;
  for await (const chunk of body) {
    length += chunk.length;
    digest.update(chunk);
  }
  if (length !== size || digest.digest("hex") !== key)
    throw new Error("S3 object checksum or length mismatch.");
}

export async function verifyObject(client, target, key, size) {
  const { Body } = await client.send(new GetObjectCommand(target));
  await verifyBytes(Body, key, size);
}

export async function exists(client, target, size) {
  try {
    const { ContentLength } = await client.send(new HeadObjectCommand(target));
    if (ContentLength !== size)
      throw new Error("Stored object length mismatch.");
    return true;
  } catch (error) {
    if (error.$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
}

// A snapshot pins immutable content under a separate namespace. No user file
// bytes are staged in the application container or in the local backup.
export async function archiveAccount(client, bucket) {
  const { Bucket, Key } = objectTarget(bucket, "0".repeat(64));
  const result = [];
  for await (const { key, size } of listObjects(
    client,
    Bucket,
    Key.slice(0, -64),
  )) {
    const backup = objectTarget(bucket, key, "backup");
    if (!(await exists(client, backup, size))) {
      await client.send(
        new CopyObjectCommand({
          ...backup,
          CopySource: copySource(objectTarget(bucket, key)),
        }),
      );
    }
    result.push({ bucket, key, size });
  }
  return result;
}

export async function readManifest(directory) {
  let text;
  try {
    text = await readFile(join(directory, "managed.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  const manifest = JSON.parse(text);
  if (
    !process.env.DOOMPILE_S3_BUCKET ||
    manifest.version !== 1 ||
    manifest.bucket !== process.env.DOOMPILE_S3_BUCKET ||
    !Array.isArray(manifest.objects)
  )
    throw new Error("Expected the configured managed backup bucket.");
  const objects = new Map();
  for (const item of manifest.objects) {
    const { bucket, key, size } = item;
    objectTarget(bucket, key, "backup");
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      objects.has(bucket + "/" + key)
    )
      throw new Error("Invalid S3 backup entry.");
    objects.set(bucket + "/" + key, item);
  }
  return objects;
}

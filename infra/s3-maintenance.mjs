import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CopyObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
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
      };
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
    if (page.IsTruncated && !token) throw new Error("Incomplete S3 listing.");
  } while (token);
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

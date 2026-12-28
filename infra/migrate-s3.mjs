// Run inside the selected image on the private Compose network. No object
// bodies, file names or credentials go into the release log. The caller keeps
// the readback evidence in memory between the online and quiesced passes.
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { stdin } from "node:process";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { accountBucket, objectTarget, storageClient } from "./s3-target.mjs";
import { listObjects, verifyObject } from "./s3-maintenance.mjs";

const env = process.env;
const prefix = env.DOOMPILE_S3_BUCKET_PREFIX;
const physical = env.DOOMPILE_S3_BUCKET;
const reverse = process.argv[2] === "--to-local";
const retire = process.argv[2] === "--retire-local-copies";
if (
  !physical ||
  !prefix ||
  process.argv.length > 3 ||
  (process.argv[2] && !reverse && !retire)
)
  throw new Error("Missing migration configuration.");
const managed = storageClient();
const local = storageClient({
  DOOMPILE_S3_ENDPOINT: env.DOOMPILE_LOCAL_S3_ENDPOINT,
  DOOMPILE_S3_ACCESS_KEY: env.DOOMPILE_LOCAL_S3_ACCESS_KEY,
  DOOMPILE_S3_SECRET_KEY: env.DOOMPILE_LOCAL_S3_SECRET_KEY,
});
const source = reverse ? managed : local;
const target = reverse ? local : managed;

async function inventory() {
  const localBuckets = new Set(
    (await local.send(new ListBucketsCommand({}))).Buckets.map(
      (item) => item.Name,
    ),
  );
  const remoteObjects = new Map();
  for await (const item of listObjects(managed, physical, prefix + "/live/")) {
    const [owner, key, ...rest] = item.key.split("/");
    const bucket = accountBucket(owner);
    if (rest.length) throw new Error("Unexpected managed S3 path.");
    objectTarget(bucket, key);
    remoteObjects.set(bucket + "/" + key, { ...item, bucket, key });
  }
  const localObjects = new Map();
  for (const bucket of localBuckets) {
    if (!bucket.startsWith(prefix + "-")) continue;
    for await (const item of listObjects(local, bucket)) {
      objectTarget(bucket, item.key);
      localObjects.set(bucket + "/" + item.key, { ...item, bucket });
    }
  }
  return { localObjects, remoteObjects, localBuckets };
}

async function copy(from, to, key, size) {
  const { Body, ContentType } = await source.send(new GetObjectCommand(from));
  const chunks = async function* () {
    let length = 0;
    const digest = createHash("sha256");
    for await (const chunk of Body) {
      length += chunk.length;
      digest.update(chunk);
      yield chunk;
    }
    if (length !== size || digest.digest("hex") !== key)
      throw new Error("Source verification failed.");
  };
  const stream = Readable.from(chunks(), { objectMode: false });
  try {
    await new Upload({
      client: target,
      params: {
        ...to,
        Body: stream,
        ContentLength: size,
        ContentType: ContentType || "application/octet-stream",
      },
      queueSize: 2,
      leavePartsOnError: false,
    }).done();
  } finally {
    stream.destroy();
    Body.destroy();
  }
}

try {
  let input = "";
  for await (const chunk of stdin) input += chunk;
  const previous = new Map(JSON.parse(input || "[]"));
  const { localObjects, remoteObjects, localBuckets } = await inventory();
  const incoming = reverse ? remoteObjects : localObjects;
  const existing = reverse ? localObjects : remoteObjects;
  const verified = [];
  for (const [name, { bucket, key, size, etag }] of incoming) {
    const old = previous.get(name);
    const saved = existing.get(name);
    if (retire) {
      // Input is the just-verified managed backup inventory. Validate the
      // entire local namespace before retiring even one redundant copy.
      if (!etag || !saved?.etag || old?.size !== size || saved.size !== size)
        throw new Error("Unconfirmed local object.");
      await verifyObject(local, { Bucket: bucket, Key: key }, key, size);
      await verifyObject(managed, objectTarget(bucket, key), key, size);
      await verifyObject(
        managed,
        objectTarget(bucket, key, "backup"),
        key,
        size,
      );
      verified.push([name, { size, from: etag, to: saved.etag }]);
      continue;
    }
    if (
      old &&
      etag &&
      saved?.etag &&
      old.from === etag &&
      old.to === saved.etag &&
      old.size === size &&
      size === saved.size
    ) {
      verified.push([name, old]);
      continue;
    }
    const a = { Bucket: bucket, Key: key },
      b = objectTarget(bucket, key);
    const from = reverse ? b : a,
      to = reverse ? a : b;
    if (reverse && !localBuckets.has(bucket)) {
      await local.send(new CreateBucketCommand({ Bucket: bucket }));
      localBuckets.add(bucket);
    }
    if (!saved) await copy(from, to, key, size);
    const before = (await target.send(new HeadObjectCommand(to))).ETag;
    await verifyObject(target, to, key, size);
    verified.push([name, { size, from: etag, to: before }]);
  }
  if (retire) {
    for (const [name, evidence] of verified) {
      const { bucket, key } = localObjects.get(name);
      await local.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
          IfMatch: evidence.from,
        }),
      );
    }
    if ((await inventory()).localObjects.size)
      throw new Error("Local objects remain.");
  } else if ([...previous.keys()].some((key) => !incoming.has(key)))
    throw new Error("Source objects disappeared.");
  process.stdout.write(JSON.stringify(verified));
} catch {
  console.error("Could not verify the object storage migration.");
  process.exitCode = 1;
} finally {
  managed.destroy();
  local.destroy();
}

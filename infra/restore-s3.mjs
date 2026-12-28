import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { CreateBucketCommand, CopyObjectCommand } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { copySource, objectTarget, storageClient } from "./s3-target.mjs";
import { readManifest, verifyBytes, verifyObject } from "./s3-maintenance.mjs";

const source = process.argv[2];
if (!source?.startsWith("/"))
  throw new Error("Supply the absolute backup/s3 directory.");
const s3 = storageClient();
try {
  const manifest = await readManifest(source);
  if (manifest) {
    if ((await readdir(source)).length !== 1)
      throw new Error("Unexpected mixed backup.");
    for (const { bucket, key, size } of manifest.values()) {
      const backup = objectTarget(bucket, key, "backup");
      const live = objectTarget(bucket, key);
      await verifyObject(s3, backup, key, size);
      await s3.send(
        new CopyObjectCommand({ ...live, CopySource: copySource(backup) }),
      );
      await verifyObject(s3, live, key, size);
    }
  } else {
    for (const bucket of await readdir(source)) {
      if (!/^[a-z][a-z0-9-]{0,24}-[a-f0-9-]{36}$/.test(bucket))
        throw new Error("Invalid backup bucket.");
      if (!process.env.DOOMPILE_S3_BUCKET) {
        try {
          await s3.send(new CreateBucketCommand({ Bucket: bucket }));
        } catch (error) {
          if (error.name !== "BucketAlreadyOwnedByYou") throw error;
        }
      }
      for (const key of await readdir(resolve(source, bucket))) {
        if (!/^[a-f0-9]{64}$/.test(key))
          throw new Error("Invalid backup object key.");
        const path = resolve(source, bucket, key);
        const size = (await stat(path)).size;
        const live = process.env.DOOMPILE_S3_BUCKET
          ? objectTarget(bucket, key)
          : { Bucket: bucket, Key: key };
        await verifyBytes(createReadStream(path), key, size);
        await new Upload({
          client: s3,
          params: {
            ...live,
            Body: createReadStream(path),
            ContentLength: size,
            ContentType: "application/octet-stream",
          },
          queueSize: 2,
          leavePartsOnError: false,
        }).done();
        await verifyObject(s3, live, key, size);
      }
    }
  }
} finally {
  s3.destroy();
}
console.log("S3 restore complete.");

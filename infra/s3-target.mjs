import { S3Client } from "@aws-sdk/client-s3";

export function storageClient(env = process.env) {
  const {
    DOOMPILE_S3_ENDPOINT: endpoint,
    DOOMPILE_S3_ACCESS_KEY: accessKeyId,
    DOOMPILE_S3_SECRET_KEY: secretAccessKey,
    DOOMPILE_S3_REGION: region,
  } = env;
  if (!endpoint || !accessKeyId || !secretAccessKey)
    throw new Error("Missing S3 configuration.");
  const url = new URL(endpoint);
  if (
    env.DOOMPILE_S3_BUCKET &&
    url.protocol !== "https:" &&
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )
    throw new Error("External storage requires HTTPS.");
  return new S3Client({
    endpoint,
    region: region || "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

/** Existing databases refer to logical, per-account buckets. A managed S3
 * service uses one pre-provisioned private bucket with isolated namespaces. */
export function accountBucket(owner, env = process.env) {
  const prefix = env.DOOMPILE_S3_BUCKET_PREFIX || "doompile";
  if (
    !/^[a-z][a-z0-9-]{0,24}$/.test(prefix) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner)
  )
    throw new Error("Invalid storage namespace.");
  return prefix + "-" + owner;
}

export function objectTarget(bucket, key, area = "live", env = process.env) {
  const owner = bucket.slice(-36);
  if (
    bucket !== accountBucket(owner, env) ||
    !["live", "backup", "incoming"].includes(area) ||
    !/^[a-f0-9]{64}$/.test(key)
  )
    throw new Error("Invalid storage key.");
  const physical = env.DOOMPILE_S3_BUCKET;
  if (!physical) {
    if (area !== "live") throw new Error("Missing managed S3 bucket.");
    return { Bucket: bucket, Key: key };
  }
  if (
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(physical) ||
    physical.includes("..")
  )
    throw new Error("Invalid managed S3 bucket.");
  return {
    Bucket: physical,
    Key:
      (env.DOOMPILE_S3_BUCKET_PREFIX || "doompile") +
      "/" +
      area +
      "/" +
      owner +
      "/" +
      key,
  };
}

export function copySource(target) {
  return target.Bucket + "/" + target.Key;
}

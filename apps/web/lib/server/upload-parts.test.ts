import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { testEnvironment } from "./test-accounts";
import { files } from "./files";
import { media } from "./media";
import * as drive from "../../app/api/v2/files/[id]/route";
import * as recordings from "../../app/api/v2/media/[id]/route";
import { multipartFixture } from "../../test/fixture-s3";
import { expireIncoming } from "../../../../infra/s3-maintenance.mjs";
import { uploadBlob } from "../../../../packages/app/src/upload-blob";

const partBytes = 8 * 1024 * 1024;
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const url = "https://doompile.example.test/api/v2/files/";
const auth = (token: string) => ({
  Authorization: "Bearer " + token,
  "X-Doompile-Filename": "trip.txt",
  "Content-Type": "application/octet-stream",
});

test("incomplete multipart objects stay hidden, owner-bound and independently retriable", async () => {
  const fixture = testEnvironment();
  const a = fixture.account("parts-a"),
    b = fixture.account("parts-b");
  const storage = await multipartFixture();
  const id = randomUUID();
  const first = Buffer.alloc(partBytes, 65);
  const post = (
    body: Buffer,
    range: string,
    uploadId?: string,
    user = a,
    target = id,
  ) =>
    drive.POST(
      new Request(url + target, {
        method: "POST",
        body: new Uint8Array(body),
        headers: {
          ...auth(user.token),
          "Content-Range": range,
          ...(uploadId && { "X-Doompile-Upload-ID": uploadId }),
        },
      }),
      context(target),
    );
  try {
    const total = partBytes + 1;
    const initial = "bytes 0-" + (partBytes - 1) + "/" + total;
    const remaining = "bytes " + partBytes + "-" + partBytes + "/" + total;
    assert.equal((await post(Buffer.of(0), "bytes 0-0/999999999")).status, 413);
    assert.equal((await post(Buffer.of(0), remaining)).status, 400);
    assert.equal((await post(Buffer.of(0), initial)).status, 400);
    assert.equal(storage.transfers.size, 0);
    const started = await post(first, initial);
    assert.equal(started.status, 202);
    const { uploadId, received } = await started.json();
    assert.equal(received, partBytes);
    assert.equal(storage.transfers.size, 1);
    assert.deepEqual(files(a.user.id).list(), []);
    assert.equal(
      (await post(Buffer.of(2), remaining, uploadId, b)).status,
      409,
    );
    assert.equal(
      (await post(Buffer.of(2), remaining, uploadId, a, randomUUID())).status,
      409,
    );
    const last = await post(Buffer.of(9), remaining, uploadId);
    assert.equal(last.status, 200);
    assert.equal((await last.json()).item.size, total);
    assert.equal(storage.transfers.size, 0);
    assert.equal(storage.stored.size, 1);
    const sha = createHash("sha256")
      .update(first)
      .update(Buffer.of(9))
      .digest("hex");
    assert.ok(
      storage.stored.has(
        "/preview-store/preview/live/" + a.user.id + "/" + sha,
      ),
    );
    const retry = await (await post(first, initial)).json();
    assert.equal(
      (await post(Buffer.of(8), remaining, retry.uploadId)).status,
      409,
    );
    assert.equal(storage.transfers.size, 0);
    assert.equal(storage.stored.size, 1);
    const read = await drive.GET(
      new Request(url + id, { headers: auth(a.token) }),
      context(id),
    );
    const result = await read.arrayBuffer();
    assert.equal(
      createHash("sha256").update(new Uint8Array(result)).digest("hex"),
      sha,
    );
    const early = await (
      await post(first, initial.replace("/" + total, "/" + (2 * partBytes + 1)))
    ).json();
    const skipped = await post(
      Buffer.of(0),
      "bytes 16777216-16777216/16777217",
      early.uploadId,
    );
    assert.equal(skipped.status, 400);
    assert.equal(storage.transfers.size, 0);
    assert.equal(files(a.user.id).list().length, 1);
  } finally {
    storage.close();
    files(a.user.id).close();
    files(b.user.id).close();
    fixture.cleanup();
  }
});

test("the browser sends ordered parts for recordings and waits for content validation", async () => {
  const fixture = testEnvironment(),
    account = fixture.account("recorder");
  const storage = await multipartFixture();
  const original = globalThis.fetch;
  try {
    let count = 0;
    globalThis.fetch = async (input, init) => {
      count++;
      const request = new Request(input, init);
      return recordings.POST(request, context(request.url.split("/").pop()!));
    };
    const send = (signature: string) =>
      uploadBlob(
        url + randomUUID(),
        {
          ...auth(account.token),
          "Content-Type": "audio/mp4",
        },
        new Blob([signature, new Uint8Array(partBytes)]),
        20_000,
      );
    assert.equal((await send("missing data")).status, 415);
    assert.equal(storage.stored.size, 0);
    assert.equal((await send("....ftyp....")).status, 200);
    assert.equal(storage.stored.size, 1);
    assert.equal(count, 4);
    globalThis.fetch = async () =>
      Response.json({ received: 7, uploadId: "invalid" }, { status: 202 });
    await assert.rejects(send("....ftyp...."), /не подтвердил/);
    let fallback = 0;
    globalThis.fetch = async (_, init) => {
      if (init?.method === "POST") return new Response(null, { status: 405 });
      fallback++;
      assert.equal((init!.body as Blob).size, partBytes + 12);
      return Response.json({});
    };
    assert.equal((await send("....ftyp....")).status, 200);
    assert.equal(fallback, 1);
  } finally {
    globalThis.fetch = original;
    storage.close();
    media(account.user.id).close();
    fixture.cleanup();
  }
});

test("temporary upload cleanup excludes active transfers and other storage namespaces", async () => {
  const fixture = await multipartFixture();
  const key = "preview/incoming/" + randomUUID() + "/" + "f".repeat(64);
  const old = new Date(Date.now() - 3 * 86400000);
  const completed = [
    { Key: key, Size: 8, ETag: '"etag"', LastModified: old },
    {
      Key: key.replace(/f$/, "a"),
      Size: 8,
      ETag: '"new"',
      LastModified: new Date(),
    },
    {
      Key: key.replace(/f$/, ".tmp"),
      Size: 8,
      ETag: '"unknown"',
      LastModified: old,
    },
  ];
  const uploads = [
    { Key: key, UploadId: "expired", Initiated: old },
    { Key: key, UploadId: "current", Initiated: new Date() },
    { Key: key.replace("incoming", "live"), UploadId: "other", Initiated: old },
  ];
  const changes: string[] = [];
  try {
    await expireIncoming({
      send: async (command: { input: Record<string, string> }) => {
        const { Bucket, Prefix, Key, UploadId, IfMatch } = command.input;
        assert.equal(Bucket, "preview-store");
        if (Prefix) {
          assert.equal(Prefix, "preview/incoming/");
          return { Uploads: uploads, Contents: completed };
        }
        assert.equal(Key, key);
        changes.push(UploadId ?? IfMatch);
      },
    });
    assert.deepEqual(changes, ["expired", '"etag"']);
  } finally {
    fixture.close();
  }
});

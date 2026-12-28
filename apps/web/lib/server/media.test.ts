import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { createServer } from "node:http";
import { readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testEnvironment } from "./test-accounts";
import { media, maxAudioBytes } from "./media";
import { GET, HEAD, PUT } from "../../app/api/v2/media/[id]/route";

const origin = "https://notes.example.test";
const audio = (tail = "audio") =>
  Buffer.concat([
    Buffer.from([0, 0, 0, 20]),
    Buffer.from("ftypM4A "),
    Buffer.from(tail),
  ]);
const context = (id: string) => ({ params: Promise.resolve({ id }) });
function request(
  token: string,
  id: string,
  method = "GET",
  bytes?: Buffer,
  headers?: Record<string, string>,
) {
  return new Request(`${origin}/api/v2/media/${id}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(bytes ? { "Content-Type": "audio/mp4" } : {}),
      ...headers,
    },
    ...(bytes ? { body: new Uint8Array(bytes) } : {}),
  });
}

test("audio is account-isolated, immutable across retries and playable with exact byte ranges", async () => {
  const fixture = testEnvironment(),
    alice = fixture.account("audio-alice"),
    bob = fixture.account("audio-bob"),
    id = randomUUID(),
    bytes = audio();
  try {
    assert.equal(
      (
        await PUT(
          new Request(`${origin}/api/v2/media/${id}`, {
            method: "PUT",
            body: bytes,
          }),
          context(id),
        )
      ).status,
      401,
    );
    const saved = await PUT(
      request(alice.token, id, "PUT", bytes),
      context(id),
    );
    assert.equal(saved.status, 200);
    const first = (await saved.json()).asset;
    assert.equal(
      first.sha256,
      createHash("sha256").update(bytes).digest("hex"),
    );
    assert.equal(first.size, bytes.length);
    assert.deepEqual(
      (
        await (
          await PUT(request(alice.token, id, "PUT", bytes), context(id))
        ).json()
      ).asset,
      first,
    );
    const path = join(
      fixture.directory,
      "users",
      alice.user.id,
      "media",
      first.sha256,
    );
    await writeFile(path, Buffer.alloc(bytes.length));
    assert.deepEqual(
      (
        await (
          await PUT(request(alice.token, id, "PUT", bytes), context(id))
        ).json()
      ).asset,
      first,
      "a retry repairs corrupted bytes before acknowledging durability",
    );
    await unlink(path);
    assert.equal(
      (await PUT(request(alice.token, id, "PUT", bytes), context(id))).status,
      200,
    );
    assert.equal(
      (await PUT(request(alice.token, id, "PUT", audio("other")), context(id)))
        .status,
      409,
    );
    assert.equal((await GET(request(bob.token, id), context(id))).status, 404);
    const wrongAccount = request(alice.token, id);
    wrongAccount.headers.set("X-Doompile-User-ID", bob.user.id);
    assert.equal((await GET(wrongAccount, context(id))).status, 401);
    for (const method of ["GET", "HEAD"]) {
      const mismatched = new Request(
        `${origin}/api/v2/media/${id}?account=${bob.user.id}`,
        { method, headers: { Authorization: `Bearer ${alice.token}` } },
      );
      assert.equal(
        (await (method === "HEAD" ? HEAD : GET)(mismatched, context(id)))
          .status,
        401,
      );
      const matching = new Request(
        `${origin}/api/v2/media/${id}?account=${alice.user.id}`,
        { method, headers: { Authorization: `Bearer ${alice.token}` } },
      );
      const allowed = await (method === "HEAD" ? HEAD : GET)(
        matching,
        context(id),
      );
      assert.equal(allowed.status, 200);
      await allowed.arrayBuffer();
    }
    const complete = await GET(request(alice.token, id), context(id));
    assert.equal(complete.status, 200);
    assert.equal(complete.headers.get("cache-control"), "private, no-store");
    assert.equal(complete.headers.get("content-type"), "audio/mp4");
    assert.deepEqual(Buffer.from(await complete.arrayBuffer()), bytes);
    const partial = await GET(
      request(alice.token, id, "GET", undefined, { Range: "bytes=4-7" }),
      context(id),
    );
    assert.equal(partial.status, 206);
    assert.equal(
      partial.headers.get("content-range"),
      `bytes 4-7/${bytes.length}`,
    );
    assert.equal(await partial.text(), "ftyp");
    const suffix = await GET(
      request(alice.token, id, "GET", undefined, { Range: "bytes=-3" }),
      context(id),
    );
    assert.deepEqual(
      Buffer.from(await suffix.arrayBuffer()),
      bytes.subarray(-3),
    );
    const invalid = await GET(
      request(alice.token, id, "GET", undefined, { Range: "bytes=100-101" }),
      context(id),
    );
    assert.equal(invalid.status, 416);
    assert.equal(
      invalid.headers.get("content-range"),
      `bytes */${bytes.length}`,
    );
    const changedRepresentation = await GET(
      request(alice.token, id, "GET", undefined, {
        Range: "bytes=4-7",
        "If-Range": '"different"',
      }),
      context(id),
    );
    assert.equal(changedRepresentation.status, 200);
    assert.deepEqual(
      Buffer.from(await changedRepresentation.arrayBuffer()),
      bytes,
    );
    const head = await HEAD(request(alice.token, id, "HEAD"), context(id));
    assert.equal(head.headers.get("content-length"), String(bytes.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    // The same recording UUID in another account is a different private object.
    assert.equal(
      (await PUT(request(bob.token, id, "PUT", audio("bob")), context(id)))
        .status,
      200,
    );
    assert.deepEqual(
      Buffer.from(
        await (await GET(request(alice.token, id), context(id))).arrayBuffer(),
      ),
      bytes,
    );
  } finally {
    media(alice.user.id).close();
    media(bob.user.id).close();
    fixture.cleanup();
  }
});

test("bounded uploads reject bad identities, MIME/signatures and incomplete bodies without committing metadata", async () => {
  const fixture = testEnvironment(),
    alice = fixture.account("audio-validation");
  try {
    assert.equal(
      (
        await PUT(
          request(alice.token, "not-a-uuid", "PUT", audio()),
          context("not-a-uuid"),
        )
      ).status,
      400,
    );
    for (const [bytes, headers, status] of [
      [Buffer.from("<html>not audio</html>"), {}, 415],
      [audio(), { "Content-Type": "text/html" }, 415],
      [Buffer.alloc(0), {}, 400],
      [audio(), { "Content-Length": String(maxAudioBytes + 1) }, 413],
      [audio(), { "Content-Length": "100" }, 400],
    ] as [Buffer, Record<string, string>, number][]) {
      const id = randomUUID();
      assert.equal(
        (
          await PUT(
            request(alice.token, id, "PUT", bytes, headers),
            context(id),
          )
        ).status,
        status,
      );
      assert.equal(
        (await GET(request(alice.token, id), context(id))).status,
        404,
      );
    }
    const id = randomUUID(),
      bytes = audio("split across streamed chunks");
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 2));
        controller.enqueue(bytes.subarray(2, 7));
        controller.enqueue(bytes.subarray(7));
        controller.close();
      },
    });
    const streamed = new Request(`${origin}/api/v2/media/${id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${alice.token}`,
        "Content-Type": "audio/x-m4a; codecs=mp4a.40.2",
      },
      body: stream,
      duplex: "half",
    } as RequestInit);
    assert.equal((await PUT(streamed, context(id))).status, 200);
    assert.deepEqual(
      Buffer.from(
        await (await GET(request(alice.token, id), context(id))).arrayBuffer(),
      ),
      bytes,
    );
    assert.deepEqual(
      (await readdir(join(fixture.directory, "users", alice.user.id))).filter(
        (name) => name.startsWith(".audio-upload-"),
      ),
      [],
    );
  } finally {
    media(alice.user.id).close();
    fixture.cleanup();
  }
});

test("S3 uploads use private content-addressed account objects and restore playback from durable metadata", async () => {
  const fixture = testEnvironment(),
    alice = fixture.account("audio-s3"),
    id = randomUUID(),
    bytes = audio("s3 streaming");
  const previous = Object.fromEntries(
    [
      "DOOMPILE_STORAGE",
      "DOOMPILE_S3_ENDPOINT",
      "DOOMPILE_S3_ACCESS_KEY",
      "DOOMPILE_S3_SECRET_KEY",
      "DOOMPILE_S3_BUCKET_PREFIX",
    ].map((key) => [key, process.env[key]]),
  );
  const objects = new Map<string, Buffer>();
  const server = createServer(async (incoming, response) => {
    const path = new URL(incoming.url!, "http://storage.test").pathname;
    if (incoming.method === "PUT") {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      if (path.split("/").filter(Boolean).length === 2)
        objects.set(path, Buffer.concat(chunks));
      response.writeHead(200, { ETag: '"stored"' });
      response.end();
      return;
    }
    const stored = objects.get(path);
    if (!stored) {
      response.writeHead(404);
      response.end();
      return;
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(String(incoming.headers.range));
    const body = range
      ? stored.subarray(Number(range[1]), Number(range[2]) + 1)
      : stored;
    response.writeHead(range ? 206 : 200, {
      "Content-Type": "audio/mp4",
      "Content-Length": String(body.length),
      ...(range
        ? { "Content-Range": `bytes ${range[1]}-${range[2]}/${stored.length}` }
        : {}),
    });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  delete process.env.DOOMPILE_STORAGE;
  Object.assign(process.env, {
    DOOMPILE_S3_ENDPOINT: `http://127.0.0.1:${address.port}`,
    DOOMPILE_S3_ACCESS_KEY: "test-access",
    DOOMPILE_S3_SECRET_KEY: "test-secret",
    DOOMPILE_S3_BUCKET_PREFIX: "audio-test",
  });
  try {
    assert.equal(
      (await PUT(request(alice.token, id, "PUT", bytes), context(id))).status,
      200,
    );
    const key = createHash("sha256").update(bytes).digest("hex");
    assert.deepEqual(objects.get(`/audio-test-${alice.user.id}/${key}`), bytes);
    objects.delete(`/audio-test-${alice.user.id}/${key}`);
    assert.equal(
      (await PUT(request(alice.token, id, "PUT", bytes), context(id))).status,
      200,
      "retry repairs a missing object before reporting a committed asset",
    );
    const complete = await GET(request(alice.token, id), context(id));
    assert.deepEqual(Buffer.from(await complete.arrayBuffer()), bytes);
    const partial = await GET(
      request(alice.token, id, "GET", undefined, { Range: "bytes=4-7" }),
      context(id),
    );
    assert.equal(partial.status, 206);
    assert.equal(await partial.text(), "ftyp");
  } finally {
    media(alice.user.id).close();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    fixture.cleanup();
  }
});

test("private photos validate signature, size, immutable bytes and authenticated owner", async () => {
  const fixture = testEnvironment(), alice = fixture.account("photo-a"), bob = fixture.account("photo-b");
  const id = randomUUID();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL1owAAAABJRU5ErkJggg==","base64");
  try {
    const upload = (bytes:Buffer, mime = "image/png", headers = {}) =>
      PUT(request(alice.token, id, "PUT",bytes,{"Content-Type":mime,...headers}),context(id));
    assert.equal((await upload(png,"image/jpeg")).status,415);
    assert.equal((await upload(audio())).status,415);
    assert.equal((await upload(png,"image/svg+xml")).status,415);
    assert.equal((await upload(png,"image/png",{"Content-Length":String(4*1024*1024+1)})).status,413);
    assert.equal((await upload(Buffer.concat([png,Buffer.alloc(4*1024*1024)]))).status,413);
    assert.equal((await upload(png)).status,200);
    assert.equal((await upload(png)).status,200);
    assert.equal((await GET(request(bob.token,id),context(id))).status,404);
    const read = await GET(request(alice.token,id),context(id));
    assert.equal(read.headers.get("content-type"),"image/png");
    assert.deepEqual(Buffer.from(await read.arrayBuffer()),png);
    assert.equal((await upload(Buffer.concat([png,Buffer.of(1)]))).status,409);
  } finally { fixture.cleanup(); }
});

test("opaque artifacts are authenticated immutable downloads, never inline content", async () => {
  const fixture = testEnvironment(), alice = fixture.account("file-a"), bob = fixture.account("file-b");
  const id = randomUUID();
  const bytes = Buffer.from("<html>draft</html>");
  try {
    const upload = (body: Buffer, extra = {}) => PUT(request(alice.token, id, "PUT", body, {
      "Content-Type": "application/octet-stream", ...extra,
    }), context(id));
    assert.equal((await upload(bytes, { "Content-Length": String(16 * 1024 * 1024 + 1) })).status, 413);
    assert.equal((await upload(bytes)).status, 200);
    assert.equal((await upload(bytes)).status, 200);
    assert.equal((await upload(Buffer.of(5))).status, 409);
    assert.equal((await GET(request(bob.token, id), context(id))).status, 404);
    const read = await GET(request(alice.token, id), context(id));
    assert.equal(read.headers.get("content-type"), "application/octet-stream");
    assert.match(read.headers.get("content-disposition")!, /^attachment;/);
    assert.equal(read.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await read.arrayBuffer()), bytes);
  } finally { fixture.cleanup(); }
});

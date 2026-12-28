import assert from "node:assert/strict";
import { test } from "node:test";
import { type Storage, uuid } from "../src/model";
import { Photos } from "../src/photos";

const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL1owAAAABJRU5ErkJggg==";

async function fixture() {
  const values = new Map<string, string>();
  const storage: Storage = {
    async getItem(key) { return values.get(key) ?? null; },
    async setItem(key, value) { values.set(key, value); },
  };
  const env = { userId: uuid(), apiOrigin: "https://example.test" };
  const open = () => new Photos(storage, env);
  const photos = open();
  const first = await photos.store(image);
  const second = await photos.store(image);
  return { photos, first, second, open };
}

test("each photo passes directly from pending to confirmed even when both receipts share a timestamp", async t => {
  const { photos, first, second } = await fixture();
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const id = url.split("/").pop()!;
    return Response.json({ asset: { id, mimeType: "image/png", size: (options.body as ArrayBuffer).byteLength } });
  });

  // Observers use a separate server lookup for IDs absent from both sets.
  const unaccounted = new Set<string>();
  const stop = photos.subscribe(() => {
    const { items, confirmed } = photos.snapshot().uploads;
    for (const id of [first, second]) {
      if (!items.has(id) && !confirmed.has(id)) unaccounted.add(id);
    }
  });
  await photos.sync();
  stop();
  const { items, confirmed, lastConfirmed } = photos.snapshot().uploads;
  assert.equal(items.size, 0);
  assert.deepEqual([...confirmed], [first, second]);
  assert.equal(lastConfirmed, now);
  assert.equal(unaccounted.size, 0);
});

test("a 503 on one photo leaves only that photo queued across automatic and manual retries", async t => {
  const { photos, first, second, open } = await fixture();
  const calls: string[] = [];
  let failing = true;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const id = url.split("/").pop()!;
    calls.push(id);
    if (failing && id === first) return new Response(null, { status: 503 });
    const size = (options.body as ArrayBuffer).byteLength;
    return Response.json({ asset: { id, mimeType: "image/png", size } });
  });
  await Promise.all([photos.sync(), photos.sync()]);
  assert.deepEqual(calls, [first, second]);
  assert.deepEqual([...photos.snapshot().uploads.items], [[first, "server"]]);
  assert.deepEqual([...photos.snapshot().uploads.confirmed], [second]);
  assert.equal(photos.snapshot().error, true);

  const restarted = open();
  await restarted.sync();
  assert.deepEqual(calls, [first, second, first]);
  assert.deepEqual([...restarted.snapshot().uploads.items], [[first, "server"]]);
  assert.equal(await restarted.get(first), image);
  assert.equal(await restarted.get(second), image);
  failing = false;
  await restarted.sync(true);
  await restarted.sync();
  assert.deepEqual(calls, [first, second, first, first]);
  assert.equal(restarted.snapshot().pending, 0);
  assert.equal(restarted.snapshot().error, false);
  assert.deepEqual([...restarted.snapshot().uploads.confirmed], [first]);
});

for (const status of [401, 403, "disconnect"] as const) {
  test("photo uploads stop before the second request on " + status, async t => {
    const { photos, first, second } = await fixture();
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
      calls.push(url.split("/").pop()!);
      if (status === "disconnect") throw new TypeError("disconnected");
      return new Response(null, { status });
    });
    await photos.sync();
    assert.deepEqual(calls, [first]);
    assert.deepEqual([...photos.snapshot().uploads.items], [
      [first, status === "disconnect" ? "connection" : "access"], [second, "queued"],
    ]);
    assert.equal(photos.snapshot().uploads.confirmed.size, 0);
    assert.equal(await photos.get(first), image);
    assert.equal(await photos.get(second), image);
  });
}

test("a local file survives restart, shares the photo journal and cannot be decoded as a photo", async t => {
  const { photos, open } = await fixture();
  const data = "data:application/octet-stream;base64,YWJj";
  const file = await photos.storeAttachment({ name: "проект.pdf", data });
  assert.equal(file.size, 3);
  assert.equal(await open().attachment(file), data);
  await assert.rejects(photos.get(file.fileId));
  await assert.rejects(photos.store(data));
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const id = url.split("/").pop()!;
    return Response.json({ asset: { id, mimeType: id === file.fileId ? "application/octet-stream" : "image/png",
      size: (options.body as ArrayBuffer).byteLength } });
  });
  const next = open();
  await next.sync();
  assert.ok(next.snapshot().uploads.confirmed.has(file.fileId));
});

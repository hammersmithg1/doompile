import { test } from "node:test";
import assert from "node:assert/strict";
import { DailyDrafts, draftPrefix } from "../src/drafts";
import { Photos, photoIds, photoMime } from "../src/photos";
import { type Storage, uuid } from "../src/model";
import { NotesRepository } from "../src/repository";

const photo =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL1owAAAABJRU5ErkJggg==";
const day = "2026-12-13";
const fixture = () => {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const storage: Storage = {
    async getItem(key) {
      return values.get(key) ?? null;
    },
    async setItem(key, value) {
      values.set(key, value);
      writes.push(key);
    },
    async updateItem(key, fn) {
      const result = fn(values.get(key) ?? null);
      values.set(key, result);
      writes.push(key);
      return result;
    },
  };
  return { values, writes, storage };
};
test("local text, photo and task drafts survive a restart and stay isolated by account and browser tab", async () => {
  const { storage, writes } = fixture();
  const repo = (account = "one", tab = "A") => new DailyDrafts(storage, draftPrefix(account, tab));
  const drafts = repo();
  const values = {
    drafts: { [day]: "Пойти в лес" },
    taskDrafts: { [day]: "Позвонить" },
    photoDrafts: { [day]: photo },
  };
  await drafts.save(values);
  const next = { ...values, drafts: { [day]: "Пойти в лес с друзьями" } };
  await drafts.save(next);
  assert.equal(writes.filter((key) => key.endsWith("photos")).length, 1);
  assert.deepEqual(await repo().load(), next);
  assert.deepEqual((await repo("two").load()).drafts, {});
  assert.deepEqual((await repo("one", "B").load()).photoDrafts, {});
  await Promise.all([drafts.save(values), drafts.save({ drafts: {}, taskDrafts: {}, photoDrafts: {} })]);
  assert.deepEqual((await repo().load()).drafts, {});
});
test("photos remain separate from the notebook and offline cross-account reads fail", async () => {
  const { storage, values } = fixture();
  const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
  const photoId = await photos.store(photo);
  const repo = new NotesRepository(storage, "library");
  await repo.load();
  const message = repo.appendDailyCapture(day, "Море", photoId);
  const note = repo.promoteCapture(day, message);
  await repo.flush();
  assert.ok(!values.get("library")!.includes("base64"));
  assert.deepEqual(photoIds(repo.getSnapshot().notes.find((n) => n.id === note)!.content), [photoId]);
  assert.equal(await photos.get(photoId), photo);
  const other = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
  await assert.rejects(other.get(photoId));
  assert.throws(() => photoMime("data:image/svg+xml;base64,aa"));
});
test("an interrupted upload stays queued across relaunch and is only acknowledged for its owner", async (t) => {
  const { storage } = fixture();
  const env = { userId: uuid(), apiOrigin: "https://example.test" };
  const first = new Photos(storage, env);
  const id = await first.store(photo);
  let count = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, env.apiOrigin + "/api/v2/media/" + id);
    assert.equal(new Headers(options.headers).get("X-Doompile-User-ID"), env.userId);
    if (++count === 1) throw new Error("offline");
    return Response.json({
      asset: { id, mimeType: "image/png", size: (options.body as ArrayBuffer).byteLength },
    });
  });
  await first.sync();
  assert.equal(first.snapshot().pending, 1);
  assert.ok(first.snapshot().error);
  const second = new Photos(storage, env);
  await Promise.all([second.sync(), second.sync()]);
  assert.equal(count, 2);
  assert.equal(second.snapshot().pending, 0);
  assert.equal(second.snapshot().error, false);
});

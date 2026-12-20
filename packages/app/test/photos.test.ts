import { test } from "node:test";
import assert from "node:assert/strict";
import {
  confirmRecoveredDrafts,
  DailyDrafts,
  DailySessionStore,
  PendingWrite,
  draftPrefix,
  sendDraft,
  draftDocument,
  updateDraft,
  clearLocalDraft,
} from "../src/drafts";
import { Photos, photoIds, photoMime } from "../src/photos";
import { type Storage, uuid } from "../src/model";
import { NotesRepository } from "../src/repository";
import { dailyCaptures } from "../src/daily";
import { library } from "../src/library";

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
test("expanding, switching dates, accounts and restarting preserve the draft's blocks without committing it", async () => {
  const { storage } = fixture();
  const session = new DailySessionStore();
  const db = (key = "one") => new DailyDrafts(storage, draftPrefix(key, "tab"));
  const plain = "План\n\nТекст\n";
  session.update((s) => updateDraft(s, day, draftDocument(plain)));
  assert.equal(session.getSnapshot().drafts[day], plain);
  assert.equal(session.getSnapshot().documents?.[day], undefined);
  const rich = draftDocument(plain);
  rich.content![0].content![0].marks = [{ type: "bold" }];
  session.update((s) => updateDraft({ ...s, photoDrafts: { [day]: photo } }, day, rich));
  const next = "2026-12-14";
  session.update((s) => updateDraft(s, next, draftDocument("Другая дата")));
  await db().save(session.forStorage());
  const restored = await db().load();
  assert.deepEqual(restored.documents?.[day], rich);
  assert.equal(restored.photoDrafts[day], photo);
  assert.equal(restored.drafts[next], "Другая дата");
  assert.equal((await db("two").load()).documents, undefined);
  const repo = new NotesRepository(storage, "library");
  await repo.load();
  assert.equal(repo.getSnapshot().notes.length, 0);
  const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
  const input = { date: day, text: plain.trim(), document: rich, photo, kind: "note" as const };
  const update = storage.updateItem!;
  storage.updateItem = async (key, fn) => {
    if (key === "library") throw new Error("Quota");
    return update(key, fn);
  };
  await assert.rejects(sendDraft(repo, photos, input, () => {}), PendingWrite);
  assert.deepEqual((await db().load()).documents?.[day], rich);
  storage.updateItem = update;
  const id = await sendDraft(repo, photos, input, () => {});
  const rows = repo.getSnapshot().notes;
  assert.equal(rows.length, 2);
  const saved = rows.find((n) => n.id === id)!;
  assert.deepEqual(saved.content.content![0], rich.content![0]);
  assert.equal(photoIds(saved.content).length, 1);
  session.update((s) => clearLocalDraft(s, day));
  await db().save(session.forStorage());
  assert.equal((await db().load()).documents?.[day], undefined);
  assert.equal((await db().load()).drafts[next], "Другая дата");
});

test("rapid sends release the field immediately but keep a recoverable draft until the local commit", async () => {
  const { storage } = fixture();
  const repo = new NotesRepository(storage, "library");
  await repo.load();
  const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
  const session = new DailySessionStore();
  const saved = new DailyDrafts(storage, draftPrefix("local"));
  const type = (text: string) => session.update((s) => ({ ...s, date: day, drafts: { [day]: text } }));
  const send = (text: string) => {
    type(text);
    return sendDraft(repo, photos, { date: day, text, photo: "", kind: "message" }, () => {}, session);
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const update = storage.updateItem!;
  storage.updateItem = async (key, fn) => {
    if (key === "library") await gate;
    return update(key, fn);
  };
  const writes = [send("Спросить")];
  assert.equal(session.getSnapshot().drafts[day], "");
  await saved.save(session.forStorage());
  assert.equal((await saved.load()).drafts[day], "Спросить");
  writes.push(send("Спросить"), send("Записать"));
  assert.equal(session.getSnapshot().drafts[day], "");
  type("Записать"); // An intentional new draft can match the preceding message.
  release();
  assert.equal(new Set(await Promise.all(writes)).size, 3);
  assert.equal(session.getSnapshot().drafts[day], "Записать");
  await saved.save(session.forStorage());
  assert.equal((await saved.load()).drafts[day], "Записать");
  const restored = new NotesRepository(storage, "library");
  await restored.load();
  assert.deepEqual(dailyCaptures(restored.getSnapshot().notes[0]).map((c) => c.text), [
    "Спросить", "Спросить", "Записать",
  ]);
  await send("Ещё одна");
  await saved.save(session.forStorage());
  assert.deepEqual((await saved.load()).drafts, {});
});

test("a failed fast send restores only its own field and retry never posts a duplicate", async () => {
  for (const edit of [false, true]) {
    const { storage } = fixture();
    const update = storage.updateItem!;
    const repo = new NotesRepository(storage, "library");
    await repo.load();
    const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
    const session = new DailySessionStore();
    const text = "Номер заказа";
    const type = (value: string) => session.update((s) => ({ ...s, date: day, drafts: { [day]: value } }));
    const send = () => sendDraft(repo, photos, { date: day, text, kind: "message", photo: "" }, () => {}, session);
    storage.updateItem = async () => { throw new Error("Quota"); };
    type(text);
    const attempt = send();
    assert.equal(session.getSnapshot().drafts[day], "");
    if (edit) type("Новый черновик");
    await assert.rejects(attempt, PendingWrite);
    assert.equal(session.getSnapshot().drafts[day], edit ? "Новый черновик" : text);
    storage.updateItem = update;
    if (edit) {
      await repo.retryLocalWrite();
      await confirmRecoveredDrafts(repo, session);
    } else await send();
    assert.equal(session.getSnapshot().drafts[day], edit ? "Новый черновик" : "");
    const restored = new NotesRepository(storage, "library");
    await restored.load();
    assert.deepEqual(dailyCaptures(restored.getSnapshot().notes[0]).map((c) => c.text), [text]);
  }
});

test("retrying a full disk failure submits the same text, picture, note or task only once", async () => {
  for (const kind of ["message", "task", "note"] as const) {
    const { storage, values } = fixture();
    const update = storage.updateItem!;
    let full = true;
    storage.updateItem = async (key, fn) => {
      if (key === "library" && full) throw new Error("No space");
      return update(key, fn);
    };
    const repo = new NotesRepository(storage, "library");
    await repo.load();
    const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
    const data = { date: day, text: "Уточнить время", photo: kind === "task" ? "" : photo, kind };
    const send = () => sendDraft(repo, photos, data, () => {});
    await assert.rejects(send);
    const before = repo.getSnapshot().notes;
    await assert.rejects(send);
    full = false;
    await send();
    const restored = new NotesRepository(storage, "library");
    await restored.load();
    assert.deepEqual(restored.getSnapshot().notes, before);
    assert.equal(
      [...values.keys()].filter((k) => k.startsWith("doompile:media:")).length,
      data.photo ? 1 : 0,
    );
    // A second intentional send of identical content is still allowed after acknowledgement.
    await send();
    assert.notDeepEqual(repo.getSnapshot().notes, before);
  }
});
test("global retry confirms only unchanged input, keeping the other draft on that day", async () => {
  for (const edit of [false, true]) {
    const { storage } = fixture();
    const update = storage.updateItem!;
    const repo = new NotesRepository(storage, "library");
    await repo.load();
    const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
    const store = new DailySessionStore();
    const text = "Позвонить";
    store.update((session) => ({
      ...session,
      date: day,
      taskInputs: { [day]: true },
      drafts: { [day]: text },
      taskDrafts: { [day]: text },
      photoDrafts: { [day]: photo },
    }));
    storage.updateItem = async (key, fn) => {
      if (key === "library") throw new Error("Quota");
      return update(key, fn);
    };
    for (const inline of [false, true]) {
      await assert.rejects(
        sendDraft(
          repo,
          photos,
          {
            date: day,
            text,
            photo: inline ? "" : photo,
            kind: inline ? "task" : "message",
            inline,
          },
          () => {},
        ),
        PendingWrite,
      );
    }
    await confirmRecoveredDrafts(repo, store);
    assert.equal(store.getSnapshot().drafts[day], text);
    assert.equal(store.getSnapshot().taskInputs[day], true);
    if (edit) store.update((s) => ({ ...s, drafts: { [day]: "Другая запись" } }));
    const before = repo.getSnapshot().notes;
    storage.updateItem = update;
    await repo.retry();
    await confirmRecoveredDrafts(repo, store);
    const saved = store.getSnapshot();
    assert.equal(saved.taskInputs[day], false);
    assert.equal(saved.taskDrafts[day], "");
    assert.equal(saved.drafts[day], edit ? "Другая запись" : "");
    assert.equal(saved.photoDrafts[day], edit ? photo : "");
    assert.equal(saved.draftVersion, edit ? undefined : 1);
    const restored = new NotesRepository(storage, "library");
    await restored.load();
    assert.deepEqual(restored.getSnapshot().notes, before);
  }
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
test("known disconnection defers uploads but keeps the queue, a rejected PUT still needs a retry", async (t) => {
  const { storage } = fixture();
  const env = { userId: uuid(), apiOrigin: "https://example.test" };
  const photos = new Photos(storage, env);
  const id = await photos.store(photo);
  let attempts = 0;
  let online = false;
  const previous = Object.getOwnPropertyDescriptor(navigator, "onLine");
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, "onLine", previous);
    else Reflect.deleteProperty(navigator, "onLine");
  });
  t.mock.method(globalThis, "fetch", async (_url: string, options: RequestInit) => {
    if (++attempts === 1) {
      online = false;
      throw new TypeError("Failed to fetch");
    }
    if (attempts === 2) return new Response(null, { status: 413 });
    return Response.json({
      asset: { id, mimeType: "image/png", size: (options.body as ArrayBuffer).byteLength },
    });
  });
  const queued = new Photos(storage, env);
  await queued.sync();
  assert.equal(attempts, 0);
  assert.equal(queued.snapshot().pending, 1);
  assert.equal(queued.snapshot().error, false);
  assert.equal(await queued.get(id), photo);
  online = true;
  await queued.sync();
  assert.equal(queued.snapshot().error, false);
  assert.equal(queued.snapshot().pending, 1);
  online = true;
  await queued.sync();
  assert.equal(queued.snapshot().error, true);
  assert.equal(queued.snapshot().pending, 1);
  await queued.sync();
  assert.equal(attempts, 3);
  assert.equal(queued.snapshot().error, false);
  assert.equal(queued.snapshot().pending, 0);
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

test("Share acknowledges only a durable note, reuses media and preserves the original day after restart", async () => {
  const { storage, values } = fixture();
  const id = uuid();
  const { receiveSharedItems } = await import("../src/shared-inbox");
  const owner = "share-owner";
  const env = { apiOrigin: "", userId: uuid(), offline: true };
  const photos = new Photos(storage, env);
  let acknowledged = false,
    unavailable = true;
  const item = { id, day, capturedAt: day + "T23:59:52.000Z", text: "Снимок", photo };
  const bridge = {
    async bind() {
      return true;
    },
    async next(key: string) {
      return !acknowledged && key === owner ? item : null;
    },
    async acknowledge(key: string, guid: string) {
      assert.equal(key, owner);
      assert.equal(guid, id);
      assert.ok(values.get(owner)?.includes(id));
      if (unavailable) throw new Error("interrupted");
      acknowledged = true;
    },
  };
  const receive = async (account = owner) => {
    const repo = new NotesRepository(storage, account);
    await repo.load();
    await receiveSharedItems(bridge, repo, photos, () => true);
    return repo.getSnapshot().notes;
  };
  assert.deepEqual(await receive("another account"), []);
  await assert.rejects(receive(), /interrupted/);
  assert.equal(acknowledged, false);
  unavailable = false;
  const [saved] = await receive();
  assert.ok(acknowledged);
  assert.equal(saved.content.attrs?.dailyDate, day);
  assert.deepEqual(photoIds(saved.content), [id]);
  assert.equal(saved.content.content?.filter((block) => block.attrs?.captureId === id).length, 1);
  assert.equal(await photos.get(id), photo);
  await assert.rejects(photos.store(photo.slice(0, -6) + "AAAA==", id), /уже существует/);
  assert.equal(await photos.get(id), photo);
});
test("Share retains queued content when local storage fails or the account changes", async () => {
  const { storage } = fixture();
  const { receiveSharedItems } = await import("../src/shared-inbox");
  const repo = new NotesRepository(storage, "share");
  const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
  await repo.load();
  let active = true,
    ack = 0;
  const bridge = {
    async bind() {
      return true;
    },
    async next() {
      return { id: uuid(), day, capturedAt: new Date().toISOString(), text: "Ссылка" };
    },
    async acknowledge() {
      ack++;
      throw new Error("must not reach acknowledgement");
    },
  };
  await receiveSharedItems(
    {
      ...bridge,
      next: async () => {
        active = false;
        return bridge.next();
      },
    },
    repo,
    photos,
    () => active,
  );
  assert.equal(repo.getSnapshot().notes.length, 0);
  storage.setItem = storage.updateItem = async () => {
    throw new Error("full");
  };
  await assert.rejects(receiveSharedItems(bridge, repo, photos, () => true));
  assert.equal(ack, 0);
});

test("a wrong photo receipt or a failed local ACK keeps only the affected photo pending", async (t) => {
  const { storage } = fixture();
  const photos = new Photos(storage, { userId: uuid(), apiOrigin: "https://example.test" });
  const first = await photos.store(photo);
  const second = await photos.store(photo);
  const status = () => photos.snapshot().uploads;
  const calls: string[] = [];
  let wrong = true;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    const id = url.split("/").pop()!;
    calls.push(id);
    const size = (options.body as ArrayBuffer).byteLength;
    return Response.json({ asset: { id: wrong ? second : id, mimeType: "image/png", size } });
  });
  await photos.sync();
  assert.deepEqual([...status().items], [[first, "receipt"]]);
  assert.deepEqual([...status().confirmed], [second]);
  wrong = false;
  const update = storage.updateItem!;
  storage.updateItem = async () => { throw new Error("Quota"); };
  await photos.sync(true);
  assert.deepEqual([...status().items], [[first, "journal"]]);
  assert.equal(await photos.get(first), photo);
  storage.updateItem = update;
  await Promise.all([photos.sync(), photos.sync()]);
  assert.deepEqual([...status().confirmed], [second, first]);
  assert.equal(status().items.size, 0);
  assert.deepEqual(calls, [first, second, first, first]);
});

for (const operation of ["message", "photo", "note", "fragment", "task", "day", "unlink-note", "unlink-fragment"] as const) {
  test("Share replay after a lost acknowledgement respects a " + operation + " change", async () => {
    const { storage } = fixture();
    const { receiveSharedItems } = await import("../src/shared-inbox");
    const id = uuid();
    const item = { id, day, capturedAt: day + "T08:30:00Z", text: "Материал для проверки",
      ...(operation === "photo" ? { photo } : {}) };
    const photos = new Photos(storage, { apiOrigin: "", userId: uuid(), offline: true });
    let lost = true, ack = 0;
    const bridge = {
      async bind() { return true; },
      async next() { return ack ? null : item; },
      async acknowledge() { if (lost) throw new Error("interrupted"); ack++; },
    };
    const repository = new NotesRepository(storage, "share");
    await repository.load();
    const current = () => dailyCaptures(repository.getSnapshot().notes.find(note => note.content.attrs?.dailyDate === day))[0];
    await assert.rejects(receiveSharedItems(bridge, repository, photos, () => true), /interrupted/);
    assert.equal(current().id, id);
    if (operation === "unlink-note" || operation === "unlink-fragment") {
      const target = operation === "unlink-fragment" ? repository.create() : undefined;
      assert.ok(repository.promoteCapture(day, id, undefined, target));
      assert.ok(repository.changeCapture(day, id, null));
    } else if (operation === "task") {
      assert.ok(repository.captureToTask(day, id));
    } else if (operation === "day") {
      assert.ok(repository.trashNote(repository.getSnapshot().notes[0].id));
    } else if (operation === "note" || operation === "fragment") {
      const target = repository.promoteCapture(day, id, undefined, operation === "fragment" ? repository.create() : undefined);
      assert.ok(target);
      assert.ok(repository.deleteCapture(day, current(), operation, repository.getSnapshot().notes.find(n => n.id === target)));
    } else {
      assert.ok(repository.deleteCapture(day, current(), "message"));
    }
    await repository.flush();
    lost = false;
    const after = new NotesRepository(storage, "share");
    await after.load();
    const before = after.getSnapshot();
    assert.equal(await receiveSharedItems(bridge, after, photos, () => true), 0);
    assert.equal(ack, 1);
    const captures = () => after.getSnapshot().notes.flatMap(note => note.content.attrs?.dailyDate ? dailyCaptures(note) : []);
    assert.deepEqual(captures(), []);
    assert.deepEqual(after.getSnapshot().notes, before.notes);
    assert.deepEqual(after.getSnapshot().trash, before.trash);
    if (operation === "task") {
      const tasks = library(after.getSnapshot().notes).tasks;
      assert.deepEqual(tasks.map(task => task.taskId), [id]);
    }
    if (operation !== "task" && !operation.startsWith("unlink-")) {
      assert.equal(after.getSnapshot().trash.length, 1);
      assert.ok(after.restoreTrash(after.getSnapshot().trash[0].id));
      assert.deepEqual(captures().map(c => c.id), [id]);
      if (operation === "photo") assert.equal(await photos.get(id), photo);
    }
    const next = { ...item, id: uuid() };
    assert.equal(await receiveSharedItems({
      ...bridge,
      next: async () => ack === 1 ? next : null,
    }, after, photos, () => true), 1);
    assert.equal(ack, 2);
    assert.ok(captures().some(message => message.id === next.id));
  });
}

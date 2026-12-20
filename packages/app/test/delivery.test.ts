import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyCaptures, dailyNoteId, emptyDailyDocument, quickCaptureNode } from "../src/daily";
import { mergeNotes } from "../src/merge";
import { assets, messageDelivery, transferState, workspaceDelivery } from "../src/delivery";
import { MediaChecks } from "../src/media-checks";
import { newNote, uuid, type Note, type Storage } from "../src/model";
import { RemoteError, SyncUnavailable } from "../src/network";
import { NotesRepository, type Remote } from "../src/repository";
import { changeUpload, emptyUploads, uploadList, verifyUpload } from "../src/uploads";

const date = "2026-12-19";
function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}
async function fixture(cloud = true) {
  let raw: string | null = null;
  const storage: Storage = {
    async getItem() { return raw; },
    async setItem(_, value) { raw = value; },
  };
  const server = new Map<string, Note>();
  const remote: Remote = {
    async list() { return [...server.values()]; },
    async put(note, baseRevision) {
      const current = { ...note, revision: baseRevision + 1 };
      server.set(note.id, current);
      return { note: current };
    },
  };
  const repo = new NotesRepository(storage, "daily", cloud ? remote : undefined);
  const note = (id = dailyNoteId(date)) => repo.getSnapshot().notes.find(n => n.id === id)!;
  await repo.load();
  await repo.sync();
  const status = (id: string) => repo.delivery(note(), { id });
  return { storage, remote, repo, note, status };
}

test("a local write must finish before the new row is local, even on a previously saved day", async () => {
  const { storage, repo, status } = await fixture(false);
  const initial = repo.appendDailyCapture(date, "Первое");
  await repo.flush();
  assert.equal(status(initial), "local");
  const release = gate();
  storage.setItem = async () => { await release.wait; throw new Error("Quota"); };
  const next = repo.appendDailyCapture(date, "Второе");
  assert.equal(status(next), "saving");
  assert.equal(status(initial), "local");
  release.open();
  await assert.rejects(repo.flush());
  assert.equal(status(initial), "local");
  assert.equal(status(next), "failed");
});

test("editor defaults keep adjacent receipts but delayed replies cannot confirm new indentation or a new href", async () => {
  const { repo, remote, note, status } = await fixture();
  const first = repo.appendDailyCapture(date, "Оставить");
  const next = repo.appendDailyCapture(date, "Макет");
  const photo = uuid();
  const item = { type: "photo", attrs: { photoId: uuid(), caption: "", captureId: photo, capturedAt: new Date().toISOString() } };
  const content = structuredClone(note().content);
  content.content!.push(item);
  repo.update(note().id, { content });
  await repo.flush();
  await repo.sync();
  const started = gate(), release = gate(), later = gate(), finish = gate();
  const put = remote.put;
  let count = 0;
  remote.put = async (value, base) => {
    if (++count === 1) { started.open(); await release.wait; }
    else { later.open(); await finish.wait; }
    return put(value, base);
  };
  const edit = (indent: number, href: string) => {
    const updated = structuredClone(note().content);
    for (const row of updated.content!) {
      if (!row.attrs?.captureId) continue;
      row.attrs.indent = row.attrs.captureId === first ? indent : 0;
      if (row.attrs.captureId === next) row.content![0].marks = [{ type: "link", attrs: { href } }];
    }
    repo.update(note().id, { content: updated });
  };
  edit(0, "https://example.com/a");
  await started.wait;
  assert.equal(status(first), "confirmed");
  assert.equal(status(photo), "confirmed");
  assert.equal(status(next), "sending");
  edit(1, "https://example.com/b");
  await repo.flush();
  assert.equal(status(first), "local");
  assert.equal(status(next), "local");
  assert.equal(status(photo), "confirmed");
  release.open();
  await later.wait;
  assert.equal(status(first), "sending");
  assert.equal(status(next), "sending");
  assert.equal(status(photo), "confirmed");
  finish.open();
  await repo.sync();
  assert.equal(status(first), "confirmed");
  assert.equal(status(next), "confirmed");
  assert.equal(count, 2);
});

test("an older daily ACK confirms only unchanged rows and never a later edit", async () => {
  const { storage, remote, repo, status } = await fixture();
  const sending = gate(), firstReply = gate(), latest = gate(), lastReply = gate();
  const put = remote.put;
  let writes = 0;
  remote.put = async (note, base) => {
    if (++writes === 1) { sending.open(); await firstReply.wait; }
    else { latest.open(); await lastReply.wait; }
    return put(note, base);
  };
  const first = repo.appendDailyCapture(date, "Первое");
  const second = repo.appendDailyCapture(date, "Второе");
  await sending.wait;
  assert.equal(status(first), "sending");
  assert.equal(status(second), "sending");
  repo.changeCapture(date, second, "Изменено");
  await repo.flush();
  assert.equal(status(second), "local");
  assert.equal(status(first), "sending");
  firstReply.open();
  await latest.wait;
  assert.equal(status(first), "confirmed");
  assert.equal(status(second), "sending");
  const relaunched = new NotesRepository(storage, "daily", {
    ...remote, async list() { throw new Error("offline"); },
  });
  await relaunched.load();
  await relaunched.sync();
  const [day] = relaunched.getSnapshot().notes;
  assert.equal(relaunched.delivery(day, { id: first }), "confirmed");
  assert.equal(relaunched.delivery(day, { id: second }), "local");
  lastReply.open();
  await repo.sync();
  assert.equal(status(first), "confirmed");
  assert.equal(status(second), "confirmed");
  assert.ok(repo.transferSummary().lastConfirmed);
  assert.equal(writes, 2);
  remote.put = async () => { throw new SyncUnavailable(503); };
  const third = repo.appendDailyCapture(date, "Третье");
  await repo.flush();
  await repo.sync();
  assert.equal(status(first), "confirmed");
  assert.equal(status(second), "confirmed");
  assert.equal(status(third), "failed");
});

for (const phase of ["history upload", "lock release"] as const) {
  test(`sync waits for the next Daily edit during ${phase} without nesting locks`, async () => {
    const { remote, storage, repo, status } = await fixture();
    const first = uuid(), next = uuid(), stamp = new Date().toISOString();
    await remote.put({
      ...newNote(), id: dailyNoteId(date),
      content: { ...emptyDailyDocument(date), content: [
        quickCaptureNode(first, "", stamp), quickCaptureNode(next, "  ", stamp),
      ] },
    }, 0);
    await repo.sync();
    const started = gate(), release = gate();
    const hold = async () => { started.open(); await release.wait; };
    let locked = false;
    const bases: number[] = [];
    const put = remote.put;
    remote.put = async (item, base) => {
      assert.ok(locked);
      bases.push(base);
      return put(item, base);
    };
    remote.archive = async () => { if (phase === "history upload") await hold(); };
    storage.runExclusive = async (_, work) => {
      assert.ok(!locked, "the previous lock must have been released");
      locked = true;
      await work();
      if (phase === "lock release") await hold();
      locked = false;
    };
    assert.ok(repo.changeCapture(date, first, "Первая"));
    const upload = repo.sync();
    await started.wait;
    assert.ok(repo.changeCapture(date, next, "Вторая"));
    await repo.flush();
    assert.equal(status(first), "confirmed");
    assert.equal(status(next), "local");
    release.open();
    await upload;
    assert.ok(!locked);
    assert.deepEqual(bases, [1, 2]);
    assert.equal(status(next), "confirmed");
    assert.deepEqual((await remote.list())[0].content.content?.map(b => b.content?.[0]?.text), ["Первая", "Вторая"]);
  });
}

for (const code of [400, 413, 503, "disconnect"] as const) {
  test(`sync terminates on ${code} without retrying a failed submission`, async () => {
    const { remote, storage, repo } = await fixture();
    const bad = dailyNoteId(date), other = "2026-12-18";
    const blocked = code === 400 || code === 413;
    const put = remote.put, attempts: string[] = [];
    remote.put = async (item, base) => {
      attempts.push(item.id);
      if (item.id !== bad) return put(item, base);
      if (code === "disconnect") throw new TypeError("disconnected");
      if (code === 503) throw new SyncUnavailable(code);
      throw new RemoteError(code, "Сервер отклонил заметку.");
    };
    let runs = 0;
    storage.runExclusive = async (_, work) => {
      if (++runs > 2) throw new Error("unexpected retry");
      await work();
      if (runs === 1 && blocked) {
        repo.appendDailyCapture(other, "Независимая запись");
        await repo.flush();
      }
    };
    repo.appendDailyCapture(date, "Проверка");
    await repo.sync();
    assert.equal(runs, blocked ? 2 : 1);
    assert.deepEqual(attempts, blocked ? [bad, dailyNoteId(other)] : [bad]);
    assert.deepEqual(repo.transferSummary().pending, [bad]);
    assert.equal(repo.getSnapshot().status, blocked ? "error" : "offline");
  });
}

for (const action of ["undo", "append"] as const) {
  test(`${action} during deletion ACK persistence keeps the merged day and receipt identities on both clients`, async () => {
    const { storage, remote, repo, note } = await fixture();
    const target = repo.createFromDraft(date, "План");
    const other = repo.appendDailyCapture(date, "Позвонить");
    await repo.flush();
    await repo.sync();
    const original = note();
    const [receipt] = dailyCaptures(original);
    const writing = gate(), release = gate();
    const save = storage.setItem;
    const put = remote.put;
    let deletion: Note | undefined;
    const incoming = uuid();
    const revisions: number[] = [];
    remote.put = async (item, base) => {
      if (item.id !== original.id) return put(item, base);
      revisions.push(base);
      if (!deletion) {
        // The deleting client receives another client's new message with its ACK.
        const at = new Date(Date.parse(original.updatedAt) + 1).toISOString();
        const extra = quickCaptureNode(incoming, "Изменение с ноутбука", at);
        const merged = mergeNotes(original, item, {
          ...original, content: { ...original.content, content: [...original.content.content!, extra] },
        });
        const ack = await put(merged, base);
        assert.ok("note" in ack);
        deletion = ack.note;
        return ack;
      }
      // The real API three-way merges a stale write against its base revision.
      const changed = base === deletion.revision ? item : mergeNotes(original, item, deletion);
      return put(changed, deletion.revision);
    };
    storage.setItem = async (key, value) => {
      if (deletion && !JSON.parse(value).pending.length) {
        writing.open();
        await release.wait;
      }
      await save(key, value);
    };
    assert.ok(repo.trashNote(target));
    await writing.wait;
    // Publication waits for disk even though the next edit needs the newer base.
    assert.deepEqual(dailyCaptures(note()).map(item => item.id), [other]);
    const expected = [other, incoming];
    try {
      if (action === "undo") {
        assert.ok(repo.restoreTrash(target));
        expected.unshift(receipt.id);
      } else {
        expected.push(repo.appendDailyCapture(date, "Следующее"));
      }
      assert.deepEqual(dailyCaptures(note()).map(item => item.id), expected);
    } finally {
      release.open();
    }
    await repo.flush();
    await repo.sync();
    const second = new NotesRepository({ async getItem() { return null; }, async setItem() {} }, "other", remote);
    await second.load();
    await second.sync();
    for (const client of [repo, second]) {
      const current = client.getSnapshot();
      const day = current.notes.find(item => item.id === original.id)!;
      assert.deepEqual(dailyCaptures(day).map(item => item.id), expected);
      assert.equal(current.trash.some(item => item.id === target), action === "append");
      if (action === "undo") assert.equal(dailyCaptures(day)[0].noteId, target);
    }
    assert.deepEqual(revisions, [original.revision, original.revision + 1]);
  });
}

test("a meeting link needs its document and every required file, independent of other messages", async () => {
  const { note, repo, remote } = await fixture();
  const initial = repo.appendDailyCapture(date, "Начало");
  const id = uuid();
  repo.createDailyMeeting(date, { id, startedAt: new Date().toISOString(), durationMs: 2000 });
  await repo.flush();
  await repo.sync();
  const photo = uuid();
  remote.list = async () => { throw new Error("offline"); };
  repo.appendPhoto(id, photo);
  await repo.flush();
  await repo.sync();
  let context = {
    photo: changeUpload(uploadList(emptyUploads, []), photo, "confirmed"),
    audio: changeUpload(uploadList(emptyUploads, []), id, "confirmed"),
    checks: new MediaChecks(),
  };
  const state = () => messageDelivery(repo, note(), id, context, assets(note(id).content), note(id));
  assert.equal(state(), "local");
  remote.list = async () => [];
  await repo.sync();
  assert.equal(state(), "confirmed");
  context = { ...context, audio: changeUpload(emptyUploads, id, "sending") };
  assert.equal(state(), "sending");
  context = { ...context, photo: changeUpload(emptyUploads, photo, "server") };
  assert.equal(state(), "failed");
  assert.equal(messageDelivery(repo, note(), initial, context, []), "confirmed");
  context = { ...context, photo: changeUpload(context.photo, photo, "confirmed") };
  assert.equal(state(), "sending");
  context = { ...context, audio: changeUpload(context.audio, id, "confirmed") };
  assert.equal(state(), "confirmed");
});

test("a second workspace checks photo and audio receipts without fetching bodies or crossing accounts", async t => {
  const env = { userId: uuid(), apiOrigin: "https://example.test", token: "disposable" };
  const first = { id: uuid(), kind: "audio" as const };
  const second = { id: uuid(), kind: "photo" as const };
  const third = { id: uuid(), kind: "audio" as const };
  const audio = uploadList(emptyUploads, [third.id]);
  const context = { checks: new MediaChecks(env), audio, photo: uploadList(emptyUploads, []) };
  const calls: string[] = [];
  let ready = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const id = url.split("/").pop()!;
    assert.equal(init.method, "HEAD");
    assert.equal(init.credentials, "omit");
    assert.equal(new Headers(init.headers).get("X-Doompile-User-ID"), env.userId);
    assert.equal(new Headers(init.headers).get("Authorization"), "Bearer disposable");
    calls.push(id);
    if (!ready && id === first.id) return new Response(null, { status: 404 });
    return new Response(null, { headers: {
      ...(id === first.id ? { "ETag": '"' + "a".repeat(64) + '"' } : { "Content-Length": "1200" }),
      "Content-Type": id === first.id ? "audio/mp4" : "image/png",
    } });
  });
  assert.equal(transferState(first, context), "checking");
  const requested = [first, second, third];
  await Promise.all([context.checks.check(requested, context), context.checks.check(requested, context)]);
  assert.deepEqual(calls, [first.id, second.id]);
  assert.equal(transferState(first, context), "failed");
  assert.equal(transferState(second, context), "confirmed");
  assert.equal(transferState(third, context), "local");
  ready = true;
  await context.checks.retry();
  assert.deepEqual(calls, [first.id, second.id, first.id]);
  assert.equal(transferState(first, context), "confirmed");
  const other = new MediaChecks({ ...env, userId: uuid() });
  assert.equal(transferState(first, { ...context, checks: other }), "checking");
});

test("HEAD respects remaining links, Trash, restore and delayed replies without changing the local queue", async t => {
  const asset = { kind: "photo" as const, id: uuid() };
  const makePage = () => ({
    ...newNote(),
    content: { type: "doc", content: [{ type: "photo", attrs: { photoId: asset.id } }] },
  });
  const first = makePage(), second = makePage();
  const context = {
    checks: new MediaChecks({ userId: uuid(), apiOrigin: "https://example.test" }),
    audio: uploadList(emptyUploads, []),
    photo: uploadList(emptyUploads, []),
  };
  const { checks } = context;
  const starting = gate(), delayed = gate();
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++requests === 3) { starting.open(); await delayed.wait; }
    else if (requests > 3) return new Response(null, {
      headers: { "Content-Type": "image/png", "Content-Length": "235" },
    });
    return new Response(null, { status: 404 });
  });
  await checks.check([asset], context);
  assert.equal(checks.unresolved().length, 1);
  checks.retain([first, second], context);
  checks.retain([second], context);
  await checks.retry();
  assert.equal(requests, 2);
  assert.equal(workspaceDelivery("saved", context).status, "error");
  checks.retain([], context);
  await checks.retry();
  assert.equal(requests, 2);
  assert.equal(checks.unresolved().length, 0);
  assert.equal(workspaceDelivery("saved", context).status, "saved");
  const pending = checks.check([asset], context);
  await starting.wait;
  checks.retain([], context);
  const observed: string[] = [];
  const stop = checks.subscribe(() => observed.push(transferState(asset, context)));
  const restored = checks.check(assets(first.content), context);
  delayed.open();
  await Promise.all([pending, restored]);
  stop();
  assert.equal(observed.includes("failed"), false);
  assert.equal(requests, 4);
  assert.equal(checks.unresolved().length, 0);
  assert.equal(transferState(asset, context), "confirmed");
  context.photo = uploadList(emptyUploads, [asset.id]);
  checks.retain([], context);
  await checks.retry();
  assert.equal(workspaceDelivery("saved", context).status, "offline");
  assert.equal(transferState(asset, context), "local");
  assert.equal(context.photo.items.size, 1);
  assert.equal(requests, 4);
});

test("restoring a file as the last HEAD resolves waits for its own receipt", async t => {
  const checks = new MediaChecks({ userId: uuid(), apiOrigin: "https://example.test" });
  const asset = { id: uuid(), kind: "audio" as const };
  const queues = { audio: uploadList(emptyUploads, []), photo: uploadList(emptyUploads, []) };
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++requests === 1 ? new Response(null, { status: 404 }) : new Response(null, {
      headers: { "Content-Type": "audio/mp4", "Content-Length": "256" },
    }));
  let restored: Promise<void> | undefined;
  const unsubscribe = checks.subscribe(() => {
    if (checks.get(asset) !== "absent") return;
    unsubscribe();
    // A view change can schedule work before the previous drain's promise settles.
    queueMicrotask(() => {
      checks.retain([], queues);
      restored = checks.check([asset], queues);
    });
  });
  await checks.check([asset], queues);
  assert.ok(restored);
  await restored;
  assert.equal(requests, 2);
  assert.equal(checks.get(asset), "confirmed");
});

test("receipts use the server MIME aliases and require the exact byte count", () => {
  const id = uuid();
  for (const [type, mimeType] of [
    ["audio/x-m4a", "audio/mp4"], ["audio/m4a", "audio/mp4"], ["audio/mp3", "audio/mpeg"],
    ["audio/wave", "audio/wav"], ["audio/x-wav", "audio/wav"], ["audio/webm;codecs=opus", "audio/webm"],
  ]) {
    const payload = { asset: { id, size: 125, mimeType } };
    verifyUpload(payload, id, type, 125);
    assert.throws(() => verifyUpload(payload, id, type, 124), /receipt/);
    assert.throws(() => verifyUpload(payload, id, "audio/aac", 125), /receipt/);
  }
});

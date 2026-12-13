import { test } from "node:test";
import assert from "node:assert/strict";
import { NotesRepository, type Remote } from "../src/repository";
import { emptyDocument, newNote, uuid, type Storage } from "../src/model";
import { mergeCache, readCache, type Cache } from "../src/cache";
import { RemoteError } from "../src/network";
import { dailyTasks } from "../src/daily";
import { documentText } from "../src/model";

class AtomicStorage implements Storage {
  value: string | null;
  failNext = false;
  private queue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<() => void>();
  constructor(value: Cache | null = null) {
    this.value = value ? JSON.stringify(value) : null;
  }
  async getItem() {
    await this.queue;
    return this.value;
  }
  async setItem(_key: string, value: string) {
    this.value = value;
  }
  updateItem(_key: string, update: (current: string | null) => string) {
    const write = this.queue
      .catch(() => {})
      .then(() => {
        if (this.failNext) {
          this.failNext = false;
          throw new Error("disk full");
        }
        this.value = update(this.value);
        return this.value;
      });
    this.queue = write;
    void write.then(
      () => {
        for (const listener of this.listeners) listener();
      },
      () => {},
    );
    return write;
  }
  subscribe(_key: string, listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
const offline: Remote = {
  async list() {
    throw new Error("offline");
  },
  async put() {
    throw new Error("offline");
  },
};
async function until(predicate: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await Promise.resolve();
  }
  assert.ok(predicate(), "operation settles");
}

test("queued keystrokes from one tab retain the independent paragraph written by another tab", async () => {
  const content = (...lines: string[]) => ({ type: "doc", content: lines.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })) });
  const note = { ...newNote(), title: "Общий план", revision: 1, content: content("Один", "Два", "Три") };
  const disk = new AtomicStorage({ version: 2, notes: [note], pending: [] });
  const a = new NotesRepository(disk, "shared", offline), b = new NotesRepository(disk, "shared", offline);
  await Promise.all([a.load(), b.load()]);
  a.update(note.id, { content: content("Правка A", "Два", "Три") });
  b.update(note.id, { content: content("Один", "Правка B", "Три") });
  b.update(note.id, { content: content("Один", "Правка B дописана", "Три") });
  b.update(note.id, { content: content("Один", "Правка B дописана", "Ещё одна правка B") });
  await until(() => a.getSnapshot().status === "offline" && b.getSnapshot().status === "offline");
  const saved = readCache(disk.value);
  assert.equal(saved.notes.length, 1);
  assert.equal(documentText(saved.notes[0].content), "Правка A\nПравка B дописана\nЕщё одна правка B");
  assert.equal(saved.pending.length, 1);
  assert.equal(saved.pending[0].baseRevision, 1);
  assert.deepEqual(saved.pending[0].baseNote?.content, note.content);
  assert.ok(saved.history?.some(version => documentText(version.note.content).startsWith("Правка A")));
});

test("v2 cache migrates without changing note IDs, pending drafts or the storage key", () => {
  const note = newNote();
  const migrated = readCache(JSON.stringify({ version: 2, notes: [note], pending: [{ note, baseRevision: 0 }] }));
  assert.equal(migrated.version, 3);
  assert.deepEqual(migrated.notes, [note]);
  assert.deepEqual(migrated.pending, [{ note, baseRevision: 0 }]);
  assert.deepEqual(migrated.history, []);
  assert.deepEqual(readCache(null).history, []);
  assert.throws(() => readCache(JSON.stringify({ version: 3, notes: [], pending: [] })));
  assert.throws(() => readCache(JSON.stringify({ ...migrated, history: [{ note: "broken" }] })));
});

test("two offline tabs retain independent durable notes when both initially read an empty cache", async () => {
  const disk = new AtomicStorage();
  const a = new NotesRepository(disk, "same-account", offline),
    b = new NotesRepository(disk, "same-account", offline);
  await Promise.all([a.load(), b.load()]);
  const first = a.create();
  a.update(first, { title: "Из вкладки A" });
  const second = b.create();
  b.update(second, { title: "Из вкладки B" });
  await until(
    () =>
      a.getSnapshot().status === "offline" &&
      b.getSnapshot().status === "offline",
  );
  const reopened = new NotesRepository(disk, "same-account", offline);
  await reopened.load();
  assert.deepEqual(
    reopened
      .getSnapshot()
      .notes.map((n) => n.title)
      .sort(),
    ["Из вкладки A", "Из вкладки B"],
  );
  assert.equal(readCache(disk.value).pending.length, 2);
});

test("concurrent same-note drafts use one note and retain competing variants in history", async () => {
  const note = { ...newNote(), title: "Исходная", revision: 1 };
  const disk = new AtomicStorage({ version: 2, notes: [note], pending: [] });
  const a = new NotesRepository(disk, "same-account", offline),
    b = new NotesRepository(disk, "same-account", offline);
  await Promise.all([a.load(), b.load()]);
  a.update(note.id, { title: "Вариант A" });
  b.update(note.id, { title: "Вариант B" });
  b.update(note.id, { title: "Вариант B дописан" });
  b.update(note.id, { title: "Вариант B полностью дописан" });
  await until(
    () =>
      a.getSnapshot().status === "offline" &&
      b.getSnapshot().status === "offline",
  );
  const saved = readCache(disk.value);
  assert.equal(saved.notes.length, 1);
  assert.equal(saved.notes[0].id, note.id);
  assert.equal(saved.notes[0].title, "Вариант B полностью дописан");
  assert.ok(saved.history?.some(version => version.note.title === "Вариант A"));
  assert.equal(saved.pending.length, 1);
});

test("a queued transaction recovers all local edits after the preceding transaction fails", async () => {
  const disk = new AtomicStorage();
  const repository = new NotesRepository(disk, "same-account");
  await repository.load();
  disk.failNext = true;
  const first = repository.create(),
    second = repository.create();
  await until(() => repository.getSnapshot().status === "saved");
  assert.deepEqual(
    readCache(disk.value)
      .notes.map((n) => n.id)
      .sort(),
    [first, second].sort(),
  );
});

test("separate conflict episodes retain earlier history under the original ID", async () => {
  const note = { ...newNote(), title: "Исходная", revision: 1 };
  const disk = new AtomicStorage({ version: 2, notes: [note], pending: [] });
  const server = new Map([[note.id, note]]);
  let offline = true;
  const remote: Remote = {
    async list() {
      if (offline) throw new Error("offline");
      return [...server.values()];
    },
    async put(incoming, base) {
      if (offline) throw new Error("offline");
      const current = server.get(incoming.id);
      if ((current?.revision ?? 0) !== base)
        return { current: current ?? null };
      const saved = { ...incoming, revision: base + 1 };
      server.set(saved.id, saved);
      return { note: saved };
    },
  };
  const a = new NotesRepository(disk, "same-account", remote),
    b = new NotesRepository(disk, "same-account", remote);
  await Promise.all([a.load(), b.load()]);
  a.update(note.id, { title: "Первый A" });
  b.update(note.id, { title: "Первый B" });
  await until(
    () =>
      a.getSnapshot().status === "offline" &&
      b.getSnapshot().status === "offline",
  );
  await Promise.all([a.sync(), b.sync()]);
  offline = false;
  await a.sync();
  await b.sync();
  const firstHistory = readCache(disk.value).history!;
  assert.ok(firstHistory.some(version => version.note.title === "Первый A"));
  assert.ok(firstHistory.some(version => version.note.title === "Первый B"));
  assert.equal(readCache(disk.value).pending.length, 0);
  offline = true;
  a.update(note.id, { title: "Второй A" });
  b.update(note.id, { title: "Второй B" });
  await until(
    () =>
      a.getSnapshot().status === "offline" &&
      b.getSnapshot().status === "offline",
  );
  const saved = readCache(disk.value);
  assert.equal(saved.notes.length, 1);
  assert.equal(saved.notes[0].id, note.id);
  for (const title of ["Первый A", "Первый B", "Второй A"])
    assert.ok(saved.history?.some(version => version.note.title === title), title);
});

test("an acknowledgement cannot clear a newer pending draft or another note’s queue", () => {
  const note = { ...newNote(), title: "Отправляем", revision: 1 };
  const operation = {
    note,
    baseRevision: 1,
    mutationId: uuid(),
    draftId: uuid(),
  };
  const next = { ...note, title: "Дописываем после отправки" };
  const newer = {
    note: next,
    baseRevision: 1,
    mutationId: uuid(),
    draftId: uuid(),
  };
  const other = newNote();
  const base: Cache = { version: 2, notes: [note], pending: [operation] };
  const ack: Cache = {
    version: 2,
    notes: [{ ...note, revision: 2 }],
    pending: [],
  };
  const current: Cache = {
    version: 2,
    notes: [next, other],
    pending: [newer, { note: other, baseRevision: 0 }],
  };
  const merged = mergeCache(base, ack, current).cache;
  assert.equal(merged.notes.find((n) => n.id === note.id)?.title, next.title);
  assert.equal(
    merged.pending.find((p) => p.note.id === note.id)?.mutationId,
    newer.mutationId,
  );
  assert.equal(
    merged.pending.find((p) => p.note.id === note.id)?.baseRevision,
    2,
  );
  assert.ok(merged.pending.some((p) => p.note.id === other.id));
});

test("storage notifications update another open notebook without replacing its unsent draft", async () => {
  const disk = new AtomicStorage();
  const a = new NotesRepository(disk, "same-account", offline),
    b = new NotesRepository(disk, "same-account", offline);
  const stopA = a.subscribe(() => {}),
    stopB = b.subscribe(() => {});
  try {
    await Promise.all([a.load(), b.load()]);
    a.update(a.create(), { title: "Общая локальная заметка" });
    await until(() =>
      b.getSnapshot().notes.some((n) => n.title === "Общая локальная заметка"),
    );
    b.update(b.create(), { title: "Своя новая заметка" });
    await until(
      () =>
        a.getSnapshot().notes.length === 2 &&
        b.getSnapshot().notes.length === 2,
    );
    assert.equal(readCache(disk.value).pending.length, 2);
  } finally {
    stopA();
    stopB();
  }
});

test("one permanently rejected note leaves its draft queued and does not block valid notes", async () => {
  const bad = { ...newNote(), title: "Слишком большая" },
    good = { ...newNote(), title: "Обычная" };
  let value = JSON.stringify({
    version: 2,
    notes: [bad, good],
    pending: [
      { note: bad, baseRevision: 0 },
      { note: good, baseRevision: 0 },
    ],
  });
  const sent: string[] = [];
  const remote: Remote = {
    async list() {
      return [];
    },
    async put(note, base) {
      sent.push(note.title);
      if (note.title === bad.title)
        throw new RemoteError(413, "Слишком большая заметка.");
      return { note: { ...note, revision: base + 1 } };
    },
  };
  const repository = new NotesRepository(
    {
      async getItem() {
        return value;
      },
      async setItem(_key, next) {
        value = next;
      },
    },
    "account",
    remote,
  );
  await repository.load();
  await repository.sync();
  assert.deepEqual(sent, [bad.title, good.title]);
  assert.equal(repository.getSnapshot().status, "error");
  assert.equal(repository.getSnapshot().error, "Слишком большая заметка.");
  assert.deepEqual(
    readCache(value).pending.map((p) => p.note.id),
    [bad.id],
  );
  await repository.sync();
  assert.deepEqual(
    sent,
    [bad.title, good.title],
    "an unchanged rejected draft waits for an edit or explicit retry",
  );
  assert.equal(repository.getSnapshot().error, "Слишком большая заметка.");
  await repository.retry();
  assert.deepEqual(sent, [bad.title, good.title, bad.title]);
  repository.update(bad.id, { title: "Исправленная" });
  await until(() => repository.getSnapshot().status === "saved");
  assert.equal(readCache(value).pending.length, 0);
});

test("deletion clears a rejected oversized draft and undo retains its original text after acknowledgement and download", async () => {
  const text = "x".repeat(2 * 1024 * 1024 + 128);
  const note = {
    ...newNote(),
    title: "Большая заметка",
    revision: 1,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  };
  let value = JSON.stringify({
    version: 2,
    notes: [note],
    pending: [{ note, baseRevision: 1 }],
  });
  let server = { ...note, content: emptyDocument() };
  const remote: Remote = {
    async list() {
      return [server];
    },
    async put(incoming, base) {
      if (!incoming.deletedAt)
        throw new RemoteError(413, "Слишком большая заметка.");
      server = {
        ...incoming,
        content: emptyDocument(),
        preview: "",
        revision: base + 1,
      };
      return { note: server };
    },
  };
  const repository = new NotesRepository(
    {
      async getItem() {
        return value;
      },
      async setItem(_key, next) {
        value = next;
      },
    },
    "account",
    remote,
  );
  await repository.load();
  await repository.sync();
  assert.equal(repository.getSnapshot().status, "error");
  repository.remove(note.id);
  await until(() => repository.getSnapshot().status === "saved");
  assert.equal(readCache(value).pending.length, 0);
  assert.equal(repository.getSnapshot().notes.length, 0);
  await repository.sync();
  assert.deepEqual(readCache(value).notes[0].content, emptyDocument());
  repository.restore(note.id);
  await until(() => repository.getSnapshot().status === "error");
  const restored = repository.getSnapshot().notes[0];
  assert.equal(restored.title, note.title);
  assert.deepEqual(restored.content, note.content);
  assert.equal(restored.revision, server.revision);
  assert.equal(
    readCache(value).pending[0].note.content.content?.[0].content?.[0].text,
    text,
  );
});


test("two simultaneous quick tasks persist in one queue entry and survive reopening both tabs", async () => {
  const disk = new AtomicStorage();
  const day = "2026-11-28";
  const a = new NotesRepository(disk, "daily", offline), b = new NotesRepository(disk, "daily", offline);
  await Promise.all([a.load(), b.load()]);
  a.addDailyTask(day, "Взять конверт");
  b.addDailyTask(day, "Забрать ключи");
  await until(() => a.getSnapshot().status === "offline" && b.getSnapshot().status === "offline");
  const saved = readCache(disk.value);
  assert.equal(saved.notes.length, 1);
  assert.equal(saved.pending.length, 1);
  assert.deepEqual(saved.notes[0], saved.pending[0].note);
  const reopened = new NotesRepository(disk, "daily", offline);
  await reopened.load();
  assert.deepEqual(dailyTasks(reopened.getSnapshot().notes[0]).map(task => task.text).sort(), ["Взять конверт", "Забрать ключи"]);
});



test("a concurrent merge cannot poison the durable cache with a document over the node limit", () => {
  const base = { ...newNote(), content: { type: "doc", content: Array(19_999).fill({ type: "paragraph" }) } };
  const branch = (text: string): Cache => {
    const content = [...base.content.content];
    content.pop();
    content.pop();
    content.push({ type: "paragraph", content: [{ type: "text", text }] });
    const note = { ...base, content: { ...base.content, content } };
    return { version: 3, notes: [note], pending: [{ note, mutationId: uuid(), baseRevision: 0 }], history: [] };
  };
  const a = branch("Лист A"), b = branch("Лист Б");
  readCache(JSON.stringify(a));
  readCache(JSON.stringify(b));
  const common: Cache = { ...a, notes: [{ ...base, content: { ...base.content, content: base.content.content.slice(2) } }], pending: [] };
  assert.throws(() => mergeCache(common, a, b), /лимит блоков/);
  assert.equal(readCache(JSON.stringify(a)).notes[0].content.content!.length, 19_998);
});

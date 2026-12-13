import { test } from "node:test";
import assert from "node:assert/strict";
import { disconnectedDuringUpload, RemoteError, responseError } from "../src/network";
import { apiRemote } from "../src/remote";
import { emptyDocument, newNote, type Storage } from "../src/model";
import { NotesRepository, type Remote } from "../src/repository";

test("native connection loss can wait, while local and HTTP failures stay actionable", (t) => {
  const product = Object.getOwnPropertyDescriptor(navigator, "product");
  Object.defineProperty(navigator, "product", { configurable: true, value: "ReactNative" });
  t.after(() => {
    if (product) Object.defineProperty(navigator, "product", product);
    else Reflect.deleteProperty(navigator, "product");
  });
  assert.equal(disconnectedDuringUpload(new TypeError("Network request failed")), true);
  assert.equal(disconnectedDuringUpload(new Error("Network request failed")), false);
  assert.equal(disconnectedDuringUpload(new RemoteError(403, "Доступ закрыт.")), false);
  assert.equal(disconnectedDuringUpload(new TypeError("Invalid media")), false);
  assert.equal(disconnectedDuringUpload({ domain: "NSURLErrorDomain", code: -1200 }), false);
  assert.equal(disconnectedDuringUpload(null), false);
});

test("permanent server rejection is a bounded Russian error, not offline state", async () => {
  for (const status of [400, 403, 413, 426]) {
    const error = await responseError(
      Response.json({ error: "Не удалось принять заметку." }, { status }),
    );
    assert.ok(error instanceof RemoteError);
    assert.equal(error.status, status);
    assert.equal(error.message, "Не удалось принять заметку.");
  }
  const unsafe = await responseError(
    Response.json({ error: "<script>Ошибка</script>" }, { status: 413 }),
  );
  assert.match(unsafe.message, /слишком большая/);
  assert.ok(!unsafe.message.includes("<script>"));
});

test("API transport preserves expected account and signals expired authentication", async (t) => {
  const note = newNote();
  let unauthorized = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("X-Doompile-User-ID"), note.id);
      assert.equal(headers.get("Authorization"), "Bearer test-device");
      return Response.json({ error: "Войдите в аккаунт." }, { status: 401 });
    },
  );
  await assert.rejects(
    apiRemote("https://notes.example.test", note.id, "test-device", () => {
      unauthorized++;
    }).list(),
  );
  assert.equal(unauthorized, 1);
});

test("rejected uploads retain the durable draft; network loss has no error banner", async () => {
  for (const failure of [
    new RemoteError(413, "Заметка слишком большая."),
    new Error("network"),
  ]) {
    const note = newNote();
    let value = JSON.stringify({
      version: 2,
      notes: [note],
      pending: [{ note, baseRevision: 0 }],
    });
    const storage: Storage = {
      async getItem() {
        return value;
      },
      async setItem(_key, next) {
        value = next;
      },
    };
    const remote: Remote = {
      async list() {
        return [];
      },
      async put() {
        throw failure;
      },
    };
    const repository = new NotesRepository(storage, "notes", remote);
    await repository.load();
    await repository.sync();
    assert.equal(
      repository.getSnapshot().status,
      failure instanceof RemoteError ? "error" : "offline",
    );
    assert.equal(
      repository.getSnapshot().error,
      failure instanceof RemoteError ? failure.message : null,
    );
    assert.equal(JSON.parse(value).pending[0].note.id, note.id);
    assert.equal(JSON.parse(value).notes[0].id, note.id);
  }
});

test("deleting an oversized draft sends a compact tombstone instead of its rejected body", async (t) => {
  const note = {
    ...newNote(),
    deletedAt: new Date().toISOString(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "x".repeat(2 * 1024 * 1024) }],
        },
      ],
    },
  };
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init?: RequestInit) => {
      const body = String(init?.body);
      assert.ok(body.length < 2048);
      const value = JSON.parse(body);
      assert.deepEqual(value.note.content, emptyDocument());
      assert.equal(value.note.deletedAt, note.deletedAt);
      return Response.json({ note: { ...value.note, revision: 1 } });
    },
  );
  await apiRemote("", note.id).put(note, 0);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { newNote } from "../src/model";
import { archiveFits, checkpoint, mergeHistory } from "../src/history";

test("the local history bound never discards an unpublished conflict branch", () => {
  const note = newNote();
  const pending = Array.from({ length: 25 }, (_, index) =>
    checkpoint({ ...note, title: `Офлайн ${index}` }),
  );
  const published = Array.from({ length: 25 }, (_, index) =>
    checkpoint({ ...note, title: `На сервере ${index}` }, true),
  );
  const history = mergeHistory(pending, published);
  assert.equal(history.filter((version) => !version.published).length, 25);
  assert.equal(history.filter((version) => version.published).length, 20);
  const acknowledged = {
    ...pending[0],
    note: { ...pending[0].note, revision: 17 },
    published: true,
  };
  const merged = mergeHistory([pending[0]], [acknowledged]);
  assert.equal(
    merged.filter((version) => version.note.title === pending[0].note.title)
      .length,
    1,
  );
  assert.ok(
    merged.find((version) => version.note.title === pending[0].note.title)
      ?.published,
  );
});
test("archive limits use actual UTF-8 request bytes and keep oversized branches local", () => {
  const note = newNote();
  const body = (text: string) => ({
    ...note,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  });
  assert.equal(archiveFits(body("x".repeat(1024 * 1024))), true);
  assert.equal(archiveFits(body("я".repeat(1024 * 1024))), false);
  assert.equal(archiveFits(body("📝".repeat(512 * 1024))), false);
  assert.equal(archiveFits(body("x".repeat(2 * 1024 * 1024))), false);
});

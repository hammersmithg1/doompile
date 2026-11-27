import { test } from "node:test";
import assert from "node:assert/strict";
import { newNote, documentText, type Note } from "../src/model";
import { mergeNotes, noteDiff } from "../src/merge";

const at = (second: number) =>
  `2026-11-27T12:00:${String(second).padStart(2, "0")}.000Z`;
const document = (...lines: string[]) => ({
  type: "doc",
  content: lines.map((text) => ({
    type: "paragraph",
    content: [{ type: "text", text }],
  })),
});
const base = (): Note => ({
  ...newNote(),
  title: "План",
  content: document("Купить хлеб", "Позвонить маме", "Погулять"),
  updatedAt: at(0),
  revision: 1,
});

test("adjacent independent lines and title edits merge without changing the note ID", () => {
  const original = base();
  const a = {
    ...original,
    content: document("Купить молоко", "Позвонить маме", "Погулять"),
    updatedAt: at(1),
  };
  const b = {
    ...original,
    title: "План на завтра",
    content: document("Купить хлеб", "Позвонить папе", "Погулять"),
    updatedAt: at(2),
  };
  for (const [left, right] of [
    [a, b],
    [b, a],
  ]) {
    const merged = mergeNotes(original, left, right);
    assert.equal(merged.id, original.id);
    assert.equal(merged.title, b.title);
    assert.equal(
      documentText(merged.content),
      "Купить молоко\nПозвонить папе\nПогулять",
    );
  }
});
test("overlapping lines use edit timestamps while independent lines survive in either upload order", () => {
  const original = base();
  const earlier = {
    ...original,
    content: document("Купить яблоки", "Позвонить бабушке", "Погулять"),
    updatedAt: at(1),
  };
  const later = {
    ...original,
    content: document("Купить молоко", "Позвонить маме", "Погулять"),
    updatedAt: at(9),
  };
  for (const [a, b] of [
    [earlier, later],
    [later, earlier],
  ])
    assert.equal(
      documentText(mergeNotes(original, a, b).content),
      "Купить молоко\nПозвонить бабушке\nПогулять",
    );
});
test("paragraph insertion and deletion do not overwrite edits outside their ranges", () => {
  const original = base();
  const a = {
    ...original,
    content: document(
      "Вступление",
      "Купить хлеб",
      "Позвонить маме",
      "Погулять",
    ),
    updatedAt: at(1),
  };
  const b = {
    ...original,
    content: document("Купить хлеб", "Позвонить папе"),
    updatedAt: at(2),
  };
  assert.equal(
    documentText(mergeNotes(original, a, b).content),
    "Вступление\nКупить хлеб\nПозвонить папе",
  );
});
test("inserting at a changed line boundary preserves both edits, including between adjacent replacements", () => {
  const original = base();
  for (const inserted of [
    document("Новая строка", "Купить хлеб", "Позвонить маме", "Погулять"),
    document("Купить хлеб", "Новая строка", "Позвонить маме", "Погулять"),
  ]) {
    const a = { ...original, content: inserted, updatedAt: at(1) };
    const b = {
      ...original,
      content: document("Купить молоко", "Позвонить папе", "Погулять"),
      updatedAt: at(2),
    };
    for (const [left, right] of [
      [a, b],
      [b, a],
    ]) {
      const text = documentText(mergeNotes(original, left, right).content);
      assert.ok(text.includes("Новая строка"));
      assert.ok(text.includes("Купить молоко"));
      assert.ok(text.includes("Позвонить папе"));
    }
  }
});
test("nested lists retain rich formatting and merge separate list items", () => {
  const original = base();
  const list = (one: string, two: string) => ({
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: [one, two].map((text) => ({
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text, marks: [{ type: "bold" }] }],
            },
          ],
        })),
      },
    ],
  });
  original.content = list("Первое", "Второе");
  const a = {
    ...original,
    content: list("Новое первое", "Второе"),
    updatedAt: at(1),
  };
  const b = {
    ...original,
    content: list("Первое", "Новое второе"),
    updatedAt: at(2),
  };
  assert.deepEqual(
    mergeNotes(original, a, b).content,
    list("Новое первое", "Новое второе"),
  );
});
test("hard breaks and code-block newlines are separate merge lines", () => {
  for (const type of ["paragraph", "codeBlock"]) {
    const make = (a: string, b: string) => ({
      type: "doc",
      content: [
        {
          type,
          content:
            type === "codeBlock"
              ? [{ type: "text", text: `${a}\n${b}` }]
              : [
                  { type: "text", text: a },
                  { type: "hardBreak" },
                  { type: "text", text: b },
                ],
        },
      ],
    });
    const original = { ...base(), content: make("a", "b") };
    const result = mergeNotes(
      original,
      { ...original, content: make("A", "b"), updatedAt: at(1) },
      { ...original, content: make("a", "B"), updatedAt: at(2) },
    );
    const nodes = result.content.content![0].content!;
    assert.equal(
      nodes
        .map((node) => (node.type === "hardBreak" ? "\n" : node.text))
        .join(""),
      "A\nB",
    );
  }
});
test("a same-line conflict picks a whole variant rather than combining incompatible words", () => {
  const original = base();
  const a = {
    ...original,
    content: document("Не покупать хлеб", "Позвонить маме", "Погулять"),
    updatedAt: at(3),
  };
  const b = {
    ...original,
    content: document("Купить тёмный хлеб", "Позвонить маме", "Погулять"),
    updatedAt: at(4),
  };
  assert.equal(
    documentText(mergeNotes(original, a, b).content).split("\n")[0],
    "Купить тёмный хлеб",
  );
  const equalTime = { ...a, updatedAt: b.updatedAt };
  assert.deepEqual(
    mergeNotes(original, equalTime, b),
    mergeNotes(original, b, equalTime),
  );
});
test("concurrent deletion versus editing chooses the later timestamp", () => {
  const original = base();
  const deleted = { ...original, updatedAt: at(5), deletedAt: at(5) };
  const earlier = { ...original, title: "Ранняя правка", updatedAt: at(4) };
  const later = { ...original, title: "Поздняя правка", updatedAt: at(6) };
  assert.equal(mergeNotes(original, earlier, deleted).deletedAt, at(5));
  assert.equal(mergeNotes(original, later, deleted).deletedAt, null);
});
test("history diff includes full changed lines and title", () => {
  const current = base(),
    previous = {
      ...current,
      title: "Прежний план",
      content: document("Купить яблоки", "Позвонить маме", "Погулять"),
    };
  const diff = noteDiff(current, previous);
  assert.ok(
    diff.some((line) => line.kind === "added" && line.text === "Прежний план"),
  );
  assert.ok(
    diff.some((line) => line.kind === "removed" && line.text === "Купить хлеб"),
  );
  assert.ok(
    diff.some((line) => line.kind === "same" && line.text === "Позвонить маме"),
  );
});

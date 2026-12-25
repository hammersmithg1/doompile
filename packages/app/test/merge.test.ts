import { test } from "node:test";
import assert from "node:assert/strict";
import { newNote, documentText, type Note } from "../src/model";
import { mergeNotes, noteDiff } from "../src/merge";
import { pageDocument } from "../src/task-pages";
import { noteProperties, type NoteProperty } from "../src/properties";

const at = (second: number) =>
  `2026-11-27T12:00:${String(second).padStart(2, "0")}.000Z`;

test("Independent field edits, renames, additions and removals merge by stable ID", () => {
  const task = newNote();
  const first: NoteProperty = { id: newNote().id, name: "Стоимость", kind: "number", value: 100 };
  const second: NoteProperty = { id: newNote().id, name: "Оплачено", kind: "checkbox", value: false };
  const third: NoteProperty = { id: newNote().id, name: "Отдел", kind: "note", value: newNote().id };
  const fourth: NoteProperty = { id: newNote().id, name: "Код", kind: "text", value: "АБ" };
  const page = (second: number, properties: NoteProperty[]) => ({
    ...task, content: pageDocument("Заказ", { properties }), title: "Заказ", updatedAt: at(second),
  });
  const base = page(1, [first, second]);
  const phone = page(2, [{ ...first, value: 0 }, third]);
  const mac = page(3, [{ ...first, name: "Цена" }, second, fourth]);
  const merged = mergeNotes(base, phone, mac);
  assert.deepEqual(merged, mergeNotes(base, mac, phone));
  assert.deepEqual(noteProperties(merged), [{ ...first, name: "Цена", value: 0 }, fourth, third]);
});

test("the first offline open of the same checkbox never replaces details from another device", () => {
  const task = newNote();
  const title = "Забрать ключи";
  const attrs = { taskSourceId: newNote().id, taskSourceItem: task.id, taskOnly: true };
  const page = (second: number, body?: string): Note => {
    const content = pageDocument(title, attrs);
    if (body) content.content![1].content = [{ type: "text", text: body }];
    return { ...task, title, content, updatedAt: at(second) };
  };
  const phone = page(1, "У консьержа");
  phone.content.attrs!.taskStatus = "doing";
  const empty = page(2);
  for (const [a, b] of [[phone, empty], [empty, phone]]) {
    const result = mergeNotes(null, a, b);
    assert.equal(documentText(result.content), "Забрать ключи\nУ консьержа");
    assert.equal(result.content.attrs?.taskStatus, "doing");
  }
  const desktop = page(3, "После 19 часов");
  desktop.content.content![0].attrs!.indent = 0;
  const merged = mergeNotes(null, phone, desktop);
  assert.deepEqual(mergeNotes(null, desktop, phone), merged);
  assert.equal(documentText(merged.content), "Забрать ключи\nУ консьержа\nПосле 19 часов");
  assert.deepEqual(mergeNotes(null, phone, merged).content, merged.content);
});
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


test("filing messages from two devices preserves both blocks, shared suffixes and the normal paragraph order", () => {
  const original = base();
  const file = (id: string, text: string, tick: number) => ({
    ...original, updatedAt: at(tick),
    content: { ...original.content, content: [
      ...original.content.content!,
      { ...document(text).content[0], attrs: { captureId: id, capturedAt: at(tick) } },
      { type: "paragraph" },
    ] },
  });
  const a = file(newNote().id, "С телефона", 2), b = file(newNote().id, "С компьютера", 3);
  const merged = mergeNotes(original, a, b);
  assert.deepEqual(merged, mergeNotes(original, b, a));
  assert.deepEqual(merged.content.content!.slice(-3), [
    a.content.content.at(-2), b.content.content.at(-2), { type: "paragraph" },
  ]);
  assert.deepEqual(mergeNotes(original, a, merged).content, merged.content);
  const paragraph = (text: string, tick: number) => ({
    ...original, updatedAt: at(tick),
    content: { type: "doc", content: [...original.content.content!, ...document(text).content] },
  });
  const result = mergeNotes(original, paragraph("Один", 4), paragraph("Два", 5));
  assert.equal(documentText(result.content), documentText(original.content) + "\nОдин\nДва");
});

test("concurrent discussion and agent result survive in time order beside an independent body edit", () => {
  const base = { ...newNote(), content: pageDocument("План") };
  const entry = (index: number) => ({ id: newNote().id, at: at(index), kind: "comment", author: "me", text: "Запись " + index });
  const a = entry(1), b = { ...entry(2), kind: "result", author: "agent" };
  const left = { ...base, content: { ...base.content, attrs: { ...base.content.attrs, activity: [a] } }, updatedAt: at(4) };
  const right = { ...base, content: { ...base.content, attrs: { ...base.content.attrs, activity: [b] }, content: [
    base.content.content![0], { type: "paragraph", content: [{ type: "text", text: "Описание" }] },
  ] }, updatedAt: at(3) };
  for (const merged of [mergeNotes(base, left, right), mergeNotes(base, right, left)]) {
    assert.deepEqual(merged.content.attrs?.activity, [a, b]);
    assert.equal(merged.preview, "Описание");
    assert.deepEqual(mergeNotes(base, left, merged).content.attrs?.activity, [a, b]);
  }
});

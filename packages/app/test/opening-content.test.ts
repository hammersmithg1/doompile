import { test } from "node:test";
import assert from "node:assert/strict";
import type { JSONContent } from "@tiptap/core";
import { openingBlocks, opensAtEnd } from "../src/opening-content";
import { documentText } from "../../editor/src/content";

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const day = (content: JSONContent[]) => ({ type: "doc", content });

test("the loading backdrop stops at a board or file instead of reflowing the text around it", () => {
  for (const block of [
    { type: "taskList", attrs: { board: true }, content: [{ type: "taskItem", content: [paragraph("Строка")] }] },
    { type: "attachment" },
  ]) {
    const doc = day([paragraph("Название"), block, paragraph("Продолжение")]);
    assert.deepEqual(openingBlocks(doc, false).blocks.map(documentText), ["Название"]);
    assert.deepEqual(openingBlocks(doc, true).blocks.map(documentText), ["Продолжение"]);
    assert.equal(doc.content.length, 3);
  }
});

test("a swipe or link to a single photo starts at the top, a filed message at the bottom", () => {
  const picture = { type: "photo", attrs: { photoId: "image", captureId: "saved" } };
  const blank = { type: "paragraph" };
  assert.equal(opensAtEnd(day([picture, blank]), false, [0]), false);
  assert.equal(opensAtEnd(day([picture]), false, [0]), false);
  const filed = day([paragraph("Вводная"), picture, blank]);
  assert.equal(opensAtEnd(filed, false, [1]), true);
  assert.equal(opensAtEnd(filed, false, [1, 0]), false);
  assert.equal(opensAtEnd(filed, false), false);
  assert.equal(opensAtEnd(day([paragraph("Черновик"), blank]), true, [0]), true);
});

test("opening a checklist keeps the task metadata, rich text and line breaks in document order", () => {
  const doc = day([
    { type: "taskList", content: [{
      type: "taskItem", attrs: { checked: true, taskId: "k" },
      content: [{ type: "paragraph", attrs: { indent: 1 }, content: [
        { type: "text", text: "Сделать ", marks: [{ type: "bold" }] },
        { type: "text", text: "перерыв" }, { type: "hardBreak" }, { type: "text", text: "в 12" },
      ] }],
    }] },
    paragraph("Взять велосипед"),
  ]);
  const before = JSON.stringify(doc);
  for (const tail of [false, true]) {
    const { visible, blocks } = openingBlocks(doc, tail);
    assert.ok(visible);
    assert.equal(JSON.stringify(blocks), JSON.stringify(doc.content));
    assert.equal(documentText(day(blocks)), "Сделать перерыв\nв 12\nВзять велосипед");
  }
  assert.equal(JSON.stringify(doc), before);
  assert.equal(openingBlocks(day([{ type: "paragraph" }]), false).visible, false);
});

test("large lists are bounded even when the editor opens at the very end", () => {
  const list = { type: "orderedList", attrs: { start: 5 }, content: Array.from({ length: 3000 }, (_, i) =>
    ({ type: "listItem", content: [paragraph(String(i))] })) };
  const doc = day([paragraph("Вводная"), list, paragraph("Финал")]);
  const head = openingBlocks(doc, false);
  assert.equal(head.blocks[1].content?.length, 31);
  assert.equal(documentText(head.blocks[1].content![0]), "0");
  const tail = openingBlocks(doc, true);
  assert.equal(tail.first, 1);
  assert.equal(tail.blocks[0].attrs?.start, 2974);
  assert.equal(documentText(tail.blocks[0].content![0]), "2969");
  assert.equal(documentText(tail.blocks[1]), "Финал");
  assert.equal(list.attrs.start, 5);
});

test("a long note clips a partial emoji without losing the nearest photo or the caret", () => {
  const picture = (photoId: string) => ({ type: "photo", attrs: { photoId, caption: "Подпись" } });
  const doc = day([picture("x"), paragraph("a".repeat(1999) + "📷" + "b".repeat(1999)), picture("y")]);
  for (const tail of [false, true]) {
    const result = openingBlocks(doc, tail);
    assert.equal(result.photoId, tail ? "y" : "x");
    assert.equal(documentText(result.blocks[tail ? 0 : 1]), (tail ? "b" : "a").repeat(1999));
  }
});

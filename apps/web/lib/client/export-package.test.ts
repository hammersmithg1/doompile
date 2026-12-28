import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { newNote, uuid } from "../../../../packages/app/src/model";
import type { ActivityEntry } from "../../../../packages/app/src/activity";
import { exportPackage } from "./export-package";

test("Portable exports include ticket activity and one copy of each requested attachment", async () => {
  const csv = { fileId: uuid(), name: "План [2].csv", size: 3 };
  const unknown = { fileId: uuid(), name: "Артефакт.html", size: 3 };
  const note = newNote();
  const at = note.createdAt;
  const entries: ActivityEntry[] = [
    { id: uuid(), author: "me", at, kind: "status", from: "todo", to: "doing" },
    { id: uuid(), author: "agent", name: "Агент 1", at, kind: "result", text: "Готово", files: [csv, unknown] },
  ];
  note.content = {
    type: "doc", attrs: { editorVersion: 2, taskStatus: "doing", activity: entries },
    content: [{ type: "attachment", attrs: csv }],
  };
  const reads: string[] = [];
  const snapshot = async (include: boolean) => {
    const blob = await exportPackage([note], {
      async get() { throw new Error("unexpected image"); },
      async attachment(file) {
        reads.push(file.fileId);
        return "data:application/octet-stream;base64,YWJj";
      },
    }, "test", include, () => {});
    const zip = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    return { zip, md: strFromU8(zip["notes/" + note.id + ".md"]), json: JSON.parse(strFromU8(zip["notes.json"])) };
  };
  const plain = await snapshot(false);
  assert.deepEqual(reads, []);
  assert.match(plain.md, /Готово/);
  assert.match(plain.md, /К выполнению → В работе/);
  assert.doesNotMatch(plain.md, /media\//);
  assert.deepEqual(plain.json.notes[0].content.attrs.activity, entries);
  const full = await snapshot(true);
  assert.deepEqual(reads, [csv.fileId, unknown.fileId]);
  assert.ok(full.md.includes("[План \\[2\\].csv](../media/" + csv.fileId + ".csv)"));
  assert.match(full.md, /Агент 1.*Результат/);
  assert.equal(full.json.media[unknown.fileId], "media/" + unknown.fileId + ".bin");
  for (const id of reads) assert.equal(strFromU8(full.zip[full.json.media[id]]), "abc");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeNotes } from "../src/merge";
import { NotesRepository } from "../src/repository";
import {
  documentText,
  type RecordingMetadata,
  type Storage,
} from "../src/model";
import {
  dailyBodyDocument,
  dailyCaptures,
  dailyNoteDate,
  meetingRecordingNode,
} from "../src/daily";

const day = "2026-11-29";
const recording: RecordingMetadata = {
  id: "88d32ab8-f108-45d9-a71d-4aecc8a98545",
  startedAt: "2026-11-29T10:30:00.000Z",
  durationMs: 45_000,
  title: "Планирование",
};
function memory() {
  let value: string | null = null;
  const writes: string[] = [];
  const storage: Storage = {
    async getItem() {
      return value;
    },
    async setItem(_key, next) {
      writes.push(next);
      value = next;
    },
  };
  return { storage, writes };
}

test("a meeting note and its inbox reference are written atomically and delivery retries remain idempotent after restart", async () => {
  const { storage, writes } = memory();
  const repo = new NotesRepository(storage, "recordings");
  await repo.load();
  assert.equal(repo.createDailyMeeting(day, recording), recording.id);
  await repo.flush();
  assert.equal(writes.length, 1);
  const snapshot = JSON.parse(writes[0]);
  assert.equal(snapshot.notes.length, 2);
  assert.equal(snapshot.pending.length, 2);
  const meeting = snapshot.notes.find(
    (note: { id: string }) => note.id === recording.id,
  );
  assert.equal(meeting.title, "Планирование");
  assert.equal(meeting.content.content[0].attrs.audioId, recording.id);
  assert.equal(
    dailyNoteDate(meeting),
    null,
    "meetings are ordinary editable notes",
  );
  const daily = snapshot.notes.find(
    (note: { id: string }) => note.id !== recording.id,
  );
  assert.equal(dailyNoteDate(daily), day);
  const capture = dailyCaptures(daily)[0];
  assert.equal(capture.kind, "meeting");
  assert.equal(capture.noteId, recording.id);
  assert.equal(capture.durationMs, 45_000);
  assert.equal(capture.text, "Планирование");
  assert.deepEqual(dailyBodyDocument(daily).content, [{ type: "paragraph" }]);
  const restarted = new NotesRepository(storage, "recordings");
  await restarted.load();
  assert.equal(
    restarted.createDailyMeeting("2026-11-30", recording),
    recording.id,
  );
  await restarted.flush();
  assert.equal(
    writes.length,
    1,
    "replayed deliveries do not create another day or overwrite notes",
  );
  restarted.update(recording.id, {
    content: {
      type: "doc",
      attrs: { editorVersion: 2 },
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Переписал заметку и удалил блок встречи" },
          ],
        },
      ],
    },
  });
  await restarted.flush();
  const rewritten = writes.length;
  assert.equal(restarted.createDailyMeeting(day, recording), recording.id);
  await restarted.flush();
  assert.equal(
    writes.length,
    rewritten,
    "the imported note ID remains a receipt after its meeting block is deleted",
  );
  restarted.remove(recording.id);
  await restarted.flush();
  const count = writes.length;
  restarted.createDailyMeeting(day, recording);
  await restarted.flush();
  assert.equal(
    writes.length,
    count,
    "a stale Watch transfer cannot resurrect an intentionally deleted meeting",
  );
});

test("voice messages remain separate daily blocks and survive body edits, restart and repeated import", async () => {
  const { storage } = memory();
  const repo = new NotesRepository(storage, "voice");
  await repo.load();
  assert.equal(repo.appendDailyVoice(day, recording), recording.id);
  repo.updateDailyBody(day, {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "План дня" }] },
    ],
  });
  await repo.flush();
  const restarted = new NotesRepository(storage, "voice");
  await restarted.load();
  assert.equal(
    restarted.appendDailyVoice("2026-11-30", recording),
    recording.id,
  );
  await restarted.flush();
  assert.equal(restarted.getSnapshot().notes.length, 1);
  const note = restarted.getSnapshot().notes[0];
  assert.equal(dailyCaptures(note).length, 1);
  assert.equal(dailyCaptures(note)[0].kind, "audio");
  assert.equal(dailyCaptures(note)[0].audioId, recording.id);
  assert.equal(dailyCaptures(note)[0].text, "Голосовое сообщение");
  assert.equal(documentText(dailyBodyDocument(note)), "План дня");
});

test("resuming a nested meeting preserves manual notes and every previous audio segment without duplicate history mutations", async () => {
  const { storage, writes } = memory();
  const repo = new NotesRepository(storage, "meeting-resume");
  await repo.load();
  const noteId = repo.create();
  const meeting = meetingRecordingNode(recording);
  meeting.content = [
    { type: "paragraph", content: [{ type: "text", text: "Ручные заметки" }] },
  ];
  repo.update(noteId, {
    content: {
      type: "doc",
      attrs: { editorVersion: 2 },
      content: [{ type: "blockquote", content: [meeting] }],
    },
  });
  await repo.flush();
  const resumed = {
    ...recording,
    id: "8b2c12b4-dbe5-42c0-aea1-0f4ff1777365",
    startedAt: "2026-11-29T11:00:00.000Z",
    durationMs: 65_000,
    title: "Не заменять заголовок",
    status: "interrupted" as const,
  };
  assert.equal(
    repo.attachMeetingRecording(noteId, recording.id, resumed),
    true,
  );
  await repo.flush();
  const current = repo.getSnapshot().notes[0].content.content![0].content![0];
  assert.equal(current.attrs!.title, "Планирование");
  assert.equal(current.attrs!.audioId, resumed.id);
  assert.equal(current.attrs!.status, "interrupted");
  assert.equal(current.content![0].content![0].text, "Ручные заметки");
  const archivedAudio = current.content!.filter(
    (node) => node.type === "audio",
  );
  assert.equal(archivedAudio.length, 1);
  assert.equal(archivedAudio[0].attrs!.audioId, recording.id);
  assert.equal(archivedAudio[0].attrs!.durationMs, recording.durationMs);
  const count = writes.length;
  assert.equal(
    repo.attachMeetingRecording(noteId, recording.id, resumed),
    true,
  );
  await repo.flush();
  assert.equal(writes.length, count);
  assert.equal(
    repo.attachMeetingRecording(noteId, recording.id, recording),
    true,
  );
  await repo.flush();
  assert.equal(
    writes.length,
    count,
    "a replayed older segment cannot replace the current recording",
  );
  assert.equal(
    repo.attachMeetingRecording(noteId, "missing-block", recording),
    false,
  );
  assert.equal(
    repo.attachMeetingRecording("missing-note", recording.id, recording),
    false,
  );
});

test("recording validation refuses bad metadata and flush never acknowledges a failed local write", async () => {
  const { storage } = memory();
  const repo = new NotesRepository(storage, "validation");
  await repo.load();
  for (const invalid of [
    { ...recording, id: "bad" },
    { ...recording, durationMs: -1 },
    { ...recording, durationMs: NaN },
    { ...recording, startedAt: "yesterday" },
  ]) {
    assert.throws(() => repo.createDailyMeeting(day, invalid));
    assert.throws(() => repo.appendDailyVoice(day, invalid));
  }
  assert.equal(repo.getSnapshot().notes.length, 0);
  const failed = new NotesRepository(
    {
      async getItem() {
        return null;
      },
      async setItem() {
        throw new Error("disk full");
      },
    },
    "failed-write",
  );
  await failed.load();
  failed.createDailyMeeting(day, recording);
  await assert.rejects(() => failed.flush(), /disk full/);
  assert.equal(failed.getSnapshot().status, "error");
});


test("concurrent recording continuations keep both takes and exactly one copy of the previous segment", async () => {
  const { storage } = memory();
  const repo = new NotesRepository(storage, "meeting");
  await repo.load();
  const id = repo.createDailyMeeting(day, recording);
  await repo.flush();
  const original = repo.getSnapshot().notes.find(note => note.id === id)!;
  const branch = async (second: boolean) => {
    const disk = memory().storage;
    await disk.setItem("meeting", (await storage.getItem("meeting"))!);
    const client = new NotesRepository(disk, "meeting");
    await client.load();
    const startedAt = second ? "2026-11-29T11:02:00.000Z" : "2026-11-29T11:01:00.000Z";
    const next = {
      ...recording, startedAt,
      id: second ? "6b757aac-8876-4bfc-8782-67f384d4fa5a" : "be746d4f-26b8-4884-8e26-73447d63b416",
      status: second ? "ready" as const : "interrupted" as const,
      durationMs: second ? recording.durationMs : 3421,
    };
    assert.ok(client.attachMeetingRecording(id, recording.id, next));
    await client.flush();
    return { ...client.getSnapshot().notes.find(note => note.id === id)!, updatedAt: startedAt };
  };
  const a = await branch(false), b = await branch(true);
  const merged = mergeNotes(original, a, b);
  assert.deepEqual(merged, mergeNotes(original, b, a));
  const block = merged.content.content![0];
  assert.deepEqual(block.attrs, b.content.content![0].attrs);
  const segments = block.content!.filter(node => node.type === "audio");
  assert.deepEqual(segments.map(node => node.attrs!.audioId), [recording.id, a.content.content![0].attrs!.audioId]);
  assert.equal(segments[1].attrs!.durationMs, 3421);
  assert.deepEqual(mergeNotes(original, merged, a).content, merged.content);
});

import { test } from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { strToU8, strFromU8, zipSync } from "fflate";
import { Input, BufferSource, OGG, MP4, EncodedPacketSink } from "mediabunny";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { TaskList, TaskItem } from "@tiptap/extension-list";
import { BlockDocument } from "../../../../packages/editor/src/blocks";
import { Photo, Audio, Meeting, MeetingLink, NoteLink } from "../../../../packages/editor/src/media";
import { documentText, type Storage } from "../../../../packages/app/src/model";
import { library } from "../../../../packages/app/src/library";
import { dailyCaptures } from "../../../../packages/app/src/daily";
import { calendarEntries, exportCalendar } from "./calendar";
import { collectFiles, relativePath } from "./import-archive";
import { csvBlocks } from "./import-markdown";
import { inspectImport, preparePictures } from "./import-package";
import { agendaIndex } from "../../../../packages/app/src/agenda";
import { NotesRepository } from "../../../../packages/app/src/repository";
import { parseNote } from "../server/notes";

const schema = getSchema([
  StarterKit,
  TaskList,
  TaskItem.configure({ nested: true }),
  BlockDocument,
  Audio,
  Meeting,
  MeetingLink,
  NoteLink,
  Photo,
]);
const archive = (files: Record<string, string>) =>
  new File(
    [
      zipSync(
        Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(value)])),
      ).slice().buffer,
    ],
    "notes.zip",
  );
const input = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "BEGIN:VEVENT",
  "UID:plan",
  "SUMMARY:Неделя",
  "DTSTART:20261109T100000",
  "DTEND:20261109T104500",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=6",
  "EXDATE:20261111T100000",
  "DESCRIPTION:Вопросы\\nКонтекст",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:plan",
  "RECURRENCE-ID:20261116T100000",
  "SUMMARY:Перенос",
  "DTSTART:20261117T103000",
  "DURATION:PT30M",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:holiday",
  "SUMMARY:Выходной",
  "DTSTART;VALUE=DATE:20261121",
  "DTEND;VALUE=DATE:20261122",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("Notion zip preserves hierarchy, local attachments and page links without evaluating exported HTML", async () => {
  const parent = "Поход 12345678123456781234567812345678";
  const child = parent + "/Маршрут 76543210765432107654321076543210.md";
  const sample = archive({
    [parent + ".md"]:
      "# Поход\n\n- [ ] Собрать **рюкзак**\n  - [x] Билеты\n\n[Гора](" +
      encodeURI(child) +
      ")\n\n![Тропа](" +
      encodeURI(parent) +
      "/1.png)\n\n[опасная](javascript:alert)\n\n![другое](https://example.org/a)\n\n<aside>Текст</aside>",
    [child]: "# Тропа\n\n> Крутой подъём\n\n[Ссылка](https://example.org/path)",
    [parent + "/1.png"]: "png",
    "Снаряжение.csv": 'Имя,Количество\n"Ботинки, синие",1\n"Синий\nрюкзак",1',
    "other.mov": "unread",
  });
  const result = await inspectImport([sample], []);
  assert.equal(result.notes.length, 3);
  assert.equal(result.images.size, 1);
  assert.ok(result.problems >= 3);
  const a = result.notes.find((n) => n.title === "Поход")!,
    b = result.notes.find((n) => n.title === "Тропа")!;
  assert.equal(b.content.attrs?.parentId, a.id);
  assert.equal(a.content.content?.find((n) => n.type === "noteLink")?.attrs?.noteId, b.id);
  assert.match(documentText(a.content), /Текст/);
  assert.ok(!JSON.stringify(a).includes("javascript:"));
  assert.deepEqual(
    library(result.notes).tasks.map((t) => t.checked),
    [false, true],
  );
  const duplicate = await inspectImport([sample], result.notes);
  assert.equal(duplicate.notes.length, 0);
  assert.equal(duplicate.images.size, 0);
  assert.equal(duplicate.duplicates, 3);
  for (const n of result.notes) {
    schema.nodeFromJSON(n.content).check();
    parseNote(n, n.id);
  }
  assert.equal(csvBlocks('Имя\n"красный, синий"', "Вещи").length, 3);
});

test("paths are confined to the virtual export and oversized archives are bounded during decompression", async () => {
  assert.equal(relativePath("Каталог/Текст.md", "../img%20test.png"), "img test.png");
  assert.equal(relativePath("Текст.md", "%2e%2e/other"), null);
  assert.equal(relativePath("Текст.md", "https://example.com/image.jpg"), null);
  await assert.rejects(collectFiles([archive({ "../page.md": "hello" })], () => {}));
  await assert.rejects(collectFiles([archive({ "page.md": "a".repeat(2200000) })], () => {}));
});

test("validate ZIP directory and checksums, including wrapped exports and stored data", async () => {
  const buffer = zipSync({ "Архив.md": strToU8("Hello World") }, { level: 0 });
  const read = (content: Uint8Array) =>
    collectFiles([new File([content.slice().buffer], "part.zip")], () => {});
  assert.equal((await read(zipSync({ "Part-1.zip": buffer }))).files.size, 1);
  await assert.rejects(read(buffer.subarray(0, buffer.length - 9)), /повреждён/);
  const bytes = buffer.slice();
  bytes[bytes.indexOf(72, 30)] ^= 1;
  await assert.rejects(read(bytes), /повреждён/);
  const bad = buffer.slice();
  const end = bad.length - 22;
  const view = new DataView(bad.buffer);
  const central = view.getUint32(end + 16, true);
  bad[central + 16] ^= 1;
  await assert.rejects(read(bad), /повреждён/);
});

test("a Telegram export cannot import files or secondary manifests from other conversations", async () => {
  const post = { type: "message", id: 8, date: "2026-10-10T09:00:00", text: "Снимок" };
  const manifest = JSON.stringify({
    chats: {
      list: [
        {
          type: "saved_messages",
          id: 1,
          messages: [
            { ...post, photo: "chats/1/photos/1.png" },
            { ...post, id: 9, text: "Подпись", photo: "from-notion.png" },
          ],
        },
        { type: "private_group", id: 2, messages: [{ ...post, photo: "chats/2/photos/2.png" }] },
      ],
    },
  });
  const result = await inspectImport(
    [
      archive({
        "Export/chats/2/files/message.txt": "Личное письмо",
        "Export/chats/2/files/work.md": "# Участники",
        "Export/chats/2/files/План.csv": "Приватная таблица",
        "Export/chats/2/files/встреча.ics": input,
        "Export/chats/2/files/result.json": JSON.stringify({
          type: "saved_messages",
          id: 3,
          messages: [post],
        }),
        "Export/chats/1/photos/1.png": "good",
        "Export/chats/2/photos/2.png": "ignored",
        "Export/result.json": manifest,
      }),
      archive({
        "Page.md": "# Заметка\n\n![Картинка](Export/chats/1/photos/1.png)",
        "Export/from-notion.png": "not a Telegram picture",
      }),
      new File(["Отдельный текст"], "Дневник.txt"),
    ],
    [],
  );
  assert.equal(result.notes.length, 2);
  assert.equal(result.meetings, 0);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].node.type, "photo");
  assert.notEqual(result.messages[1].node.type, "photo");
  assert.equal(result.images.size, 1);
  assert.equal([...result.images.values()][0].length, 1);
  assert.doesNotMatch(JSON.stringify(result), /письмо|Участники|Приватная таблица|files\/|чужая/);
});

test("photo preview keeps captions, warns on damaged files, and drops empty messages", async () => {
  const file = archive({
    "Page.md": "# Page\n\n![Карта](miss.png)",
    "miss.png": "corrupt",
  });
  const messenger = archive({
    "picture.png": "corrupt",
    "result.json": JSON.stringify({
      type: "saved_messages",
      id: 2,
      messages: ["Подпись", ""].map((text, id) => ({
        type: "message",
        text,
        id,
        date: "2026-09-10T12:00:00",
        photo: "picture.png",
      })),
    }),
  });
  const result = await inspectImport([file, messenger], []);
  await preparePictures(
    result,
    () => {},
    async () => {
      throw new Error("bad picture");
    },
  );
  assert.equal(result.images.size, 0);
  assert.equal(result.files.size, 0);
  assert.equal(result.messages.length, 1);
  assert.equal(documentText(result.messages[0].node), "Подпись");
  assert.match(documentText(result.notes[0].content), /Карта/);
  assert.equal(result.problems, 2);
  schema.nodeFromJSON(result.notes[0].content).check();
  parseNote(result.notes[0], result.notes[0].id);
});

test("iCalendar events include timed, all-day, bounded multi-day repetition, exclusions and overrides", async () => {
  const result = await inspectImport([new File([input], "Расписание.ics")], []);
  assert.deepEqual(result.warnings, []);
  assert.equal(result.meetings, 3);
  const index = agendaIndex(result.notes);
  assert.equal(index.on("2026-11-09")[0]?.time, "10:00");
  assert.equal(index.on("2026-11-09")[0]?.minutes, 45);
  assert.equal(index.on("2026-11-11").length, 0);
  assert.equal(index.on("2026-11-16").length, 0);
  assert.equal(index.on("2026-11-17")[0]?.time, "10:30");
  assert.equal(index.on("2026-11-18").length, 1);
  assert.equal(index.on("2026-11-21")[0]?.minutes, 1440);
  assert.equal(index.on("2026-11-25").length, 1);
  assert.equal(index.on("2026-11-30").length, 0);
  for (const n of result.notes) {
    schema.nodeFromJSON(n.content).check();
    parseNote(n, n.id);
  }
  const exported = exportCalendar(result.notes);
  const events = calendarEntries(exported, (reason) => assert.fail(reason));
  const root = events.find((e) => e.plan.repeat === "weekly")!;
  const moved = events.find((e) => e.plan.title === "Перенос")!;
  assert.equal(moved.parent, root.key);
  assert.equal(moved.occurrence, "2026-11-16");
  assert.doesNotMatch(exported, /Вопросы|Контекст/);
  const reimport = await inspectImport([new File([exported], "Снова.ics")], []);
  assert.deepEqual(reimport.warnings, []);
  const restored = agendaIndex(reimport.notes);
  assert.equal(restored.nearby(restored.on("2026-11-17")[0], 1)?.date, "2026-11-18");
  assert.equal(restored.on("2026-11-17")[0].rootId, restored.on("2026-11-09")[0].rootId);
  for (const date of [
    "2026-11-09",
    "2026-11-11",
    "2026-11-16",
    "2026-11-17",
    "2026-11-21",
    "2026-11-25",
    "2026-11-30",
  ])
    assert.deepEqual(
      restored.on(date).map((n) => n.time),
      index.on(date).map((n) => n.time),
    );
});
test("a moved all-day slot survives export, even when listed before the original, and can become independent", async () => {
  const holiday = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:dates",
    "RECURRENCE-ID;VALUE=DATE:20261128",
    "DTSTART;VALUE=DATE:20261129",
    "SUMMARY:Поездка",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:dates",
    "DTSTART;VALUE=DATE:20261121",
    "EXDATE;VALUE=DATE:20261128",
    "RRULE:FREQ=WEEKLY",
    "SUMMARY:Выходные",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const source = await inspectImport([new File([holiday], "Дни.ics")], []);
  assert.deepEqual(source.warnings, []);
  const moved = source.notes.find((n) => n.title === "Поездка")!;
  const parent = source.notes.find((n) => n.title === "Выходные")!;
  const saved = exportCalendar([moved, parent]);
  assert.match(saved, /RECURRENCE-ID;VALUE=DATE:20261128/);
  assert.doesNotMatch(saved, /EXDATE/);
  const reopened = await inspectImport([new File([saved], "Снова.ics")], []);
  assert.deepEqual(reopened.warnings, []);
  const index = agendaIndex(reopened.notes);
  assert.deepEqual(index.on("2026-11-28"), []);
  assert.equal(index.on("2026-11-29").length, 1);
  assert.equal(index.on("2026-11-29")[0].minutes, 1440);
  assert.equal(index.on("2026-11-29")[0].rootId, index.on("2026-12-05")[0].rootId);
  parent.content.attrs!.repeatUntil = "2026-11-22";
  const detached = calendarEntries(exportCalendar([parent, moved]), (warning) => assert.fail(warning));
  assert.equal(detached.length, 2);
  assert.equal(detached.find((entry) => entry.plan.date === "2026-11-29")?.parent, undefined);
});

test("calendar supports IANA time zones without VTIMEZONE, reports unsupported rules and skips cancelled slots", async () => {
  const calendar = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:visit",
    "SUMMARY:Первый день",
    "DTSTART;TZID=Asia/Tokyo:20261008T150000",
    "DURATION:PT1H",
    "RRULE:FREQ=DAILY",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:visit",
    "STATUS:CANCELLED",
    "RECURRENCE-ID;TZID=Asia/Tokyo:20261009T150000",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:err",
    "DTSTART:20261109T100000",
    "RRULE:FREQ=MONTHLY;BYDAY=4TH",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const warnings: string[] = [];
  const result = calendarEntries(calendar, (text) => warnings.push(text));
  assert.equal(result.length, 1);
  assert.equal(warnings.length, 1);
  assert.equal(
    result[0].plan.time,
    String(new Date("2026-10-08T06:00:00Z").getHours()).padStart(2, "0") + ":00",
  );
  assert.equal(result[0].plan.except?.length, 1);
});
test("only Saved Messages are added to their original days, preserving the existing day and ignoring retries", async () => {
  const message = {
    type: "message",
    id: 12,
    date: "2026-11-08T11:00:00",
    text: ["Парк ", { type: "text_link", text: "Карта", href: "https://example.org/plan" }],
  };
  const data = {
    chats: {
      list: [
        { type: "saved_messages", id: 2, messages: [message] },
        { type: "private_group", messages: [{ ...message, text: "Группа" }] },
      ],
    },
  };
  const source = new File([JSON.stringify(data)], "result.json");
  const { messages } = await inspectImport([source], []);
  assert.equal(messages.length, 1);
  let raw: string | null = null;
  const storage: Storage = {
    async getItem() {
      return raw;
    },
    async setItem(_, s) {
      raw = s;
    },
  };
  const repo = new NotesRepository(storage, "library");
  await repo.load();
  repo.appendDailyCapture("2026-11-08", "Местная запись");
  assert.equal(repo.importNotes([], messages), 1);
  assert.equal(repo.importNotes([], messages), 0);
  await repo.flush();
  assert.equal(dailyCaptures(repo.getSnapshot().notes[0]).length, 2);
  assert.match(raw!, /example.org\/plan/);
  assert.doesNotMatch(raw!, /Группа/);
});

test("only Saved Messages voice clips are remuxed, keeping packets, day and caption through a retry", async () => {
  // Synthetic 1.2 s, 660 Hz sine recorded with libopus. No personal data.
  const ogg = new Uint8Array(await readFile("apps/web/test/fixtures/telegram.ogg"));
  const broken = ogg.slice();
  broken[broken.length - 30] ^= 128;
  const message = {
    type: "message",
    id: 21,
    date: "2026-11-08T11:00:00",
    file: "voice/a.ogg",
    media_type: "voice_message",
    text: "Мысль в дороге",
  };
  const manifest = JSON.stringify({
    chats: {
      list: [
        {
          type: "saved_messages",
          id: 7,
          messages: [
            message,
            { ...message, id: 22, text: "Уцелела подпись", file: "voice/b.opus" },
            { ...message, id: 23, text: "", file: "voice/missing.ogg" },
            { ...message, id: 24, text: "", file: "voice/music.ogg", media_type: "audio_file" },
          ],
        },
        {
          type: "private_group",
          id: 8,
          messages: [{ ...message, file: "private.ogg", text: "Чужая переписка" }],
        },
      ],
    },
  });
  const file = new File(
    [
      zipSync({
        "Takeout/result.json": strToU8(manifest),
        "Takeout/voice/a.ogg": ogg,
        "Takeout/voice/b.opus": broken,
        "Takeout/voice/music.ogg": ogg,
        "Takeout/private.ogg": ogg,
      }).slice().buffer,
    ],
    "Telegram.zip",
  );
  const source = await collectFiles([file], () => {});
  assert.deepEqual([...source.files.keys()].sort(), [
    "Takeout/result.json",
    "Takeout/voice/a.ogg",
    "Takeout/voice/b.opus",
  ]);
  const duplicate = new File(
    [
      zipSync({
        "Takeout/result.json": strToU8(manifest),
        "Takeout/voice/a.ogg": ogg,
        "./Takeout/voice/a.ogg": ogg,
      }).slice().buffer,
    ],
    "duplicate.zip",
  );
  await assert.rejects(
    collectFiles([duplicate], () => {}),
    /Повторяющийся путь/,
  );
  const plan = await inspectImport([file], []);
  assert.equal(plan.messages.length, 3);
  assert.equal(plan.voices.length, 1);
  assert.equal(plan.problems, 3);
  assert.equal(plan.voices[0].dailyDate, "2026-11-08");
  assert.ok(Math.abs(plan.voices[0].durationMs - 1200) < 30);
  async function packets(data: Uint8Array) {
    const input = new Input({ formats: [OGG, MP4], source: new BufferSource(data) });
    try {
      const track = (await input.getAudioTracks())[0];
      assert.equal(await track.getCodec(), "opus");
      const list = [];
      for await (const packet of new EncodedPacketSink(track).packets()) list.push(Buffer.from(packet.data));
      return list;
    } finally {
      input.dispose();
    }
  }
  const bytes = new Uint8Array(plan.voices[0].bytes);
  assert.equal(strFromU8(bytes.slice(4, 8)), "ftyp");
  const originals = await packets(ogg);
  assert.ok(originals.length > 50);
  assert.deepEqual(await packets(bytes), originals);
  const { telegramVoice } = await import("./telegram-voice");
  assert.deepEqual((await telegramVoice(ogg)).bytes, plan.voices[0].bytes);
  await assert.rejects(telegramVoice(ogg.slice(0, -2)));
  await assert.rejects(telegramVoice(new Uint8Array([...ogg, ...ogg])));
  await assert.rejects(telegramVoice(broken));
  const repo = new NotesRepository(
    {
      async getItem() {
        return null;
      },
      async setItem() {},
    },
    "voice",
  );
  await repo.load();
  const captionOnly = await inspectImport([new File([manifest], "result.json")], []);
  assert.equal(repo.importNotes([], captionOnly.messages), 2);
  const remaining = await inspectImport([file], repo.getSnapshot().notes);
  assert.equal(repo.importNotes([], remaining.messages), 1);
  assert.equal(repo.importNotes([], plan.messages), 0);
  await repo.flush();
  const note = repo.getSnapshot().notes[0];
  const retry = await inspectImport([file], [note]);
  assert.equal(retry.voices.length, 0);
  assert.equal(retry.messages.length, 0);
  assert.equal(dailyCaptures(note).filter((entry) => entry.kind === "audio").length, 1);
  assert.match(documentText(note.content), /Уцелела подпись/);
  assert.doesNotMatch(JSON.stringify(note), /Чужая переписка|private\.ogg|base64|ftyp/);
  schema.nodeFromJSON(note.content).check();
  parseNote(note, note.id);
});

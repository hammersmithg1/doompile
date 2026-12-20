import assert from "node:assert/strict";
import { test } from "node:test";
import { addDays, dailyCaptures, dailyNoteDate, localDateKey } from "../src/daily";
import { NotesRepository } from "../src/repository";
import type { Storage } from "../src/model";
import { RecordingController } from "../src/recordings";
import type {
  AudioRecording,
  PendingRecordings,
  RecordingDriver,
  RecordingDriverState,
  RecordingKind,
} from "../src/recording-types";

const userId = "11111111-1111-4111-8111-111111111111";
const environment = {
  userId,
  apiOrigin: "https://test.invalid",
  offline: true,
};
const first = "22222222-2222-4222-8222-222222222222";
const second = "33333333-3333-4333-8333-333333333333";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}
async function until(condition: () => boolean) {
  for (let index = 0; index < 100; index++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(condition(), "The asynchronous operation did not settle.");
}
function recording(
  id = first,
  changes: Partial<AudioRecording> = {},
): AudioRecording {
  return {
    id,
    kind: "meeting",
    startedAt: "2026-11-29T12:00:00.000Z",
    dailyDate: "2026-11-29",
    durationMs: 2200,
    status: "ready",
    source: "phone",
    mimeType: "audio/mp4",
    bytes: 1024,
    playable: true,
    userId,
    apiOrigin: environment.apiOrigin,
    ...changes,
  };
}
class MemoryStorage implements Storage {
  value: string | null = null;
  fail = false;
  reads = 0;
  reading?: Promise<string | null>;
  async getItem() {
    this.reads++;
    return this.reading ?? this.value;
  }
  async setItem(_key: string, value: string) {
    if (this.fail) throw new Error("disk full");
    this.value = value;
  }
}
class Driver implements RecordingDriver {
  active: AudioRecording | null = null;
  pending = new Map<string, AudioRecording>();
  discarded: string[] = [];
  acknowledged: string[] = [];
  uploadCalls: string[] = [];
  exported: string[] = [];
  playCalls: string[] = [];
  seekCalls: number[] = [];
  async seek(_id: string, ms: number) { this.seekCalls.push(ms); }
  durationMs = 2200;
  startGate?: Promise<void>;
  startFailure?: Error;
  pauseGate?: Promise<void>;
  stopGate?: Promise<void>;
  nextState?: Promise<RecordingDriverState>;
  stateReads = 0;
  stopCalls = 0;
  startCalls = 0;
  pauseCalls = 0;
  owner?: { userId: string; apiOrigin: string };
  cancelFailure = false;
  uploadFailures = new Set<string>();
  onAcknowledge?: (id: string) => void;
  async configureAccount(userId: string, apiOrigin: string) { this.owner = { userId, apiOrigin }; }
  async start(value: AudioRecording) {
    this.startCalls++;
    await this.startGate;
    if (this.startFailure) throw this.startFailure;
    this.active = {
      ...value,
      startedAt: new Date().toISOString(),
      durationMs: 0,
    };
    return this.active;
  }
  async setPaused(id: string, paused: boolean) {
    assert.equal(this.active?.id, id);
    this.active = { ...this.active!, paused };
  }
  async level(id: string) {
    assert.equal(this.active?.id, id);
    return 0.6;
  }
  async setMode(kind: RecordingKind) {
    assert.ok(this.active);
    return (this.active = { ...this.active, kind });
  }
  complete() {
    assert.ok(this.active);
    const value = {
      ...this.active,
      status: "ready" as const,
      durationMs: this.durationMs,
      bytes: 1024,
      playable: true,
    };
    this.pending.set(value.id, value);
    this.active = null;
    return value;
  }
  async stop() {
    this.stopCalls++;
    await this.stopGate;
    return this.complete();
  }
  async cancel() {
    if (this.cancelFailure) throw new Error("cancel failed");
    this.active = null;
  }
  async discard(id: string) {
    assert.notEqual(this.pending.get(id)?.imported, true);
    this.pending.delete(id);
    this.discarded.push(id);
  }
  async getState() {
    this.stateReads++;
    if (this.nextState) {
      const next = this.nextState;
      this.nextState = undefined;
      return next;
    }
    return { recording: this.active };
  }
  async listPending(): Promise<PendingRecordings> {
    return [...this.pending.values()].filter(
      (value) => !value.imported || !value.uploaded,
    );
  }
  async acknowledge(id: string) {
    this.onAcknowledge?.(id);
    this.acknowledged.push(id);
    this.pending.set(id, { ...this.pending.get(id)!, imported: true });
  }
  async markUploaded(id: string) {
    this.pending.set(id, { ...this.pending.get(id)!, uploaded: true });
  }
  async upload(id: string): Promise<unknown> {
    this.uploadCalls.push(id);
    if (this.uploadFailures.has(id))
      throw new Error("too large; original retained");
    const row = this.pending.get(id)!;
    return { asset: { id, mimeType: row.mimeType, size: row.bytes } };
  }
  async play(id: string) {
    this.playCalls.push(id);
  }
  async pause() { this.pauseCalls++; await this.pauseGate; }
  async exportRecording(id: string) {
    this.exported.push(id);
  }
  subscribe() {
    return () => {};
  }
}
async function setup(
  options: {
    offline?: boolean;
    storage?: MemoryStorage;
    loaded?: boolean;
  } = {},
) {
  const storage = options.storage ?? new MemoryStorage();
  const repository = new NotesRepository(storage, "recording-test");
  if (options.loaded !== false) await repository.load();
  const driver = new Driver();
  const controller = new RecordingController(
    repository,
    { ...environment, offline: options.offline ?? true },
    driver,
    () => {},
  );
  return { storage, repository, driver, controller };
}

test("releasing during microphone permission discards the actual short recording", async () => {
  const { controller, driver, repository } = await setup();
  const permission = deferred<void>();
  driver.startGate = permission.promise;
  driver.durationMs = 120;
  const start = controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  const finish = controller.finish();
  permission.resolve();
  await start;
  await finish;
  assert.equal(repository.getSnapshot().notes.length, 0);
  assert.equal(driver.discarded.length, 1);
  assert.equal(driver.pending.size, 0);
  assert.equal(driver.acknowledged.length, 0);
});

test("an accidental tap cancels a delayed start even if its captured duration is long", async () => {
  const { controller, driver, repository } = await setup();
  const permission = deferred<void>();
  driver.startGate = permission.promise;
  driver.durationMs = 2200;
  const starting = controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  await until(() => driver.startCalls === 1);
  const cancelling = controller.cancel();
  permission.resolve();
  await starting;
  await cancelling;
  assert.equal(controller.getSnapshot().active, null);
  assert.equal(driver.active, null);
  assert.equal(repository.getSnapshot().notes.length, 0);
  assert.equal(driver.pending.size, 0);
  assert.equal(driver.acknowledged.length, 0);
});

test("pending short-tap cancellation preserves a denied microphone start without a hidden file", async () => {
  const { controller, driver, repository } = await setup();
  const permission = deferred<void>();
  driver.startGate = permission.promise;
  driver.startFailure = new Error("Microphone permission denied");
  const starting = controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  await until(() => driver.startCalls === 1);
  const cancelling = controller.cancel();
  permission.resolve();
  await starting;
  await cancelling;
  assert.match(controller.getSnapshot().startError!, /Microphone permission denied/);
  assert.equal(controller.editorState("unrelated").error, undefined);
  assert.equal(controller.getSnapshot().phase, "idle");
  assert.equal(controller.getSnapshot().active, null);
  assert.equal(driver.active, null);
  assert.equal(driver.pending.size, 0);
  assert.equal(driver.discarded.length, 0);
  assert.equal(driver.acknowledged.length, 0);
  assert.equal(repository.getSnapshot().notes.length, 0);
});

test("departing controller cannot start its old account after a pending pause resolves", async () => {
  const { controller, driver, repository } = await setup();
  const paused = deferred<void>();
  driver.pauseGate = paused.promise;
  const starting = controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  await until(() => driver.pauseCalls === 1);
  controller.dispose();
  const otherUser = "44444444-4444-4444-8444-444444444444";
  await driver.configureAccount(otherUser, environment.apiOrigin);
  paused.resolve();
  await starting;
  assert.equal(driver.owner?.userId, otherUser);
  assert.equal(driver.startCalls, 0);
  assert.equal(driver.active, null);
  assert.equal(controller.getSnapshot().active, null);
  assert.equal(repository.getSnapshot().notes.length, 0);
});

test("reviving a controller does not revive a start from its departed lifecycle", async () => {
  const { controller, driver } = await setup();
  const paused = deferred<void>();
  driver.pauseGate = paused.promise;
  const starting = controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  await until(() => driver.pauseCalls === 1);
  controller.dispose();
  controller.activate();
  paused.resolve();
  await starting;
  assert.equal(driver.startCalls, 0);
  driver.pauseGate = undefined;
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  assert.equal(driver.startCalls, 1);
  assert.ok(driver.active);
  await controller.cancel();
});

test("controller departure preserves an already active native recording", async () => {
  const { controller, driver } = await setup();
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  const active = driver.active;
  controller.dispose();
  await controller.finish();
  await controller.cancel();
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  assert.equal(driver.active, active);
  assert.equal(driver.stopCalls, 0);
  assert.equal(driver.startCalls, 1);
  assert.equal(driver.discarded.length, 0);
  controller.activate();
  await controller.finish();
  assert.equal(driver.acknowledged.length, 1);
});

test("crashed voice with unknown duration retains its original and export action", async () => {
  const { controller, driver, repository } = await setup();
  driver.pending.set(first, recording(first, {
    kind: "voice", status: "interrupted", durationMs: 0, playable: false,
    bytes: 65536, error: "Unfinalized original retained",
  }));
  await controller.recover();
  assert.equal(driver.discarded.length, 0);
  assert.equal(driver.acknowledged.length, 0);
  assert.equal(driver.pending.has(first), true);
  assert.equal(repository.getSnapshot().notes.length, 0);
  assert.equal(controller.getSnapshot().retained?.[0].id, first);
  assert.match(controller.getSnapshot().recoveryError!, /Unfinalized original retained/);
  await controller.exportRecording(first);
  assert.deepEqual(driver.exported, [first]);
});

test("exporting one pending original preserves a second file, the active voice and its pause", async () => {
  const { controller, driver } = await setup({ offline: false });
  driver.pending.set(first, recording(first, { kind: "voice", playable: false }));
  driver.pending.set(second, recording(second));
  driver.uploadFailures.add(second);
  await controller.retry();
  controller.dismissError();
  assert.equal(controller.getSnapshot().recoveryError, null);
  assert.equal(controller.getSnapshot().retained?.[0].id, first);
  assert.equal(controller.getSnapshot().uploads.items.get(second), "unavailable");
  await controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  driver.active!.durationMs = 27000;
  await controller.setPaused(true);
  const active = controller.getSnapshot().active!;
  assert.equal(active.durationMs, 27000);
  assert.equal(active.paused, true);
  assert.equal(await controller.exportRecording(second, { inline: true }), true);
  assert.equal(await controller.exportRecording(first, { inline: true }), true);
  assert.deepEqual(driver.exported, [second, first]);
  assert.deepEqual(driver.uploadCalls, [second]);
  assert.deepEqual(driver.discarded, []);
  assert.equal(controller.getSnapshot().active, active);
  assert.equal(controller.getSnapshot().error, null);
  assert.equal(driver.stopCalls, 0);
  await controller.setPaused(false);
  assert.equal(controller.getSnapshot().active?.id, active.id);
  await controller.cancel();
});

test("an unavailable export is reported at its source without exposing the driver error", async () => {
  const { controller, driver } = await setup();
  driver.pending.set(first, recording(first, { playable: false }));
  await controller.recover();
  driver.exportRecording = async () => { throw new Error("file:///private/identity.m4a"); };
  assert.equal(await controller.exportRecording(first, { inline: true }), false);
  assert.equal(controller.getSnapshot().error, null);
  assert.equal(await controller.exportRecording(first), false);
  assert.equal(controller.getSnapshot().error, "Не удалось открыть оригинал. Проверь файл на устройстве.");
  assert.equal(controller.getSnapshot().retained?.[0].id, first);
  assert.equal(driver.pending.has(first), true);
  assert.deepEqual(driver.acknowledged, []);
  assert.deepEqual(driver.discarded, []);
});

test("disk and Watch acknowledgement failures keep the original and never display storage paths", async () => {
  const { controller, driver, storage, repository } = await setup();
  const write = storage.setItem.bind(storage);
  const acknowledge = driver.acknowledge.bind(driver);
  const fail = async () => { throw new Error("file:///private/identity.m4a"); };
  storage.setItem = fail;
  driver.pending.set(first, recording(first, { source: "watch" }));
  await controller.recover();
  assert.match(controller.getSnapshot().recoveryError!, /свободное место/);
  assert.doesNotMatch(controller.getSnapshot().recoveryError!, /identity|private/);
  assert.deepEqual(driver.acknowledged, []);
  storage.setItem = write;
  driver.acknowledge = fail;
  await controller.retry();
  assert.match(controller.getSnapshot().recoveryError!, /с часов/);
  assert.doesNotMatch(controller.getSnapshot().recoveryError!, /identity|private/);
  assert.equal(controller.getSnapshot().retained?.[0].id, first);
  assert.deepEqual(driver.acknowledged, []);
  driver.acknowledge = acknowledge;
  await controller.retry();
  assert.deepEqual(driver.acknowledged, [first]);
  assert.equal(repository.getSnapshot().notes.length, 2);
  assert.equal(controller.getSnapshot().recoveryError, null);
});

test("hands-free keeps the voice identity and stores one measured waveform after pause and resume", async () => {
  const { controller, driver, repository } = await setup();
  await controller.start({ kind: "voice", dailyDate: "2026-11-29" }, true);
  const id = driver.active!.id;
  assert.ok(controller.getSnapshot().held);
  controller.lockVoice();
  assert.equal(controller.getSnapshot().held, false);
  assert.equal(driver.active?.kind, "voice");
  assert.equal(await controller.level(first), 0);
  assert.equal(await controller.level(id), .6);
  await controller.setPaused(true);
  assert.equal(controller.getSnapshot().active?.paused, true);
  assert.equal(await controller.level(id), 0);
  await controller.setPaused(false);
  assert.equal(controller.getSnapshot().active?.paused, false);
  assert.equal(driver.active?.id, id);
  for (let i = 0; i < 518; i++) await controller.level(id);
  await Promise.all([controller.finish(), controller.finish()]);
  assert.equal(driver.startCalls, 1);
  assert.equal(driver.stopCalls, 1);
  assert.equal(repository.getSnapshot().notes.length, 1);
  const audio = repository.getSnapshot().notes[0].content.content!.filter((n) => n.type === "audio");
  assert.equal(audio.length, 1);
  assert.equal(audio[0].attrs?.waveform, "9".repeat(36));
  assert.equal(audio[0].attrs?.audioId, id);
});

test("live meeting text survives a pause and finish and only receives one daily link", async () => {
  const { controller, driver, repository } = await setup();
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  const id = driver.active!.id;
  controller.openActiveMeeting();
  controller.openActiveMeeting();
  assert.equal(repository.getSnapshot().notes.length, 1);
  const note = repository.getSnapshot().notes[0];
  assert.equal(note.id, id);
  assert.equal(note.content.attrs?.eventDate, undefined);
  const [meeting] = note.content.content!;
  repository.update(id, { content: { ...note.content, content: [{
    ...meeting, attrs: { ...meeting.attrs, title: "Демо" },
    content: [{ type: "paragraph", content: [{ type: "text", text: "Договорённость" }] }],
  }] } });
  await controller.setPaused(true);
  assert.equal(controller.editorState(id).recording?.meetingId, id);
  assert.equal(controller.editorState(id).recording?.paused, true);
  await controller.editorAction({ type: "meeting-record", action: "stop", meetingId: id }, note);
  await controller.recover();
  const saved = repository.getSnapshot().notes;
  assert.equal(saved.length, 2);
  assert.equal(saved.find((n) => n.id === id)?.title, "Демо");
  assert.equal(saved.find((n) => n.id === id)?.content.content?.[0].attrs?.audioId, id);
  assert.equal(saved.find((n) => n.id === id)?.content.content?.[0].content?.[0].content?.[0].text, "Договорённость");
  assert.equal(saved.find((n) => n.id !== id)?.content.content?.filter((n) => n.type === "meetingLink").length, 1);
  assert.equal(driver.acknowledged.length, 1);
});

test("seeking is scoped to the current track and never resumes playback", async () => {
  const { controller, driver } = await setup();
  driver.nextState = Promise.resolve({ recording: null, playback: {
    id: first, durationMs: 20000, positionMs: 300, status: "paused",
  } });
  await controller.refresh();
  await controller.seek(second, 6000);
  await controller.seek(first, NaN);
  await controller.seek(first, 3725);
  assert.deepEqual(driver.seekCalls, [3725]);
  assert.equal(driver.playCalls.length, 0);
});

test("explicit voice conversion creates one meeting and daily link before acknowledgement", async () => {
  const { controller, driver, storage, repository } = await setup();
  driver.onAcknowledge = (id) => {
    const stored = JSON.parse(storage.value!);
    assert.equal(stored.notes.length, 2);
    assert.ok(stored.notes.some((note: { id: string }) => note.id === id));
  };
  await controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  assert.equal(await controller.lockMeeting(), true);
  await controller.finish();
  await controller.recover();
  assert.equal(driver.acknowledged.length, 1);
  assert.equal(repository.getSnapshot().notes.length, 2);
  assert.equal(controller.getSnapshot().recentNoteId, driver.acknowledged[0]);
  controller.viewed("unrelated");
  assert.equal(controller.getSnapshot().recentNoteId, driver.acknowledged[0]);
  controller.viewed(driver.acknowledged[0]);
  assert.equal(controller.getSnapshot().recentNoteId, undefined);
});

test("failed note disk commit retains audio without ACK and retry imports it once", async () => {
  const { controller, driver, storage, repository } = await setup();
  storage.fail = true;
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  await controller.finish();
  assert.equal(driver.acknowledged.length, 0);
  assert.equal(driver.pending.size, 1);
  storage.fail = false;
  await controller.retry();
  assert.equal(driver.acknowledged.length, 1);
  assert.equal(repository.getSnapshot().notes.length, 2);
  assert.equal(JSON.parse(storage.value!).notes.length, 2);
});

test("one failed upload does not starve a later recording", async () => {
  const { controller, driver } = await setup({ offline: false });
  driver.pending.set(first, recording(first));
  driver.pending.set(second, recording(second));
  driver.uploadFailures.add(first);
  await controller.recover();
  await until(() => driver.pending.get(second)?.uploaded === true);
  assert.deepEqual(driver.uploadCalls, [first, second]);
  assert.notEqual(driver.pending.get(first)?.uploaded, true);
  assert.equal(controller.getSnapshot().uploads.items.size, 1);
  assert.equal(controller.getSnapshot().uploads.items.get(first), "unavailable");
  driver.uploadFailures.clear();
  await controller.retry();
  await until(() => controller.getSnapshot().uploads.items.size === 0);
  assert.deepEqual(driver.uploadCalls, [first, second, first]);
});

test("URLSession network loss defers audio after local ACK and retry keeps one note", async () => {
  const { controller, driver, repository } = await setup({ offline: false });
  driver.pending.set(first, recording(first, { kind: "voice" }));
  let attempts = 0;
  const upload = driver.upload.bind(driver);
  driver.upload = async (id) => {
    if (++attempts === 1)
      throw Object.assign(new Error("The Internet connection appears to be offline."), {
        domain: "NSURLErrorDomain",
        code: "recording_error",
        userInfo: { NSUnderlyingError: { code: "-1009" } },
      });
    return upload(id);
  };
  await controller.recover();
  await until(() => attempts === 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(driver.acknowledged, [first]);
  assert.equal(controller.getSnapshot().uploads.items.size, 1);
  await controller.recover();
  await until(() => controller.getSnapshot().uploads.items.size === 0);
  assert.equal(attempts, 2);
  assert.equal(repository.getSnapshot().notes.length, 1);
  assert.deepEqual(driver.acknowledged, [first]);
});

test("stale asynchronous state cannot clear a newly started recording", async () => {
  const { controller, driver } = await setup();
  const previous = deferred<RecordingDriverState>();
  driver.nextState = previous.promise;
  const refreshing = controller.refresh();
  await until(() => driver.stateReads === 1);
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  const id = controller.getSnapshot().active!.id;
  previous.resolve({ recording: null });
  await refreshing;
  assert.equal(controller.getSnapshot().active?.id, id);
  await controller.cancel();
});

test("cancellation while recovery waits for notes never creates or ACKs the cancelled capture", async () => {
  const storage = new MemoryStorage();
  const read = deferred<string | null>();
  storage.reading = read.promise;
  const { controller, driver, repository } = await setup({
    storage,
    loaded: false,
  });
  await controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  driver.complete();
  const recovering = controller.recover();
  await until(() => storage.reads > 0);
  await controller.cancel();
  read.resolve(null);
  await recovering;
  assert.equal(repository.getSnapshot().notes.length, 0);
  assert.equal(driver.acknowledged.length, 0);
  assert.equal(driver.pending.size, 0);
});

test("failed cancellation can still be explicitly finished and saved", async () => {
  const { controller, driver, repository } = await setup();
  await controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  driver.cancelFailure = true;
  await controller.cancel();
  await controller.finish();
  assert.equal(driver.acknowledged.length, 1);
  assert.equal(repository.getSnapshot().notes.length, 1);
});

test("an invalid retained file remains visible when another pending file imports", async () => {
  const { controller, driver, repository } = await setup();
  driver.pending.set(
    first,
    recording(first, {
      playable: false,
      error: "Unfinalized original retained",
    }),
  );
  driver.pending.set(second, recording(second, { dailyDate: "2026-99-99" }));
  await controller.recover();
  assert.match(
    controller.getSnapshot().recoveryError!,
    /Unfinalized original retained/,
  );
  assert.equal(controller.getSnapshot().retained?.[0]?.id, first);
  assert.deepEqual(driver.acknowledged, [second]);
  assert.ok(
    repository
      .getSnapshot()
      .notes.some((note) => note.content.attrs?.dailyDate === "2026-11-29"),
  );
  await controller.exportRecording(first);
  assert.deepEqual(driver.exported, [first]);
});

test("foreign and unassigned Watch files require an explicit account claim", async () => {
  const { controller, driver, repository } = await setup();
  driver.pending.set(
    first,
    recording(first, { userId: "44444444-4444-4444-8444-444444444444" }),
  );
  driver.pending.set(
    second,
    recording(second, {
      source: "watch",
      userId: undefined,
      apiOrigin: undefined,
    }),
  );
  await controller.recover();
  assert.equal(repository.getSnapshot().notes.length, 0);
  assert.equal(driver.acknowledged.length, 0);
  assert.equal(controller.getSnapshot().unassigned.length, 1);
});

test("playback is refused before the driver can change an active audio session", async () => {
  const { controller, driver } = await setup();
  await controller.start({ kind: "meeting", dailyDate: "2026-11-29" });
  await controller.play(first);
  assert.deepEqual(driver.playCalls, []);
  assert.match(controller.getSnapshot().error!, /Сначала заверши/);
  assert.ok(controller.editorState("another-note").recording);
  await controller.cancel();
});

test("microphone denial and import recovery stay independent until an explicit new start", async () => {
  const { controller, driver } = await setup();
  const failed = recording(first, { playable: false, error: "Не удалось восстановить аудио" });
  driver.pending.set(first, failed);
  await controller.recover();
  driver.startFailure = new Error("Проверь доступ к микрофону");
  await controller.start({ kind: "voice", dailyDate: failed.dailyDate });
  assert.equal(controller.getSnapshot().startError, driver.startFailure.message);
  assert.equal(controller.editorState("unrelated").error, undefined);
  assert.equal(controller.editorState("unrelated").recordingStartFailed, true);
  assert.equal(controller.getSnapshot().recoveryError, failed.error);
  await controller.recover();
  await controller.retry();
  assert.equal(controller.getSnapshot().startError, driver.startFailure.message);
  controller.dismissError();
  assert.equal(controller.getSnapshot().startError, null);
  assert.equal(controller.editorState("unrelated").recordingStartFailed, undefined);
  assert.equal(controller.getSnapshot().recoveryError, failed.error);
  assert.equal(controller.getSnapshot().retained?.[0].id, first);
  await controller.exportRecording(first);
  assert.deepEqual(driver.exported, [first]);
  await controller.retry();
  assert.equal(controller.getSnapshot().recoveryError, failed.error);
  assert.equal(driver.startCalls, 1);
  assert.equal(driver.pending.get(first), failed);
  assert.deepEqual(driver.discarded, []);
  driver.startFailure = undefined;
  await controller.start({ kind: "voice", dailyDate: failed.dailyDate });
  assert.equal(controller.getSnapshot().phase, "recording");
  assert.equal(driver.startCalls, 2);
  await controller.cancel();
});

test("dismissing one broken file does not hide a later file or its export action", async () => {
  const { controller, driver } = await setup();
  driver.pending.set(
    first,
    recording(first, { playable: false, error: "Broken original retained" }),
  );
  await controller.recover();
  controller.dismissError();
  await controller.recover();
  assert.equal(controller.getSnapshot().recoveryError, null);
  driver.pending.set(
    second,
    recording(second, { playable: false, error: "Broken original retained" }),
  );
  await controller.recover();
  assert.match(
    controller.getSnapshot().recoveryError!,
    /Broken original retained/,
  );
  assert.equal(controller.getSnapshot().retained?.[0].id, second);
});

test("meeting links resolve a current title and report a deleted target", async () => {
  const { controller, repository } = await setup();
  repository.createDailyMeeting("2026-11-29", { ...recording(first), status: "ready" });
  const note = repository
    .getSnapshot()
    .notes.find((note) => note.id === first)!;
  const daily = repository
    .getSnapshot()
    .notes.find((note) => note.content.attrs?.dailyDate)!;
  const content = structuredClone(note.content);
  content.content![0].attrs!.title = "Новое название встречи";
  repository.update(first, { content });
  assert.equal(
    controller.editorState(daily).noteLinks?.[first].title,
    "Новое название встречи",
  );
  repository.remove(first);
  assert.equal(
    controller.editorState(daily).noteLinks?.[first].available,
    false,
  );
  await controller.editorAction({ type: "note-open", noteId: first }, daily);
  assert.match(controller.getSnapshot().error!, /недоступна/);
  await repository.flush();
});


test("a full day keeps the original audio pending until the entire document fits again", async () => {
  const { controller, driver, storage, repository } = await setup();
  const day = "2026-11-29";
  repository.updateDailyBody(day, { type: "doc", content: Array(19_999).fill({ type: "paragraph" }) });
  await repository.flush();
  const prior = storage.value;
  await controller.start({ kind: "meeting", dailyDate: day });
  await controller.finish();
  assert.equal(driver.acknowledged.length, 0);
  assert.equal(driver.pending.size, 1);
  assert.equal(storage.value, prior);
  assert.equal(repository.getSnapshot().notes.length, 1);
  assert.match(controller.getSnapshot().error ?? controller.getSnapshot().recoveryError ?? "", /Аудио осталось/);
  repository.updateDailyBody(day, { type: "doc", content: [{ type: "paragraph" }] });
  await controller.retry();
  await controller.recover();
  assert.equal(driver.acknowledged.length, 1);
  assert.equal(repository.getSnapshot().notes.length, 2);
  assert.equal(JSON.parse(storage.value!).notes.length, 2);
});

test("each receipt must match this recording before marking it uploaded, even after automatic recovery", async () => {
  const { driver, controller, repository } = await setup({ offline: false });
  driver.pending.set(first, recording(first, { kind: "voice", mimeType: "audio/x-m4a" }));
  driver.pending.set(second, recording(second));
  const result = () => controller.getSnapshot().uploads;
  const good = { id: first, mimeType: "audio/mp4", size: 1024 };
  const upload = driver.upload.bind(driver);
  let asset: unknown;
  driver.upload = async (id) => {
    if (id === second) return upload(id);
    driver.uploadCalls.push(id);
    if (asset instanceof Error) throw asset;
    return { asset };
  };
  for (const [invalid, reason] of [
    [undefined, "receipt"],
    [{ ...good, id: second }, "receipt"],
    [{ ...good, size: 1023 }, "receipt"],
    [{ ...good, mimeType: "image/png" }, "receipt"],
    [Object.assign(new Error("ignored"), { code: "media_http_401" }), "access"],
    [Object.assign(new Error("ignored"), { code: "media_http_413" }), "large"],
    [Object.assign(new Error("ignored"), { code: "media_http_500" }), "server"],
    [Object.assign(new Error("ignored"), { code: "media_offline" }), "queued"],
  ] as const) {
    asset = invalid;
    await controller.retry();
    assert.deepEqual([...result().items], [[first, reason]]);
    assert.deepEqual([...result().confirmed], [second]);
    assert.notEqual(driver.pending.get(first)?.uploaded, true);
    assert.deepEqual(driver.acknowledged, [first, second]);
    assert.equal(controller.getSnapshot().error, null);
  }
  asset = good;
  const mark = driver.markUploaded.bind(driver);
  driver.markUploaded = async () => { throw new Error("Quota"); };
  await controller.retry();
  assert.equal(result().items.get(first), "journal");
  assert.deepEqual([...result().confirmed], [second]);
  const release = deferred<void>();
  let writing = false;
  driver.markUploaded = async id => { writing = true; await release.promise; await mark(id); };
  const retried = controller.retry();
  assert.equal(controller.retry(), retried);
  await until(() => writing);
  assert.equal(result().items.get(first), "sending");
  assert.deepEqual([...result().confirmed], [second]);
  let resolved = false;
  void retried.then(() => { resolved = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(resolved, false);
  release.resolve();
  await retried;
  assert.equal(result().items.size, 0);
  assert.deepEqual([...result().confirmed], [second, first]);
  assert.ok(result().lastConfirmed);
  assert.deepEqual(driver.acknowledged, [first, second]);
  assert.equal(driver.uploadCalls.filter(id => id === second).length, 1);
  assert.equal(repository.getSnapshot().notes.length, 2);
});

test("a detached controller never acknowledges an upload after changing accounts", async () => {
  const { driver, controller } = await setup({ offline: false });
  driver.pending.set(first, recording(first));
  const release = deferred<void>();
  const upload = driver.upload.bind(driver);
  driver.upload = async id => { const receipt = await upload(id); await release.promise; return receipt; };
  const retry = controller.retry();
  await until(() => driver.uploadCalls.length === 1);
  controller.dispose();
  release.resolve();
  await retry;
  assert.notEqual(driver.pending.get(first)?.uploaded, true);
  assert.equal(controller.getSnapshot().uploads.confirmed.size, 0);
});

test("replaying an attached recording after a failed journal ACK keeps the original meeting in Trash", async () => {
  const { driver, controller, storage, repository } = await setup();
  repository.createDailyMeeting("2026-11-29", { ...recording(first), status: "ready" });
  await repository.flush();
  driver.pending.set(second, recording(second, { noteId: first, meetingId: first }));
  const acknowledge = driver.acknowledge.bind(driver);
  driver.acknowledge = async () => { throw new Error("journal failed"); };
  await controller.recover();
  const attached = repository.getSnapshot().notes.find(note => note.id === first)!;
  assert.equal(attached.content.content![0].attrs?.audioId, second);
  assert.equal(repository.trashNote(first), true);
  await repository.flush();
  controller.dispose();
  driver.acknowledge = acknowledge;
  const resumed = new NotesRepository(storage, "recording-test");
  await resumed.load();
  const recovery = new RecordingController(resumed, environment, driver, () => {});
  await recovery.recover();
  assert.deepEqual(driver.acknowledged, [second]);
  assert.equal(resumed.getSnapshot().notes.some(note => note.id === second), false);
  assert.equal(resumed.getSnapshot().trash.find(note => note.id === first)?.content.content?.[0].attrs?.audioId, second);
  assert.equal(recovery.getSnapshot().recentNoteId, undefined);
  assert.deepEqual(driver.discarded, []);
});

for (const daily of [true, false]) {
  test(`an editor meeting losing its block keeps ${daily ? "the selected Daily date" : "today for an ordinary note"}`, async () => {
    const { driver, controller, repository } = await setup();
    const day = daily ? addDays(localDateKey(), -1) : localDateKey();
    const id = daily ? repository.ensureDaily(day) : repository.create();
    const source = () => repository.getSnapshot().notes.find(note => note.id === id)!;
    const initial = source().content;
    repository.update(id, { content: { ...initial, content: [
      { type: "meeting", attrs: { id: first, title: "Встреча" }, content: [{ type: "paragraph" }] },
    ] } });

    const gate = deferred<void>();
    driver.pauseGate = gate.promise;
    const start = controller.editorAction({ type: "meeting-record", action: "start", meetingId: first }, source());
    await until(() => driver.pauseCalls === 1);
    repository.update(id, { content: initial });
    gate.resolve();
    await start;
    const recordingId = driver.active!.id;
    await controller.finish();
    await controller.recover();

    const notes = repository.getSnapshot().notes;
    assert.deepEqual(notes.flatMap(note => dailyCaptures(note)
      .filter(item => item.noteId === recordingId).map(() => dailyNoteDate(note))), [day]);
    assert.equal(driver.pending.get(recordingId)?.dailyDate, day);
    assert.equal(notes.find(note => note.id === recordingId)?.content.content?.[0].attrs?.audioId, recordingId);
    assert.deepEqual(driver.acknowledged, [recordingId]);
  });
}

test("a trashed target without this attachment still creates a fallback meeting", async () => {
  const { driver, controller, repository } = await setup();
  repository.createDailyMeeting("2026-11-29", { ...recording(first), status: "ready" });
  assert.equal(repository.trashNote(first), true);
  driver.pending.set(second, recording(second, { noteId: first, meetingId: first }));
  await controller.recover();
  assert.deepEqual(driver.acknowledged, [second]);
  assert.equal(repository.getSnapshot().notes.find(note => note.id === second)?.content.content?.[0].attrs?.audioId, second);
  assert.equal(repository.getSnapshot().trash.find(note => note.id === first)?.content.content?.[0].attrs?.audioId, first);
  assert.equal(controller.getSnapshot().recentNoteId, second);
});

test("a partial journal still imports healthy rows and never clears a missing original or its error", async () => {
  const { driver, controller } = await setup({ offline: false });
  const broken = recording(first, { playable: false, error: "Не удалось восстановить аудио" });
  driver.pending.set(first, broken);
  await controller.retry();
  controller.dismissError();
  const initial = driver.listPending.bind(driver);
  driver.pending.set(second, recording(second));
  driver.listPending = async () => ({
    unreadable: true,
    records: [...driver.pending.values()].filter(row => row.id !== first && !row.uploaded),
  });
  await controller.recover();
  await until(() => controller.getSnapshot().uploads.confirmed.has(second));
  const state = controller.getSnapshot();
  assert.equal(state.uploads.unreadable, true);
  assert.equal(state.uploads.items.get(first), "missing");
  assert.equal(state.retained?.[0].id, first);
  assert.equal(state.recoveryError, null);
  assert.deepEqual(driver.acknowledged, [second]);
  assert.deepEqual(driver.uploadCalls, [second]);
  assert.deepEqual(driver.discarded, []);
  driver.listPending = initial;
  await controller.recover();
  assert.ok(!controller.getSnapshot().uploads.unreadable);
  assert.equal(controller.getSnapshot().retained?.[0].id, first);
  assert.equal(controller.getSnapshot().recoveryError, null);
});

test("changing account during a Watch import cannot acknowledge the old account after flush", async () => {
  const { driver, controller, repository, storage } = await setup();
  const gate = deferred<void>();
  const write = storage.setItem.bind(storage);
  let writing = false;
  storage.setItem = async (key, value) => {
    writing = true;
    await gate.promise;
    await write(key, value);
  };
  driver.pending.set(first, recording(first, { source: "watch" }));
  const recovering = controller.recover();
  await until(() => writing);
  controller.dispose();
  gate.resolve();
  await recovering;
  assert.deepEqual(driver.acknowledged, []);
  assert.equal(driver.pending.get(first)?.userId, userId);
  controller.activate();
  await controller.recover();
  assert.deepEqual(driver.acknowledged, [first]);
  assert.equal(repository.getSnapshot().notes.length, 2);
});

test("the recorder retains independent errors while a failed media queue recovers in the background", async () => {
  const { driver, controller } = await setup({ offline: false });
  const read = driver.listPending.bind(driver);
  driver.listPending = async () => { throw new Error("private journal path"); };
  await controller.recover();
  assert.equal(controller.getSnapshot().uploads.unreadable, true);
  assert.equal(controller.getSnapshot().error, null);
  driver.listPending = read;
  driver.pending.set(first, recording(first, { status: "interrupted" }));
  driver.uploadFailures.add(first);
  await controller.retry();
  assert.match(controller.getSnapshot().error!, /прервана/);
  assert.equal(controller.getSnapshot().uploads.items.get(first), "unavailable");
  controller.dismissError();
  for (let i = 0; i < 2; i++) {
    await controller.recover();
    await until(() => driver.uploadCalls.length === i + 2);
    await until(() => controller.getSnapshot().uploads.items.get(first) === "unavailable");
    assert.equal(controller.getSnapshot().error, null);
  }
  assert.deepEqual(driver.acknowledged, [first]);
});

test("failed conversion keeps the original voice, successful conversion uses the same paused session", async () => {
  const { driver, controller, repository } = await setup();
  await controller.start({ kind: "voice", dailyDate: "2026-11-29" });
  controller.lockVoice();
  const id = driver.active!.id;
  await controller.setPaused(true);
  const original = driver.setMode.bind(driver);
  driver.setMode = async () => { throw new Error("Сбой перехода"); };
  assert.equal(await controller.lockMeeting(), false);
  assert.equal(controller.getSnapshot().active?.kind, "voice");
  assert.equal(controller.getSnapshot().active?.paused, true);
  assert.equal(controller.getSnapshot().active?.id, id);
  assert.equal(repository.getSnapshot().notes.length, 0);
  driver.setMode = original;
  assert.equal(await controller.lockMeeting(), true);
  assert.equal(controller.getSnapshot().active?.id, id);
  assert.equal(controller.getSnapshot().active?.paused, true);
  assert.equal(controller.editorState(id).recording?.externalControls, true);
  controller.openActiveMeeting();
  await controller.setPaused(false);
  await Promise.all([controller.finish(), controller.finish()]);
  assert.equal(driver.startCalls, 1);
  assert.equal(driver.stopCalls, 1);
  assert.deepEqual(driver.acknowledged, [id]);
  assert.equal(repository.getSnapshot().notes.length, 2);
});

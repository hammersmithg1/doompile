import type { JSONContent } from "@tiptap/core";
import { dailyNoteDate, localDateKey, validDateKey } from "./daily";
import { deviceOffline } from "./network";
import { changeUpload, emptyUploads, interruptedUpload, uploadList, verifyUpload, type Uploads } from "./uploads";
import { uuid, type Note } from "./model";
import type { NotesRepository } from "./repository";
import type {
  AudioRecording,
  EditorMediaAction,
  EditorMediaState,
  RecordingDriver,
  RecordingEnvironment,
  RecordingTarget,
} from "./recording-types";

export const minimumVoiceDuration = 650;
const validID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type RecordingSnapshot = {
  active: AudioRecording | null;
  phase: "idle" | "starting" | "recording" | "saving";
  startingKind?: "voice" | "meeting";
  held?: boolean;
  changing?: boolean;
  error: string | null;
  startError?: string | null;
  uploads: Uploads;
  unassigned: AudioRecording[];
  playback?: EditorMediaState["playback"];
  recentNoteId?: string;
  recoveryError?: string | null;
  retained?: AudioRecording[];
};
const message = (error: unknown, fallback: string) =>
  error instanceof Error && error.message ? error.message : fallback;
function contains(
  node: JSONContent,
  predicate: (node: JSONContent) => boolean,
): boolean {
  return (
    predicate(node) ||
    Boolean(node.content?.some((child) => contains(child, predicate)))
  );
}

/** Owns import ordering: audio file → note disk commit → Watch acknowledgement. */
export class RecordingController {
  private snapshot: RecordingSnapshot = {
    active: null,
    phase: "idle",
    error: null,
    uploads: emptyUploads,
    unassigned: [],
  };
  private listeners = new Set<() => void>();
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private samples: number[] = [];
  private bucket = 1;
  private sampleCount = 0;
  private cancelling?: Promise<void>;
  private recovering?: Promise<void>;
  private uploading?: Promise<void>;
  private retrying?: Promise<void>;
  private configured?: Promise<void>;
  private importing = new Map<string, Promise<void>>();
  private committing = new Set<string>();
  private imported = new Set<string>();
  private discarded = new Set<string>();
  private lastRecovery = Number.NEGATIVE_INFINITY;
  private pendingStartId?: string;
  private revision = 0;
  private lifecycle = 0;
  private disposed = false;
  private mutedRecoveryErrors = new Map<string, string>();
  private recoveryMessages = new Map<string, string>();
  constructor(
    private repository: NotesRepository,
    readonly environment: RecordingEnvironment,
    private driver: RecordingDriver,
    private openNote: (id: string) => void,
  ) {
    this.environment = { ...environment };
  }
  updateToken(token?: string) {
    this.environment.token = token;
  }
  activate() {
    if (!this.disposed) return;
    this.disposed = false;
    this.configured = undefined;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.lifecycle++;
    this.revision++;
    // Invalidate pending JS commands only. An active native recording belongs
    // to its file/account and remains available to the detached Stop control.
    if (!this.snapshot.active && this.snapshot.phase === "starting")
      this.set({ phase: "idle", startingKind: undefined });
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(fields: Partial<RecordingSnapshot>) {
    this.snapshot = { ...this.snapshot, ...fields };
    for (const listener of this.listeners) listener();
  }
  private configure() {
    return (this.configured ??= this.driver
      .configureAccount(this.environment.userId, this.environment.apiOrigin)
      .catch((error) => {
        this.configured = undefined;
        throw error;
      }));
  }
  private owned(recording: AudioRecording) {
    return (
      recording.userId === this.environment.userId &&
      recording.apiOrigin === this.environment.apiOrigin
    );
  }
  private url(id: string) {
    return `${this.environment.apiOrigin}/api/v2/media/${id}`;
  }
  private headers() {
    return {
      "X-Doompile-User-ID": this.environment.userId,
      ...(this.environment.token
        ? { Authorization: `Bearer ${this.environment.token}` }
        : {}),
    };
  }
  async connect() {
    if (this.disposed) return;
    try {
      await this.configure();
      if (this.disposed) return;
      await this.refresh();
      await this.recover();
    } catch (error) {
      this.set({
        error: message(error, "Не удалось открыть записи на устройстве."),
      });
    }
  }
  listen() {
    return this.driver.subscribe(() => {
      void this.refresh();
    });
  }
  async refresh() {
    if (this.disposed) return;
    const revision = this.revision;
    try {
      await this.configure();
      const state = await this.driver.getState();
      if (revision !== this.revision) return;
      const active =
        state.recording && this.owned(state.recording) ? state.recording : null;
      this.set({
        active,
        playback: state.playback,
        ...(!this.starting && !this.stopping && !this.cancelling
          ? { phase: active ? "recording" : "idle" }
          : {}),
      });
      if (
        !active &&
        !this.starting &&
        !this.stopping &&
        !this.cancelling &&
        performance.now() - this.lastRecovery > 2000
      )
        void this.recover();
    } catch (error) {
      this.set({ error: message(error, "Не удалось проверить запись.") });
    }
  }
  start(target: RecordingTarget, held = false): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.starting) return this.starting;
    if (this.snapshot.active || this.stopping || this.cancelling)
      return Promise.resolve();
    this.revision++;
    this.samples = [];
    this.bucket = 1;
    this.sampleCount = 0;
    this.set({
      held,
      phase: "starting",
      startingKind: target.kind,
      startError: null,
      error: null,
      recentNoteId: undefined,
    });
    const id = (this.pendingStartId = uuid());
    const lifecycle = this.lifecycle;
    const currentLifecycle = () => !this.disposed && lifecycle === this.lifecycle;
    const allowed = () => currentLifecycle() && !this.discarded.has(id);
    this.starting = (async () => {
      await this.configure();
      if (!allowed()) return;
      await this.driver.pause();
      if (!allowed()) return;
      const recording = await this.driver.start({
        ...target,
        id,
        userId: this.environment.userId,
        apiOrigin: this.environment.apiOrigin,
        startedAt: new Date().toISOString(),
        durationMs: 0,
        status: "recording",
        source: "phone",
        mimeType: "audio/mp4",
      });
      if (allowed()) this.set({ active: recording, phase: "recording" });
    })()
      .catch((error) => {
        // Releasing a short gesture cancels capture, not a real microphone
        // denial/unsupported error returned while permission was pending.
        if (!currentLifecycle()) return;
        this.set({
          phase: "idle",
          held: false,
          startError: message(
            error,
            "Не удалось начать запись. Проверь доступ к микрофону.",
          ),
        });
      })
      .finally(() => {
        this.starting = undefined;
        this.pendingStartId = undefined;
        this.set({ startingKind: undefined });
      });
    return this.starting;
  }
  lockVoice() {
    if (!this.disposed && this.snapshot.held) this.set({ held: false });
  }
  async level(id: string) {
    if (!this.driver.level || this.disposed || this.snapshot.active?.id !== id) return 0;
    const value = await this.driver.level(id).catch(() => 0);
    if (!Number.isFinite(value) || this.snapshot.active?.id !== id || this.snapshot.active.paused) return 0;
    const level = Math.max(0, Math.min(1, value));
    // Keep an envelope of the actual signal. Pairwise reduction bounds memory
    // even if the microphone stays on for hours.
    if (this.snapshot.active.kind === "voice") {
      const index = Math.floor(this.sampleCount++ / this.bucket);
      this.samples[index] = Math.max(level, this.samples[index] ?? 0);
      if (this.samples.length === 256) {
        this.samples = Array.from({ length: 128 }, (_, i) => Math.max(this.samples[2*i], this.samples[2*i+1]));
        this.bucket *= 2;
      }
    }
    return level;
  }
  private waveform() {
    const samples = this.samples;
    if (!samples.some((level) => level > 0)) return undefined;
    const count = 36;
    return Array.from({ length: count }, (_, i) => {
      const start = Math.floor(i * samples.length / count);
      const end = Math.max(start + 1, Math.floor((i + 1) * samples.length / count));
      return Math.round(15 * Math.max(...samples.slice(start, end))).toString(16);
    }).join("");
  }
  async setPaused(paused: boolean) {
    const { active, changing, phase } = this.snapshot;
    if (!this.driver.setPaused || !active || phase !== "recording" || this.disposed || changing) return;
    this.revision++;
    this.set({ changing: true, error: null });
    try {
      await this.driver.setPaused(active.id, paused);
      if (this.disposed || this.snapshot.active?.id !== active.id) return;
      this.revision++;
      await this.refresh();
    } catch (error) {
      this.set({ error: message(error, "Не удалось изменить состояние записи.") });
    } finally {
      this.set({ changing: false });
    }
  }
  async lockMeeting() {
    await this.starting;
    if (this.disposed || !this.snapshot.active || this.snapshot.changing || this.stopping || this.cancelling) return false;
    this.set({ changing: true });
    const id = this.snapshot.active.id;
    try {
      this.revision++;
      const active = await this.driver.setMode("meeting");
      if (this.disposed || this.snapshot.active?.id !== id || active.id !== id) return false;
      if (active.kind !== "meeting") throw new Error("Запись продолжается как голосовое сообщение.");
      this.revision++;
      this.set({ active, error: null, held: false });
      await this.refresh();
      return true;
    } catch (error) {
      this.set({
        error: message(
          error,
          "Не удалось переключиться на встречу. Голосовое можно сохранить.",
        ),
      });
      return false;
    } finally {
      this.set({ changing: false });
    }
  }
  finish(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.cancelling) return this.cancelling;
    if (this.stopping) return this.stopping;
    this.revision++;
    this.stopping = (async () => {
      await this.starting;
      if (!this.snapshot.active) return;
      this.set({ phase: "saving", error: null });
      const recording = await this.driver.stop();
      const waveform = recording.kind === "voice" ? this.waveform() : undefined;
      this.set({ active: null, held: false });
      await this.importRecording(waveform ? { ...recording, waveform } : recording);
      void this.recover();
    })()
      .catch((error) => {
        this.set({
          error: message(
            error,
            "Не удалось закончить запись. Оригинал остаётся на устройстве.",
          ),
        });
      })
      .finally(() => {
        this.stopping = undefined;
        this.set({ phase: this.snapshot.active ? "recording" : "idle" });
        void this.refresh();
      });
    return this.stopping;
  }
  cancel(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.stopping) return this.stopping;
    if (this.cancelling) return this.cancelling;
    const id = this.snapshot.active?.id ?? this.pendingStartId;
    if (id && this.committing.has(id))
      return this.importing.get(id) ?? Promise.resolve();
    if (id) this.discarded.add(id);
    this.revision++;
    this.cancelling = (async () => {
      await this.starting;
      if (!id) return;
      let cancelled = false;
      const state = await this.driver.getState();
      if (state.recording?.id === id) {
        await this.driver.cancel();
        cancelled = true;
      }
      const { pending, unreadable } = await this.pendingRecordings();
      if (pending.some(recording => recording.id === id && this.owned(recording))) {
        await this.driver.discard(id);
        cancelled = true;
      } else if (unreadable && !cancelled) throw new Error("Не удалось проверить отмену записи. Проверь хранилище.");
      this.set({ active: null, held: false, phase: "idle", ...(cancelled ? { error: null } : {}) });
    })()
      .catch((error) => {
        if (id) this.discarded.delete(id);
        this.set({
          error: message(
            error,
            "Не удалось отменить запись. Она остаётся на устройстве.",
          ),
        });
      })
      .finally(() => {
        this.cancelling = undefined;
        void this.refresh();
      });
    return this.cancelling;
  }
  private importRecording(recording: AudioRecording): Promise<void> {
    const lifecycle = this.lifecycle;
    const current = () => !this.disposed && lifecycle === this.lifecycle && !this.discarded.has(recording.id);
    if (
      !current() ||
      !this.owned(recording) ||
      recording.status === "recording" ||
      recording.imported ||
      this.imported.has(recording.id)
    )
      return Promise.resolve();
    if (
      !validID.test(recording.id) ||
      !["voice", "meeting"].includes(recording.kind) ||
      !["ready", "interrupted"].includes(recording.status) ||
      !Number.isFinite(recording.durationMs) ||
      recording.durationMs < 0 ||
      !Number.isFinite(Date.parse(recording.startedAt))
    )
      return Promise.reject(
        new Error(
          "Не удалось прочитать сведения об аудиозаписи. Оригинал сохранён на устройстве.",
        ),
      );
    if (recording.playable === false || recording.bytes === 0)
      return Promise.reject(
        new Error(
          recording.error ||
            "Не удалось восстановить аудио после прерывания. Оригинал сохранён на устройстве.",
        ),
      );
    if (
      recording.kind === "voice" && recording.status === "ready" &&
      recording.durationMs < minimumVoiceDuration
    ) {
      this.discarded.add(recording.id);
      return this.driver.discard(recording.id).catch(error => {
        this.discarded.delete(recording.id);
        throw error;
      });
    }
    if (!recording.uploaded && !this.snapshot.uploads.items.has(recording.id))
      this.setUploads(changeUpload(this.snapshot.uploads, recording.id, "queued"));
    const previous = this.importing.get(recording.id);
    if (previous) return previous;
    const work = (async () => {
      if (!this.repository.getSnapshot().ready) {
        await this.repository.load();
        if (!this.repository.getSnapshot().ready)
          throw new Error(
            "Не удалось открыть заметки. Аудио сохранено отдельно на устройстве.",
          );
      }
      if (!current()) return;
      this.committing.add(recording.id);
      let noteId: string | undefined;
      const metadata = {
        ...recording,
        durationMs: Math.max(1, Math.round(recording.durationMs)),
        status:
          recording.status === "interrupted"
            ? ("interrupted" as const)
            : ("ready" as const),
      };
      const date = validDateKey(recording.dailyDate)
        ? recording.dailyDate
        : localDateKey(new Date(recording.startedAt));
      if (recording.kind === "meeting") {
        const attached =
          recording.noteId &&
          recording.meetingId &&
          this.repository.attachMeetingRecording(
            recording.noteId,
            recording.meetingId,
            metadata,
          );
        // The user may have trashed the meeting after the document was
        // committed but before the recorder could update its own journal.
        // A missing attachment still needs the ordinary fallback meeting.
        const archived = !attached && recording.noteId && this.repository.getSnapshot().trash.some(note =>
          note.id === recording.noteId && contains(note.content, node => node.attrs?.audioId === recording.id));
        if (!archived) noteId = attached ? recording.noteId : this.repository.createDailyMeeting(date, metadata);
      } else this.repository.appendDailyVoice(date, metadata);
      try {
        await this.repository.flush();
      } catch {
        throw new Error("Не удалось сохранить заметку. Проверь свободное место и повтори сохранение.");
      }
      if (!current()) return;
      try {
        await this.driver.acknowledge(recording.id);
      } catch {
        throw new Error(recording.source === "watch"
          ? "Не удалось подтвердить импорт с часов. Проверь место на iPhone и повтори передачу."
          : "Не удалось подтвердить сохранение аудио. Проверь свободное место и повтори попытку.");
      }
      if (!current()) return;
      this.imported.add(recording.id);
      this.set({
        recentNoteId: noteId && this.repository.getSnapshot().notes.some(note => note.id === noteId) ? noteId : undefined,
        ...(recording.status === "interrupted"
          ? {
              error:
                "Запись была прервана. Сохранившаяся часть добавлена в заметки.",
            }
          : {}),
      });
    })().finally(() => {
      this.importing.delete(recording.id);
      this.committing.delete(recording.id);
    });
    this.importing.set(recording.id, work);
    return work;
  }
  recover(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.recovering) return this.recovering;
    this.lastRecovery = performance.now();
    const lifecycle = this.lifecycle;
    const current = () => !this.disposed && lifecycle === this.lifecycle;
    this.recovering = (async () => {
      await this.configure();
      if (!current()) return;
      const { pending, unreadable } = await this.pendingRecordings();
      if (!current()) return;
      this.set({
        unassigned: pending.filter(
          (recording) =>
            recording.source === "watch" &&
            !recording.userId && !recording.apiOrigin &&
            recording.status !== "recording",
        ),
      });
      const errors = new Map<string, string>();
      const retained: AudioRecording[] = [];
      if (unreadable) {
        const found = new Set(pending.map(file => file.id));
        for (const file of this.snapshot.retained ?? []) {
          const reason = this.recoveryMessages.get(file.id);
          if (!found.has(file.id) && reason) {
            retained.push(file);
            errors.set(file.id, reason);
          }
        }
      }
      for (const recording of pending) {
        if (!current()) return;
        try {
          await this.importRecording(recording);
        } catch (error) {
          errors.set(
            recording.id,
            message(
              error,
              "Не удалось добавить аудио в заметки. Оригинал сохранён на устройстве.",
            ),
          );
          retained.push(recording);
        }
      }
      if (!current()) return;
      this.recoveryMessages = errors;
      const visible = retained.filter(
        (recording) =>
          this.mutedRecoveryErrors.get(recording.id) !==
          errors.get(recording.id),
      );
      this.set({
        retained: [
          ...visible,
          ...retained.filter((recording) => !visible.includes(recording)),
        ],
        recoveryError:
          [...new Set(visible.map((recording) => errors.get(recording.id)!))]
            .slice(0, 2)
            .join(" ") || null,
      });
      if (!this.environment.offline && !deviceOffline()) void this.upload();
    })()
      .catch(() => {
        if (current()) this.setUploads({ ...this.snapshot.uploads, unreadable: true });
      })
      .finally(() => {
        this.recovering = undefined;
      });
    return this.recovering;
  }
  private setUploads(uploads: Uploads) {
    this.set({ uploads });
  }

  private async pendingRecordings() {
    const previous = this.snapshot.uploads;
    const lifecycle = this.lifecycle;
    const result = await this.driver.listPending();
    const unreadable = !Array.isArray(result);
    const pending = unreadable ? result.records : result;
    // A microphone release may have enqueued another recording while the
    // journal was being read. An older list must not remove that new entry.
    if (!this.disposed && lifecycle === this.lifecycle && previous === this.snapshot.uploads) {
      const ids = pending
        .filter(row => this.owned(row) && !row.uploaded && row.status !== "recording" &&
          !this.discarded.has(row.id))
        .map(row => row.id);
      // An incomplete scan is not a receipt for files that disappeared.
      const uploads = uploadList(previous, ids);
      if (unreadable) {
        const items = new Map(uploads.items);
        for (const [id, state] of previous.items) {
          if (!items.has(id) && !this.discarded.has(id))
            items.set(id, state === "queued" || state === "sending" ? "missing" : state);
        }
        uploads.items = items;
      }
      this.setUploads(unreadable ? { ...uploads, unreadable: true } : uploads);
    }
    return { pending, unreadable };
  }

  private upload(): Promise<void> {
    if (this.uploading) return this.uploading;
    const lifecycle = this.lifecycle;
    const current = () => !this.disposed && this.lifecycle === lifecycle;
    this.uploading = (async () => {
      const attempted = new Set<string>();
      while (current()) {
        const { pending } = await this.pendingRecordings();
        if (!current() || deviceOffline()) break;
        const batch = pending.filter(row =>
          this.owned(row) && !row.uploaded && row.status !== "recording" &&
          !this.discarded.has(row.id) && row.playable !== false &&
          (row.imported || this.imported.has(row.id)) && !attempted.has(row.id));
        if (!batch.length) break;
        for (const recording of batch) {
          if (!current() || deviceOffline()) return;
          const { id, mimeType, bytes } = recording;
          attempted.add(id);
          this.setUploads(changeUpload(this.snapshot.uploads, id, "sending"));
          try {
            const response = await this.driver.upload(id, this.url(id), {
              ...this.headers(), "Content-Type": mimeType,
            });
            verifyUpload(response, id, mimeType, bytes);
          } catch (error) {
            if (!current()) return;
            const state = interruptedUpload(error);
            this.setUploads(changeUpload(this.snapshot.uploads, id, state));
            if (state === "queued") return;
            continue;
          }
          if (!current()) return;
          try {
            await this.driver.markUploaded(id);
            if (current()) this.setUploads(changeUpload(this.snapshot.uploads, id, "confirmed"));
          } catch {
            if (current()) this.setUploads(changeUpload(this.snapshot.uploads, id, "journal"));
          }
        }
      }
    })()
      .catch(() => {
        if (current()) this.setUploads({ ...this.snapshot.uploads, unreadable: true });
      })
      .finally(() => {
        this.uploading = undefined;
      });
    return this.uploading;
  }
  async claim(id: string) {
    if (
      !this.driver.claim ||
      !this.snapshot.unassigned.some((recording) => recording.id === id)
    )
      return;
    try {
      await this.driver.claim(
        id,
        this.environment.userId,
        this.environment.apiOrigin,
      );
      await this.recover();
    } catch (error) {
      this.set({
        error: message(error, "Не удалось добавить запись с часов."),
      });
    }
  }
  dismissError() {
    // A failed start has no recording to recover. Closing that message must
    // leave the original, its export and any import error available.
    if (this.snapshot.startError) {
      this.set({ startError: null });
      return;
    }
    for (const [id, error] of this.recoveryMessages)
      this.mutedRecoveryErrors.set(id, error);
    this.set({
      error: null,
      recoveryError: null,
      recentNoteId: undefined,
    });
  }
  retry() {
    if (this.disposed) return Promise.resolve();
    return this.retrying ??= this.retryOnce().finally(() => { this.retrying = undefined; });
  }
  private async retryOnce() {
    try {
      this.mutedRecoveryErrors.clear();
      this.set({ error: null });
      await this.repository.retry();
      await this.recover();
      await this.uploading;
    } catch (error) {
      this.set({
        error: message(
          error,
          "Не удалось сохранить запись. Оригинал остаётся на устройстве.",
        ),
      });
    }
  }
  async exportRecording(id: string, { inline = false } = {}) {
    if (this.disposed) return false;
    const lifecycle = this.lifecycle;
    try {
      await this.driver.exportRecording(id);
      // The driver starts a download or opens a share sheet. Cancelling
      // that sheet doesn't indicate a failed export or remove the original.
      return true;
    } catch {
      if (!inline && !this.disposed && lifecycle === this.lifecycle)
        this.set({ error: "Не удалось открыть оригинал. Проверь файл на устройстве." });
      return false;
    }
  }
  viewed(id: string) {
    if (this.snapshot.recentNoteId === id)
      this.set({ recentNoteId: undefined });
  }
  openActiveMeeting() {
    const { active, phase } = this.snapshot;
    if (this.disposed || !active || active.kind !== "meeting" || phase !== "recording") return;
    const id = active.noteId ?? this.repository.openLiveMeeting(active.id, active.startedAt);
    if (id && this.repository.getSnapshot().notes.some((note) => note.id === id)) {
      this.openNote(id);
    } else {
      this.set({ error: "Не удалось открыть заметку встречи. Запись продолжается." });
    }
  }
  openRecent() {
    const id = this.snapshot.recentNoteId;
    if (
      id &&
      this.repository.getSnapshot().notes.some((note) => note.id === id)
    )
      this.openNote(id);
    else
      this.set({ error: "Заметка пока недоступна или была удалена." });
  }
  async play(id: string) {
    if (this.disposed) return;
    if (!validID.test(id)) return;
    if (this.snapshot.active || this.starting) {
      this.set({ error: "Сначала заверши текущую запись." });
      return;
    }
    try {
      await this.driver.play(id, this.url(id), this.headers());
      await this.refresh();
    } catch (error) {
      this.set({ error: message(error, "Не удалось воспроизвести аудио.") });
    }
  }
  async seek(id: string, positionMs: number) {
    if (this.disposed || !this.driver.seek || this.snapshot.active || this.starting ||
        this.snapshot.playback?.id !== id || !Number.isFinite(positionMs)) return;
    try {
      await this.driver.seek(id, Math.max(0, Math.round(positionMs)));
      if (this.snapshot.playback?.id === id) await this.refresh();
    } catch (error) {
      if (this.snapshot.playback?.id === id)
        this.set({ error: message(error, "Не удалось перемотать аудио.") });
    }
  }
  async pause() {
    if (this.disposed) return;
    try {
      await this.driver.pause();
      await this.refresh();
    } catch (error) {
      this.set({ error: message(error, "Не удалось приостановить аудио.") });
    }
  }
  editorState(note: Note | string): EditorMediaState {
    const noteId = typeof note === "string" ? note : note.id;
    const noteLinks: NonNullable<EditorMediaState["noteLinks"]> = {};
    if (typeof note !== "string")
      contains(note.content, (node) => {
        if (
          (node.type === "meetingLink" || node.type === "noteLink") &&
          typeof node.attrs?.noteId === "string"
        ) {
          const target = this.repository
            .getSnapshot()
            .notes.find((item) => item.id === node.attrs!.noteId);
          noteLinks[node.attrs.noteId] = {
            title:
              target?.title.trim() || String(node.attrs.title || "Встреча"),
            available: Boolean(target),
          };
        }
        return false;
      });
    const active = this.snapshot.active;
    return {
      ...(active
        ? {
            recording: {
              externalControls: true,
              meetingId: active.kind === "meeting" && (active.noteId ?? active.id) === noteId
                ? active.meetingId ?? active.id : undefined,
              id: active.id,
              status: "recording" as const,
              durationMs: active.durationMs,
              paused: active.paused,
            },
          }
        : {}),
      playback: this.snapshot.playback,
      noteLinks,
      ...(this.snapshot.startError ? { recordingStartFailed: true } : {}),
      ...(this.snapshot.error ? { error: this.snapshot.error } : {}),
    };
  }
  async editorAction(action: EditorMediaAction, note: Note, readOnly = false) {
    if (action.type === "note-open") {
      if (
        validID.test(action.noteId) &&
        this.repository
          .getSnapshot()
          .notes.some((item) => item.id === action.noteId)
      )
        this.openNote(action.noteId);
      else
        this.set({
          error: "Заметка пока недоступна или была удалена.",
        });
    } else if (action.type === "audio-playback") {
      if (
        !contains(
          note.content,
          (node) =>
            ["meeting", "audio"].includes(node.type ?? "") &&
            node.attrs?.audioId === action.audioId,
        )
      )
        return;
      if (action.action === "play") await this.play(action.audioId);
      else if (action.action === "seek") await this.seek(action.audioId, action.positionMs);
      else if (action.action === "pause" && this.snapshot.playback?.id === action.audioId) await this.pause();
    } else if (action.type === "meeting-record" && !readOnly) {
      if (
        !contains(
          note.content,
          (node) =>
            node.type === "meeting" && node.attrs?.id === action.meetingId,
        )
      )
        return;
      if (action.action === "stop") {
        const { active } = this.snapshot;
        if (active?.kind === "meeting" && (active.meetingId ?? active.id) === action.meetingId &&
            (active.noteId ?? active.id) === note.id)
          await this.finish();
      } else
        await this.start({
          kind: "meeting",
          // Keep the original day if the block disappears before attachment.
          dailyDate: dailyNoteDate(note) ?? localDateKey(),
          noteId: note.id,
          meetingId: action.meetingId,
        });
    }
  }
}

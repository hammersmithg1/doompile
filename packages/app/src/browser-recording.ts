import { UploadError, uploadIssue } from "./uploads";
import type {
  AudioPlayback,
  AudioRecording,
  RecordingDriver,
  RecordingDriverState,
  RecordingKind,
} from "./recording-types";

type Stored = {
  key: string;
  owner: string;
  recording: AudioRecording;
  chunks: number;
  blob?: Blob;
  cancelled?: boolean;
};
type Chunk = { key: string; blob?: Blob; bytes?: ArrayBuffer };
type Session = {
  recording: AudioRecording;
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: number;
  bytes: number;
  // Wall time labels the recording. Only monotonic timestamps measure captured audio.
  startTick?: number;
  finalizing: boolean;
  stopTick?: number;
  pauseTick?: number;
  pausedMs: number;
  meter?: { context: AudioContext; analyser: AnalyserNode; samples: Uint8Array<ArrayBuffer> } | null;
  failure?: unknown;
  interrupted?: string;
  cancelled?: boolean;
  finished: Promise<AudioRecording>;
  resolve: (recording: AudioRecording) => void;
  reject: (error: unknown) => void;
};
function elapsed(session: Session) {
  if (session.startTick === undefined) return 0;
  const end = session.pauseTick ?? session.stopTick ?? performance.now();
  return Math.max(0, Math.round(end - session.startTick - session.pausedMs));
}
let database: Promise<IDBDatabase> | undefined;
function openDatabase(): Promise<IDBDatabase> {
  return (database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("doompile-audio-v1", 1);
    let abandoned = false;
    request.onupgradeneeded = () => {
      const recordings = request.result.createObjectStore("recordings", {
        keyPath: "key",
      });
      recordings.createIndex("owner", "owner");
      request.result.createObjectStore("chunks", { keyPath: "key" });
    };
    request.onerror = () => {
      database = undefined;
      reject(request.error);
    };
    request.onblocked = () => {
      abandoned = true;
      database = undefined;
      reject(new Error("Хранилище аудио занято другой вкладкой."));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (abandoned) {
        db.close();
        return;
      }
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
  }));
}
async function read<T>(
  store: string,
  key: IDBValidKey,
): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, "readonly");
    const request = transaction.objectStore(store).get(key);
    let value: T | undefined;
    request.onsuccess = () => {
      value = request.result;
    };
    transaction.oncomplete = () => resolve(value);
    transaction.onerror = transaction.onabort = () =>
      reject(
        transaction.error ??
          new Error("Не удалось прочитать аудио на устройстве."),
      );
  });
}
/** Read-modify-write stays in one transaction, including across browser tabs. */
async function changeStored(
  key: string,
  change: (
    current: Stored | undefined,
    chunks: IDBObjectStore,
  ) => Stored | null,
): Promise<Stored | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(["recordings", "chunks"], "readwrite");
    const recordings = transaction.objectStore("recordings");
    const request = recordings.get(key);
    let saved: Stored | undefined, failure: unknown;
    request.onsuccess = () => {
      try {
        const next = change(request.result, transaction.objectStore("chunks"));
        if (next) {
          recordings.put(next);
          saved = next;
        } else recordings.delete(key);
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(saved);
    transaction.onerror = (event) => {
      failure ??= (event.target as IDBRequest)?.error;
    };
    transaction.onabort = () =>
      reject(
        failure ??
          transaction.error ??
          new Error("Не удалось сохранить аудио на устройстве."),
      );
  });
}

export type ImportedVoice = {
  id: string;
  startedAt: string;
  dailyDate: string;
  durationMs: number;
  bytes: ArrayBuffer;
};

/** Confirmed imports use the same local playback and upload queue as recordings.
 * The daily block is written by the importer, never recreated by recovery. */
export async function storeImportedVoice(userId: string, voice: ImportedVoice) {
  const { bytes, ...metadata } = voice;
  if (!userId || userId.includes("|") || !bytes.byteLength)
    throw new Error("Не удалось определить владельца голосового сообщения.");
  const owner = "|" + userId;
  const key = owner + "|" + voice.id;
  await changeStored(key, (saved, chunks) => {
    if (saved) {
      // A retry or a second tab must preserve the upload status.
      if (saved.cancelled || saved.owner !== owner || saved.recording.bytes !== bytes.byteLength ||
          saved.recording.status !== "ready" || saved.recording.startedAt !== voice.startedAt)
        throw new Error("Голосовое сообщение с этим номером уже существует.");
      return saved;
    }
    chunks.put({ key: key + "|0000000000", bytes });
    return {
      key,
      owner,
      recording: {
        ...metadata,
        kind: "voice",
        userId,
        apiOrigin: "",
        status: "ready",
        mimeType: "audio/mp4",
        source: "browser",
        bytes: bytes.byteLength,
        imported: true,
        uploaded: false,
        playable: true,
      },
      chunks: 1,
    };
  });
}

/** Chunks are the durable audio source; note JSON never carries bytes or URLs. */
export class BrowserRecordingDriver implements RecordingDriver {
  private owner = "";
  private accountId = "";
  private session: Session | null = null;
  private starting = false;
  private cancelStart = false;
  private releaseLock?: () => void;
  private writing: Promise<void> = Promise.resolve();
  private chunkBytes = false;
  private lastFinished?: Promise<AudioRecording>;
  private listeners = new Set<() => void>();
  private player?: HTMLAudioElement;
  private objectURL?: string;
  private playback?: AudioPlayback;
  private playEpoch = 0;
  private playRequest?: AbortController;
  private recovery?: Promise<void>;
  private wakeLock?: WakeLockSentinel;
  private wakeRequest?: Promise<void>;
  private wakeVisibility = () => {
    if (document.visibilityState === "visible" && this.session)
      void this.keepAwake(this.session);
  };
  private emit = () => {
    for (const listener of this.listeners) listener();
  };
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  async configureAccount(userId: string, apiOrigin: string) {
    const owner = `${apiOrigin}|${userId}`;
    if (this.owner && this.owner !== owner)
      throw new Error(
        "Запись принадлежит другому аккаунту. Открой его отдельно.",
      );
    this.owner = owner;
    this.accountId = userId;
  }
  private key(id: string) {
    return `${this.owner}|${id}`;
  }
  private chunksKey(id: string) {
    return IDBKeyRange.bound(`${this.key(id)}|`, `${this.key(id)}|\uffff`);
  }
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.writing.then(work, work);
    this.writing = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  private async owned(): Promise<Stored[]> {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction("recordings", "readonly");
      const request = transaction
        .objectStore("recordings")
        .index("owner")
        .getAll(this.owner);
      let value: Stored[] = [];
      request.onsuccess = () => {
        value = request.result;
      };
      transaction.oncomplete = () => resolve(value);
      transaction.onerror = transaction.onabort = () =>
        reject(transaction.error);
    });
  }
  private async acquireLock() {
    if (!navigator.locks)
      throw new Error(
        "Для надёжной записи открой приложение или современный браузер.",
      );
    await new Promise<void>((resolve, reject) => {
      let release!: () => void;
      const hold = new Promise<void>((done) => {
        release = done;
      });
      void navigator.locks
        .request(
          `doompile-recording:${this.owner}`,
          { ifAvailable: true },
          async (lock) => {
            if (!lock) {
              reject(new Error("Запись уже идёт в другой вкладке."));
              return;
            }
            this.releaseLock = release;
            resolve();
            await hold;
          },
        )
        .catch(reject);
    });
  }
  private async keepAwake(session: Session) {
    if (
      this.session !== session ||
      session.recording.kind !== "meeting" ||
      document.visibilityState !== "visible" ||
      !navigator.wakeLock ||
      (this.wakeLock && !this.wakeLock.released)
    )
      return;
    if (this.wakeRequest) return this.wakeRequest;
    this.wakeRequest = (async () => {
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (this.session !== session || session.recording.kind !== "meeting") {
          await lock.release();
          return;
        }
        this.wakeLock = lock;
        lock.addEventListener(
          "release",
          () => {
            if (this.wakeLock === lock) this.wakeLock = undefined;
          },
          { once: true },
        );
      } catch {
        /* A browser can deny or revoke screen wake locks. */
      }
    })().finally(() => {
      this.wakeRequest = undefined;
    });
    return this.wakeRequest;
  }
  private releaseSession(session: Session) {
    void session.meter?.context.close().catch(() => {});
    session.meter = null;
    session.stream.getTracks().forEach((track) => track.stop());
    if (this.session !== session) return;
    this.session = null;
    this.releaseLock?.();
    this.releaseLock = undefined;
    document.removeEventListener("visibilitychange", this.wakeVisibility);
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = undefined;
  }
  async start(recording: AudioRecording): Promise<AudioRecording> {
    if (!this.owner) throw new Error("Сначала открой аккаунт для записи.");
    if (this.session || this.starting) throw new Error("Запись уже идёт.");
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    )
      throw new Error("Запись микрофона недоступна в этом браузере.");
    this.starting = true;
    this.cancelStart = false;
    this.lastFinished = undefined;
    let session: Session | undefined,
      stream: MediaStream | undefined,
      created = false;
    try {
      await this.pause();
      await this.recovery;
      await this.acquireLock();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: true,
        },
      }).catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "NotAllowedError")
          throw new Error("Разреши доступ к микрофону в настройках сайта и начни запись снова.");
        throw error;
      });
      if (this.cancelStart) throw new Error("Начало записи отменено.");
      const mimeType = [
        "audio/mp4;codecs=mp4a.40.2",
        "audio/mp4;codecs=opus",
        "audio/mp4",
        "audio/webm;codecs=opus",
        "audio/ogg;codecs=opus",
      ].find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 32000,
      });
      let resolve!: Session["resolve"], reject!: Session["reject"];
      const finished = new Promise<AudioRecording>((done, failed) => {
        resolve = done;
        reject = failed;
      });
      session = {
        recording: {
          ...recording,
          mimeType: recorder.mimeType || mimeType || "audio/webm",
          source: "browser",
          startedAt: new Date().toISOString(),
        },
        recorder,
        stream,
        chunks: 0,
        bytes: 0,
        pausedMs: 0,
        finalizing: false,
        finished,
        resolve,
        reject,
      };
      this.session = session;
      this.lastFinished = finished;
      const current = session;
      void finished.catch(() => {
        this.emit();
      });
      await this.enqueue(async () => {
        await changeStored(this.key(recording.id), (saved) => {
          if (saved)
            throw new Error("Эта запись уже существует на устройстве.");
          return {
            key: this.key(recording.id),
            owner: this.owner,
            recording: current.recording,
            chunks: 0,
          };
        });
        created = true;
      });
      recorder.ondataavailable = (event) => {
        if (!event.data.size || this.session !== current) return;
        const chunk = current.chunks++;
        current.bytes += event.data.size;
        const durationMs = elapsed(current);
        void this.enqueue(async () => {
          const save = (part: { blob: Blob } | { bytes: ArrayBuffer }) =>
            changeStored(this.key(current.recording.id), (saved, chunks) => {
              if (!saved)
                throw new Error("Не удалось открыть запись на устройстве.");
              chunks.put({
                key: `${this.key(current.recording.id)}|${String(chunk).padStart(10, "0")}`,
                ...part,
              } satisfies Chunk);
              return {
                ...saved,
                recording: {
                  ...saved.recording,
                  kind: current.recording.kind,
                  durationMs,
                },
                chunks: Math.max(saved.chunks, chunk + 1),
              };
            });
          if (this.chunkBytes)
            await save({ bytes: await event.data.arrayBuffer() });
          else {
            try {
              await save({ blob: event.data });
            } catch {
              // Some WebKit storage backends cannot serialize Blob, while
              // ArrayBuffer remains supported. Keep the same atomic update.
              await save({ bytes: await event.data.arrayBuffer() });
              this.chunkBytes = true;
            }
          }
        }).catch((error) => {
          current.failure = error;
          if (recorder.state !== "inactive") recorder.stop();
        });
        if (
          current.bytes >= 500 * 1024 * 1024 &&
          recorder.state !== "inactive"
        ) {
          current.interrupted =
            "Достигнут предел размера записи. Сохранившаяся часть добавлена в заметки.";
          recorder.stop();
        }
      };
      recorder.onerror = () => {
        current.interrupted =
          "Браузер прервал запись. Сохранившаяся часть осталась на устройстве.";
        if (recorder.state !== "inactive") recorder.stop();
      };
      recorder.onstop = () => {
        if (current.finalizing) return;
        current.finalizing = true;
        current.stopTick ??= performance.now();
        current.stream.getTracks().forEach((track) => track.stop());
        void this.finalize(current).then(current.resolve, current.reject);
      };
      // Keep the elapsed duration tied to actual capture, rather than IDB setup.
      current.recording = {
        ...current.recording,
        startedAt: new Date().toISOString(),
      };
      recorder.start(2000);
      current.startTick = performance.now();
      await this.enqueue(async () => {
        await changeStored(this.key(current.recording.id), (saved) => {
          if (!saved)
            throw new Error("Не удалось открыть запись на устройстве.");
          return {
            ...saved,
            recording: {
              ...saved.recording,
              startedAt: current.recording.startedAt,
            },
          };
        });
      });
      if (this.cancelStart) {
        // Disposing an account view finalizes captured audio; it is not an
        // explicit user request to discard that account's recording.
        await this.stop();
        throw new Error("Начало записи отменено.");
      }
      document.addEventListener("visibilitychange", this.wakeVisibility);
      if (current.recording.kind === "meeting") void this.keepAwake(current);
      this.emit();
      return { ...current.recording };
    } catch (error) {
      if (session?.startTick !== undefined) {
        session.failure = error;
        if (session.recorder.state !== "inactive") session.recorder.stop();
        await session.finished.catch(() => {});
      } else {
        if (session) this.releaseSession(session);
        else {
          stream?.getTracks().forEach((track) => track.stop());
          this.releaseLock?.();
          this.releaseLock = undefined;
        }
        session?.reject(error);
        if (session && this.lastFinished === session.finished)
          this.lastFinished = undefined;
        if (created)
          await this.enqueue(async () => {
            await changeStored(this.key(recording.id), (saved, chunks) => {
              if (saved?.chunks || saved?.recording.imported)
                return saved ?? null;
              chunks.delete(this.chunksKey(recording.id));
              return null;
            });
          }).catch(() => {});
      }
      throw error;
    } finally {
      this.starting = false;
    }
  }
  private async finalize(session: Session): Promise<AudioRecording> {
    try {
      return await this.enqueue(async () => {
        const saved = await read<Stored>(
          "recordings",
          this.key(session.recording.id),
        );
        if (!saved) throw new Error("Запись не найдена.");
        const blob = await this.audioBlob(saved);
        const interrupted = Boolean(
          session.failure || session.interrupted || !blob.size,
        );
        const viable = interrupted
          ? await this.probe(blob)
          : { playable: blob.size > 0 };
        const final: AudioRecording = {
          ...session.recording,
          durationMs: elapsed(session),
          bytes: blob.size,
          status: interrupted ? "interrupted" : "ready",
          playable: viable.playable,
          ...(interrupted
            ? {
                error: viable.playable
                  ? session.interrupted ||
                    "Запись была прервана. Сохранившаяся часть добавлена в заметки."
                  : "Не удалось восстановить аудио. Сохранившиеся фрагменты можно скачать.",
              }
            : {}),
        };
        const stored = await changeStored(this.key(final.id), (current) => {
          if (!current) throw new Error("Запись не найдена.");
          // ACK/upload flags are owned by their own transactional updates.
          return {
            ...current,
            cancelled: current.cancelled || session.cancelled,
            recording: {
              ...current.recording,
              ...final,
              imported: current.recording.imported,
              uploaded: current.recording.uploaded,
            },
          };
        });
        return stored!.recording;
      });
    } finally {
      this.releaseSession(session);
      this.emit();
    }
  }
  async setPaused(id: string, paused: boolean) {
    const session = this.session;
    if (!session || session.recording.id !== id || session.startTick === undefined || session.finalizing ||
        session.recorder.state === "inactive") throw new Error("Запись не идёт.");
    if (paused && session.pauseTick === undefined) {
      session.recorder.pause();
      session.pauseTick = performance.now();
    } else if (!paused && session.pauseTick !== undefined) {
      session.recorder.resume();
      session.pausedMs += Math.max(0, performance.now() - session.pauseTick);
      session.pauseTick = undefined;
    }
    this.emit();
  }
  async level(id: string) {
    const session = this.session;
    if (!session || session.recording.id !== id || session.pauseTick !== undefined || session.finalizing) return 0;
    if (session.meter === undefined) {
      session.meter = null;
      let context: AudioContext | undefined;
      try {
        context = new AudioContext();
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        context.createMediaStreamSource(session.stream).connect(analyser);
        session.meter = { context, analyser, samples: new Uint8Array(analyser.fftSize) };
        if (context.state === "suspended") void context.resume().catch(() => {});
      } catch {
        // The meter is optional. Losing it must never stop the durable recorder.
        void context?.close().catch(() => {});
      }
    }
    if (!session.meter) return 0;
    const { analyser, samples } = session.meter;
    analyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
    return Math.min(1, Math.max(0, 1 + 20 * Math.log10(Math.sqrt(sum / samples.length)) / 55));
  }
  async setMode(kind: RecordingKind) {
    const session = this.session;
    if (!session || session.finalizing) throw new Error("Запись не началась.");
    await this.enqueue(async () => {
      await changeStored(this.key(session.recording.id), (saved) => {
        if (!saved) throw new Error("Запись не найдена.");
        return { ...saved, recording: { ...saved.recording, kind } };
      });
      if (this.session === session)
        session.recording = { ...session.recording, kind };
    });
    if (kind === "meeting") void this.keepAwake(session);
    else {
      void this.wakeLock?.release().catch(() => {});
      this.wakeLock = undefined;
    }
    this.emit();
    return { ...session.recording };
  }
  async stop() {
    const session = this.session;
    if (!session) {
      if (this.lastFinished) return this.lastFinished;
      throw new Error("Запись не началась.");
    }
    session.stopTick ??= performance.now();
    if (session.recorder.state !== "inactive") session.recorder.stop();
    return session.finished;
  }
  async cancel() {
    const session = this.session;
    if (!session) {
      if (this.lastFinished) await this.discard((await this.lastFinished).id);
      return;
    }
    session.cancelled = true;
    // The durable intent prevents another tab/recovery importing a cancelled clip.
    try {
      await this.enqueue(async () => {
        await changeStored(this.key(session.recording.id), (saved) => {
          if (saved?.recording.imported)
            throw new Error("Эта запись уже используется.");
          return saved ? { ...saved, cancelled: true } : null;
        });
      });
    } catch (error) {
      session.cancelled = false;
      throw error;
    }
    const final = await this.stop();
    await this.discard(final.id);
  }
  async discard(id: string) {
    if (this.session?.recording.id === id)
      throw new Error("Сначала останови запись.");
    await this.enqueue(async () => {
      await changeStored(this.key(id), (saved, chunks) => {
        if (saved?.recording.imported)
          throw new Error("Эта запись уже используется.");
        chunks.delete(this.chunksKey(id));
        return null;
      });
    });
  }
  async getState(): Promise<RecordingDriverState> {
    const session = this.session;
    return {
      recording: session
        ? {
            ...session.recording,
            durationMs: elapsed(session),
            paused: session.pauseTick !== undefined,
          }
        : null,
      playback: this.playback,
    };
  }
  private async audioBlob(saved: Stored): Promise<Blob> {
    if (saved.blob) return saved.blob;
    const db = await openDatabase();
    const values = await new Promise<Chunk[]>((resolve, reject) => {
      const transaction = db.transaction("chunks", "readonly");
      const request = transaction
        .objectStore("chunks")
        .getAll(this.chunksKey(saved.recording.id));
      let chunks: Chunk[] = [];
      request.onsuccess = () => {
        chunks = request.result;
      };
      transaction.oncomplete = () => resolve(chunks);
      transaction.onerror = transaction.onabort = () =>
        reject(
          transaction.error ??
            new Error("Не удалось прочитать фрагменты аудио."),
        );
    });
    return new Blob(
      values.map((value) => value.blob ?? value.bytes ?? new Uint8Array()),
      { type: saved.recording.mimeType },
    );
  }
  private async probe(
    blob: Blob,
  ): Promise<{ playable: boolean; durationMs?: number }> {
    if (!blob.size) return { playable: false };
    const url = URL.createObjectURL(blob);
    const player = new Audio();
    return new Promise((resolve) => {
      let done = false;
      const finish = (playable: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const durationMs =
          Number.isFinite(player.duration) && player.duration > 0
            ? player.duration * 1000
            : undefined;
        player.onloadeddata = player.oncanplay = player.onerror = null;
        player.removeAttribute("src");
        player.load();
        URL.revokeObjectURL(url);
        resolve({ playable, ...(durationMs ? { durationMs } : {}) });
      };
      const timer = setTimeout(() => finish(false), 5000);
      player.preload = "auto";
      player.onloadeddata = player.oncanplay = () => finish(true);
      player.onerror = () => finish(false);
      player.src = url;
      player.load();
    });
  }
  private async recover() {
    if (this.session || this.starting || !navigator.locks) return;
    await navigator.locks.request(
      `doompile-recording:${this.owner}`,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return;
        await this.enqueue(async () => {
          for (const saved of await this.owned()) {
            if (saved.cancelled) continue;
            if (saved.recording.status !== "recording") continue;
            const blob = await this.audioBlob(saved);
            if (!blob.size && !saved.chunks) {
              await changeStored(saved.key, () => null);
              continue;
            }
            const viable = await this.probe(blob);
            await changeStored(saved.key, (current) => {
              if (!current) return null;
              return {
                ...current,
                recording: {
                  ...current.recording,
                  status: "interrupted",
                  bytes: blob.size,
                  playable: viable.playable,
                  durationMs: Math.max(
                    1,
                    viable.durationMs ?? current.recording.durationMs,
                  ),
                  error: viable.playable
                    ? "Вкладка закрылась во время записи. Сохранившаяся часть добавлена в заметки."
                    : "Не удалось восстановить аудио после закрытия вкладки. Сохранившиеся фрагменты можно скачать.",
                },
              };
            });
          }
        });
      },
    );
  }
  async listPending() {
    await (this.recovery ??= this.recover().finally(() => {
      this.recovery = undefined;
    }));
    return (await this.owned())
      .filter(
        (value) =>
          !value.cancelled &&
          (!value.recording.imported || !value.recording.uploaded),
      )
      .map((value) => value.recording);
  }
  private update(id: string, fields: Partial<AudioRecording>) {
    return this.enqueue(async () => {
      await changeStored(this.key(id), (saved) => {
        if (!saved) throw new Error("Аудиозапись не найдена на устройстве.");
        return { ...saved, recording: { ...saved.recording, ...fields } };
      });
    });
  }
  acknowledge(id: string) {
    return this.update(id, { imported: true });
  }
  markUploaded(id: string) {
    return this.update(id, { uploaded: true });
  }
  async upload(id: string, url: string, headers: Record<string, string>) {
    const saved = await read<Stored>("recordings", this.key(id));
    if (!saved || saved.cancelled) throw new UploadError("missing");
    const blob = await this.audioBlob(saved);
    if (!blob.size || blob.size !== saved.recording.bytes) throw new UploadError("missing");
    const response = await fetch(url, {
      method: "PUT",
      headers: { ...headers, "Content-Type": saved.recording.mimeType },
      body: blob,
      credentials: "same-origin",
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok) throw new UploadError(uploadIssue(response.status));
    return await response.json() as unknown;
  }
  async exportRecording(id: string) {
    const saved = await read<Stored>("recordings", this.key(id));
    if (!saved) throw new Error("Аудиозапись не найдена на устройстве.");
    const blob = await this.audioBlob(saved);
    if (!blob.size) throw new Error("В записи не сохранилось аудиоданных.");
    const url = URL.createObjectURL(blob);
    const extension = saved.recording.mimeType.includes("mp4")
      ? "m4a"
      : saved.recording.mimeType.includes("ogg")
        ? "ogg"
        : saved.recording.mimeType.includes("wav")
          ? "wav"
          : "webm";
    const link = document.createElement("a");
    link.href = url;
    link.download = `Doompile-${id}.${extension}`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async play(id: string, url: string, headers: Record<string, string>) {
    if (this.session || this.starting)
      throw new Error("Сначала заверши запись.");
    const epoch = ++this.playEpoch;
    this.playRequest?.abort();
    this.playRequest = undefined;
    if (this.playback?.id === id && this.player) {
      const player = this.player;
      await player.play();
      if (epoch !== this.playEpoch || this.session || this.starting)
        player.pause();
      return;
    }
    this.player?.pause();
    this.player = undefined;
    if (this.objectURL) {
      URL.revokeObjectURL(this.objectURL);
      this.objectURL = undefined;
    }
    const saved = await read<Stored>("recordings", this.key(id));
    if (epoch !== this.playEpoch || this.session || this.starting) return;
    let source = url;
    if (saved && !saved.cancelled) {
      const blob = await this.audioBlob(saved);
      if (epoch !== this.playEpoch || this.session || this.starting) return;
      source = this.objectURL = URL.createObjectURL(blob);
    } else {
      const destination = new URL(url, window.location.href);
      // Cookie-authenticated same-origin media can stream ranges directly.
      if (
        destination.origin === window.location.origin &&
        !Object.keys(headers).some(
          (key) => key.toLowerCase() === "authorization",
        )
      ) {
        destination.searchParams.set("account", this.accountId);
        source = destination.href;
      } else {
        const abort = (this.playRequest = new AbortController());
        const timeout = setTimeout(() => abort.abort(), 300000);
        try {
          const response = await fetch(url, {
            headers,
            credentials: "same-origin",
            signal: abort.signal,
          });
          if (!response.ok)
            throw new Error(
              "Не удалось загрузить аудио. Проверь подключение и повтори.",
            );
          const blob = await response.blob();
          if (epoch !== this.playEpoch || this.session || this.starting) return;
          source = this.objectURL = URL.createObjectURL(blob);
        } catch (error) {
          if (epoch !== this.playEpoch) return;
          throw error;
        } finally {
          clearTimeout(timeout);
          if (this.playRequest === abort) this.playRequest = undefined;
        }
      }
    }
    if (epoch !== this.playEpoch || this.session || this.starting) return;
    const player = (this.player = new Audio(source));
    this.playback = {
      id,
      status: "paused",
      durationMs: saved?.recording.durationMs ?? 0,
      positionMs: 0,
    };
    const update = () => {
      if (this.player !== player) return;
      this.playback = {
        id,
        status: player.ended ? "stopped" : player.paused ? "paused" : "playing",
        durationMs: Number.isFinite(player.duration)
          ? player.duration * 1000
          : (this.playback?.durationMs ?? 0),
        positionMs: player.currentTime * 1000,
      };
      this.emit();
    };
    player.onplay =
      player.onpause =
      player.onended =
      player.ontimeupdate =
      player.onloadedmetadata =
        update;
    player.onerror = () => {
      if (this.player !== player) return;
      this.playback = { ...this.playback!, status: "stopped" };
      this.emit();
    };
    await player.play();
    if (epoch !== this.playEpoch || this.session || this.starting) {
      player.pause();
      return;
    }
    update();
  }
  async seek(id: string, milliseconds: number) {
    const player = this.player;
    if (!player || this.playback?.id !== id || this.session || this.starting || !Number.isFinite(milliseconds)) return;
    const target = Number.isFinite(player.duration) ? Math.min(player.duration - .05, milliseconds / 1000) : milliseconds / 1000;
    player.currentTime = Math.max(0, target);
    this.playback = { ...this.playback, positionMs: player.currentTime * 1000 };
    this.emit();
  }
  async pause() {
    this.playEpoch++;
    this.playRequest?.abort();
    this.playRequest = undefined;
    this.player?.pause();
    if (this.playback) this.playback = { ...this.playback, status: "paused" };
    this.emit();
  }
  async dispose() {
    this.cancelStart = true;
    await this.pause();
    if (this.session) await this.stop().catch(() => {});
  }
}

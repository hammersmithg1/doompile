import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import type { BrowserRecordingDriver } from "../../../packages/app/src/browser-recording";
import type { AudioRecording } from "../../../packages/app/src/recording-types";

const userId = "b6bb1690-088f-4533-884e-d9a221631743";
const firstId = "10000000-0000-4000-8000-000000000001";
const secondId = "10000000-0000-4000-8000-000000000002";
const thirdId = "10000000-0000-4000-8000-000000000003";
let script = "";
test.beforeAll(async () => {
  const result = await build({
    entryPoints: ["packages/app/src/browser-recording.ts"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "RecordingModule",
    platform: "browser",
  });
  script = result.outputFiles[0].text;
});

type Harness = {
  driver: BrowserRecordingDriver;
  driverReady: Promise<void>;
  lastRecorder: { emit: (blob?: Blob) => void };
  failStart: boolean;
  disposeOnStart?: boolean;
  disposal?: Promise<void>;
  trackStops: number;
  microphoneRequests: number;
  wakeLocks: Array<{ released: boolean; release: () => Promise<void> }>;
  makeWave: () => Blob;
  exportId: string;
  pendingPlay?: Promise<void>;
  fetchCalls: number;
  players: Array<{ src: string; paused: boolean }>;
};
const browser = () => window as unknown as Harness;
function recording(
  id = firstId,
  kind: AudioRecording["kind"] = "voice",
): AudioRecording {
  return {
    id,
    kind,
    dailyDate: "2026-11-29",
    startedAt: "2026-11-29T10:00:00.000Z",
    durationMs: 0,
    status: "recording",
    source: "browser",
    mimeType: "audio/mp4",
    userId,
    apiOrigin: "",
  };
}
async function open(page: Page, realRecorder = false) {
  await page.route("https://recording-driver.test/**", (route) =>
    route.fulfill(
      route.request().url().endsWith("/driver.js")
        ? { contentType: "text/javascript", body: script }
        : {
            contentType: "text/html",
            body: '<button id="export">Скачать запись</button><button id="start">Начать</button><button id="stop">Закончить</button><script src="/driver.js"></script>',
          },
    ),
  );
  await page.addInitScript(
    ({ userId, realRecorder }) => {
      const w = window as unknown as Harness;
      w.trackStops = 0;
      w.microphoneRequests = 0;
      w.wakeLocks = [];
      w.makeWave = () => {
        const bytes = new Uint8Array(44 + 1600),
          view = new DataView(bytes.buffer);
        const text = (offset: number, value: string) => {
          for (let i = 0; i < value.length; i++)
            bytes[offset + i] = value.charCodeAt(i);
        };
        text(0, "RIFF");
        view.setUint32(4, bytes.length - 8, true);
        text(8, "WAVE");
        text(12, "fmt ");
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, 1, true);
        view.setUint32(24, 8000, true);
        view.setUint32(28, 16000, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        text(36, "data");
        view.setUint32(40, 1600, true);
        return new Blob([bytes], { type: "audio/wav" });
      };
      class WakeLock extends EventTarget {
        released = false;
        async release() {
          if (this.released) return;
          this.released = true;
          this.dispatchEvent(new Event("release"));
        }
      }
      Object.defineProperty(navigator, "wakeLock", {
        configurable: true,
        value: {
          request: async () => {
            const lock = new WakeLock();
            w.wakeLocks.push(lock);
            return lock;
          },
        },
      });
      // WebKit can recreate the MediaDevices wrapper after a collection,
      // dropping the test source and requesting a real microphone on reload.
      const devices = navigator.mediaDevices;
      Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });
      if (realRecorder) {
        Object.defineProperty(devices, "getUserMedia", {
          configurable: true,
          value: async () => {
            w.microphoneRequests++;
            const context = new AudioContext(),
              destination = context.createMediaStreamDestination();
            destination.channelCount = 1;
            destination.channelCountMode = "explicit";
            const oscillator = context.createOscillator();
            oscillator.connect(destination);
            oscillator.start();
            const track = destination.stream.getAudioTracks()[0],
              stop = track.stop.bind(track);
            let stopped = false;
            track.stop = () => {
              if (stopped) return;
              stopped = true;
              stop();
              oscillator.stop();
              void context.close().catch(() => {});
            };
            return destination.stream;
          },
        });
      } else {
        Object.defineProperty(devices, "getUserMedia", {
          configurable: true,
          value: async () => {
            w.microphoneRequests++;
            return {
              getTracks: () => [
                {
                  stop: () => {
                    w.trackStops++;
                  },
                },
              ],
            };
          },
        });
        class Recorder {
          state = "inactive";
          mimeType = "audio/wav";
          ondataavailable?: (event: { data: Blob }) => void;
          onstop?: () => void;
          onerror?: () => void;
          static isTypeSupported() {
            return true;
          }
          constructor() {
            w.lastRecorder = this;
          }
          start() {
            if (w.failStart) throw new Error("encoder unavailable");
            this.state = "recording";
            if (w.disposeOnStart) w.disposal = w.driver.dispose();
          }
          pause() {
            this.state = "paused";
          }
          resume() {
            this.state = "recording";
          }
          emit(blob = w.makeWave()) {
            this.ondataavailable?.({ data: blob });
          }
          stop() {
            if (this.state === "inactive") return;
            this.state = "inactive";
            queueMicrotask(() => {
              this.emit();
              queueMicrotask(() => this.onstop?.());
            });
          }
        }
        Object.defineProperty(window, "MediaRecorder", {
          configurable: true,
          value: Recorder,
        });
      }
      window.addEventListener("DOMContentLoaded", () => {
        const module = window as unknown as {
          RecordingModule: {
            BrowserRecordingDriver: new () => BrowserRecordingDriver;
          };
        };
        w.driver = new module.RecordingModule.BrowserRecordingDriver();
        w.driverReady = w.driver.configureAccount(userId, "");
        document.getElementById("export")!.onclick = () => {
          void w.driver.exportRecording(w.exportId);
        };
      });
    },
    { userId, realRecorder },
  );
  await page.goto("https://recording-driver.test/");
  await page.evaluate(async () => {
    await (window as unknown as Harness).driverReady;
  });
}

test("voice and meeting durations ignore clock corrections and exclude pauses", async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async ([voice, meeting]) => {
    const { driver } = window as unknown as Harness;
    const wall = Date.now;
    let tick = 0;
    performance.now = () => tick;
    const duration = async () => (await driver.getState()).recording?.durationMs;
    const first = await driver.start(voice);
    tick += 3200;
    Date.now = () => wall() - 70_000;
    const playing = await duration();
    const saved = await driver.stop();
    Date.now = wall;

    await driver.start(meeting);
    tick += 1500;
    await driver.setPaused(meeting.id, true);
    tick += 9000;
    Date.now = () => wall() + 70_000;
    const paused = await duration();
    await driver.setPaused(meeting.id, false);
    tick += 2800;
    const resumed = await duration();
    await driver.setPaused(meeting.id, true);
    tick += 5000;
    const last = await driver.stop();
    const persisted = (await driver.listPending()).map((clip) => clip.durationMs).sort((a, b) => a - b);
    await driver.discard(voice.id);
    await driver.discard(meeting.id);
    return {
      playing, paused, resumed, voice: saved.durationMs, meeting: last.durationMs,
      sameStart: first.startedAt === saved.startedAt, persisted,
    };
  }, [recording(), recording(secondId, "meeting")]);
  expect(result).toEqual({
    playing: 3200, paused: 1500, resumed: 4300, voice: 3200, meeting: 4300,
    sameStart: true, persisted: [3200, 4300],
  });
});

// Real IndexedDB and Web Locks; deterministic recorder event ordering exposes
// metadata and finalization races without depending on a physical microphone.
test("queued chunks retain meeting mode and ACK flags; cancellation releases capture and its lock", async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(
    async ({ first, second, third }) => {
      const w = window as unknown as Harness;
      await w.driver.start(first);
      w.lastRecorder.emit();
      const lock = w.driver.setMode("meeting");
      w.lastRecorder.emit();
      w.lastRecorder.emit();
      await lock;
      const stopped = w.driver.stop();
      await Promise.all([
        w.driver.acknowledge(first.id),
        w.driver.markUploaded(first.id),
      ]);
      const final = await stopped;
      const state = await w.driver.getState();
      const pendingAfterACK = await w.driver.listPending();
      await w.driver.start(second);
      await w.driver.cancel();
      const pendingAfterCancel = await w.driver.listPending();
      w.failStart = true;
      let failed = false;
      try {
        await w.driver.start(third);
      } catch {
        failed = true;
      }
      const emptyAfterFailure = await w.driver.listPending();
      w.failStart = false;
      await w.driver.start(third);
      await w.driver.cancel();
      return {
        kind: final.kind,
        playable: final.playable,
        active: state.recording,
        pendingAfterACK: pendingAfterACK.length,
        pendingAfterCancel: pendingAfterCancel.length,
        failed,
        emptyAfterFailure: emptyAfterFailure.length,
        stops: w.trackStops,
        finalPending: (await w.driver.listPending()).length,
      };
    },
    {
      first: recording(),
      second: recording(secondId),
      third: recording(thirdId),
    },
  );
  expect(result).toEqual({
    kind: "meeting",
    playable: true,
    active: null,
    pendingAfterACK: 0,
    pendingAfterCancel: 0,
    failed: true,
    emptyAfterFailure: 0,
    stops: expect.any(Number),
    finalPending: 0,
  });
  expect(result.stops).toBeGreaterThanOrEqual(3);
});

test("disposing an owner during capture startup preserves its finalized audio", async ({
  page,
}) => {
  await open(page);
  const result = await page.evaluate(
    async (recording) => {
      const w = window as unknown as Harness;
      w.disposeOnStart = true;
      let rejected = false;
      try {
        await w.driver.start(recording);
      } catch {
        rejected = true;
      }
      await w.disposal;
      const pending = await w.driver.listPending();
      return {
        rejected,
        active: (await w.driver.getState()).recording,
        pending,
      };
    },
    recording(firstId, "meeting"),
  );
  expect(result.rejected).toBe(true);
  expect(result.active).toBeNull();
  expect(result.pending).toHaveLength(1);
  expect(result.pending[0]).toMatchObject({
    id: firstId,
    kind: "meeting",
    playable: true,
  });
  expect(result.pending[0].bytes).toBeGreaterThan(0);
});

test("late playback is cancelled by pause, newer play and recording; cookie playback streams with an account guard", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as unknown as Harness;
    w.players = [];
    w.fetchCalls = 0;
    class Player {
      src: string;
      paused = true;
      ended = false;
      duration = 5;
      currentTime = 0;
      onplay?: () => void;
      onpause?: () => void;
      onended?: () => void;
      ontimeupdate?: () => void;
      onloadedmetadata?: () => void;
      onerror?: () => void;
      constructor(src = "") {
        this.src = src;
        w.players.push(this);
      }
      async play() {
        this.paused = false;
        this.onplay?.();
      }
      pause() {
        this.paused = true;
        this.onpause?.();
      }
    }
    Object.defineProperty(window, "Audio", {
      configurable: true,
      value: Player,
    });
    window.fetch = ((_url, init) => {
      w.fetchCalls++;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    }) as typeof fetch;
  });
  await page.evaluate(
    ({ id }) => {
      const w = window as unknown as Harness;
      w.pendingPlay = w.driver.play(id, "https://remote.test/audio", {
        Authorization: "Bearer fixture",
      });
    },
    { id: firstId },
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).fetchCalls))
    .toBe(1);
  await page.evaluate(async () => {
    const w = window as unknown as Harness;
    await w.driver.pause();
    await w.pendingPlay;
  });
  expect(
    await page.evaluate(() => (window as unknown as Harness).players.length),
  ).toBe(0);
  await page.evaluate(
    ({ id }) => {
      const w = window as unknown as Harness;
      w.pendingPlay = w.driver.play(id, "https://remote.test/again", {
        Authorization: "Bearer fixture",
      });
    },
    { id: firstId },
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).fetchCalls))
    .toBe(2);
  await page.evaluate(
    async ({ id }) => {
      const w = window as unknown as Harness;
      await w.driver.play(id, `/api/v2/media/${id}`, {});
      await w.pendingPlay;
    },
    { id: secondId },
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as Harness).players.map((player) => player.src),
    ),
  ).toEqual([
    `https://recording-driver.test/api/v2/media/${secondId}?account=${userId}`,
  ]);
  expect(
    await page.evaluate(
      async () =>
        (await (window as unknown as Harness).driver.getState()).playback
          ?.status,
    ),
  ).toBe("playing");
  await page.evaluate(
    async ({ id }) => {
      const w = window as unknown as Harness;
      await w.driver.pause();
      await w.driver.play(id, `/api/v2/media/${id}`, {});
    },
    { id: secondId },
  );
  expect(
    await page.evaluate(
      async () =>
        (await (window as unknown as Harness).driver.getState()).playback
          ?.status,
    ),
  ).toBe("playing");
  await page.evaluate(
    ({ id }) => {
      const w = window as unknown as Harness;
      w.pendingPlay = w.driver.play(id, "https://remote.test/microphone", {
        Authorization: "Bearer fixture",
      });
    },
    { id: thirdId },
  );
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Harness).fetchCalls))
    .toBe(3);
  await page.evaluate(
    async (recording) => {
      const w = window as unknown as Harness;
      await w.driver.start(recording);
      await w.pendingPlay;
      await w.driver.cancel();
    },
    recording(thirdId, "meeting"),
  );
  expect(
    await page.evaluate(() =>
      (window as unknown as Harness).players.every((player) => player.paused),
    ),
  ).toBe(true);
});

test("viable crashed chunks recover as interrupted audio; undecodable originals remain downloadable", async ({
  page,
}) => {
  await open(page);
  const requests = () => page.evaluate(() => (window as unknown as Harness).microphoneRequests);
  await page.evaluate(
    async (recording) => {
      const w = window as unknown as Harness;
      await w.driver.start(recording);
      w.lastRecorder.emit();
      // Wait for the real IDB transaction by applying a queued metadata update.
      await w.driver.setMode("meeting");
    },
    recording(firstId, "meeting"),
  );
  expect(await requests()).toBe(1);
  expect(
    await page.evaluate(
      async () =>
        (await (window as unknown as Harness).driver.getState()).recording?.id,
    ),
  ).toBe(firstId);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).wakeLocks.length),
    )
    .toBe(1);
  await page.reload();
  await page.evaluate(async () => {
    await (window as unknown as Harness).driverReady;
  });
  const recovered = await page.evaluate(async () =>
    (window as unknown as Harness).driver.listPending(),
  );
  expect(recovered).toHaveLength(1);
  expect(recovered[0]).toMatchObject({
    id: firstId,
    status: "interrupted",
    playable: true,
  });
  await page.requestGC();
  expect(await requests()).toBe(0);
  await page.evaluate(
    async (recording) => {
      const w = window as unknown as Harness;
      await w.driver.start(recording);
      w.lastRecorder.emit(
        new Blob(["retained undecodable audio"], { type: "audio/wav" }),
      );
      await w.driver.setMode("meeting");
    },
    recording(secondId, "meeting"),
  );
  expect(await requests()).toBe(1);
  await page.reload();
  await page.evaluate(async () => {
    await (window as unknown as Harness).driverReady;
  });
  const pending = await page.evaluate(async () =>
    (window as unknown as Harness).driver.listPending(),
  );
  expect(pending.find((item) => item.id === secondId)).toMatchObject({
    status: "interrupted",
    playable: false,
    bytes: 26,
  });
  expect(await requests()).toBe(0);
  await page.evaluate((id) => {
    (window as unknown as Harness).exportId = id;
  }, secondId);
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`Doompile-${secondId}.wav`);
  const path = await file.path();
  expect(await readFile(path!, "utf8")).toBe("retained undecodable audio");
});

test("direct meeting requests and reacquires its screen wake lock; real MediaRecorder output stays playable", async ({
  page,
}, info) => {
  await open(page, true);
  test.skip(
    await page.evaluate(() => typeof MediaRecorder === "undefined"),
    "This browser engine cannot encode microphone audio; native iOS and Chromium exercise real recording.",
  );
  await page.evaluate(
    (recording) => {
      const w = window as unknown as Harness;
      document.getElementById("start")!.onclick = () => {
        void w.driver.start(recording);
      };
      document.getElementById("stop")!.onclick = () => {
        void w.driver.stop();
      };
    },
    recording(firstId, "meeting"),
  );
  await page.locator("#start").click();
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await (window as unknown as Harness).driver.getState()).recording
            ?.id,
      ),
    )
    .toBe(firstId);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).wakeLocks.length),
    )
    .toBe(1);
  await page.evaluate(async () => {
    const w = window as unknown as Harness;
    await w.wakeLocks[0].release();
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as Harness).wakeLocks.length),
    )
    .toBe(2);
  await page.waitForTimeout(2150);
  await page.locator("#stop").click();
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await (window as unknown as Harness).driver.getState()).recording,
      ),
    )
    .toBeNull();
  const final = await page.evaluate(async () =>
    (window as unknown as Harness).driver.listPending(),
  );
  expect(final).toHaveLength(1);
  expect(final[0]).toMatchObject({
    id: firstId,
    kind: "meeting",
    status: "ready",
    playable: true,
  });
  expect(final[0].bytes).toBeGreaterThan(100);
  await page.evaluate((id) => {
    (window as unknown as Harness).exportId = id;
  }, firstId);
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const exported = await download;
  const extension = final[0].mimeType.includes("mp4")
    ? "mp4"
    : final[0].mimeType.includes("ogg")
      ? "ogg"
      : "webm";
  await exported.saveAs(info.outputPath(`browser-compat.${extension}`));
  await writeFile(
    info.outputPath("browser-compat.json"),
    JSON.stringify(final[0], null, 2),
  );
  // Play the actual browser-encoded local container from a real user action.
  await page.evaluate((id) => {
    const w = window as unknown as Harness;
    document.getElementById("start")!.onclick = () => {
      void w.driver.play(id, `/api/v2/media/${id}`, {});
    };
  }, firstId);
  await page.locator("#start").click();
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await (window as unknown as Harness).driver.getState()).playback
            ?.status,
      ),
    )
    .toBe("playing");
  await page.evaluate(async () => {
    await (window as unknown as Harness).driver.pause();
  });
});

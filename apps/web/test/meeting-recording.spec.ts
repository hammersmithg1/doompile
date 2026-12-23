import { test, expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { addDays, dailyNoteDate, dateFromKey } from "../../../packages/app/src/daily";
import { setBrowserDate } from "./browser-date";
import { editFirstLine, editorFrame, enterParagraph, noteEditor, observeOpening, openNotes, restoreFromTrash } from "./editor-helpers";
import { isolated } from "./isolated";
import type { Note } from "../../../packages/app/src/model";

// A deterministic microphone input exercises the real browser encoder, local
// IndexedDB files, authenticated upload and player. Device AV recording has its
// own native checks; this fixture does not claim to test physical microphones.
async function microphone(page: Page) {
  await page.addInitScript(() => {
    if (!navigator.mediaDevices || typeof MediaRecorder === "undefined") return;
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: navigator.mediaDevices });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const audio = new AudioContext();
        const oscillator = audio.createOscillator();
        oscillator.frequency.value = 440;
        const destination = audio.createMediaStreamDestination();
        destination.channelCount = 1;
        oscillator.connect(destination);
        oscillator.start();
        await audio.resume();
        const track = destination.stream.getAudioTracks()[0];
        const stop = track.stop.bind(track);
        let stopped = false;
        track.stop = () => {
          if (stopped) return;
          stopped = true;
          stop();
          oscillator.stop();
          void audio.close();
        };
        return destination.stream;
      },
    });
  });
}
async function currentNotes(page: Page): Promise<Note[]> {
  const response = await page.request.get("/api/v2/notes");
  expect(response.ok()).toBe(true);
  return (await response.json()).notes;
}
async function cleanup(page: Page, previous: Set<string>) {
  for (const note of await currentNotes(page))
    if (!previous.has(note.id) && !note.deletedAt) {
      const response = await page.request.put(`/api/v2/notes/${note.id}`, {
        data: {
          note: {
            ...note,
            deletedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          baseRevision: note.revision,
        },
      });
      expect(response.ok()).toBe(true);
    }
}
async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: "image/png" });
}
async function holdMicrophone(page: Page) {
  const mic = page.getByTestId("record-microphone");
  await expect(mic).toBeEnabled();
  // Daily is mounted while sliding back from Trash. Hover moves the pointer
  // to the center only once the visible button is stable and receives events.
  await expect(mic).toBeInViewport({ ratio: 1 });
  await mic.hover({ timeout: 5000 });
  const box = await mic.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.down();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

for (const width of [390, 1440])
  test(`voice hold and meeting lock preserve real audio and editable notes at ${width}px`, async ({
    page,
  }, info) => {
    await microphone(page);
    const day = "2026-12-13"; // Sunday, the next day also changes the calendar week.
    const clock = await setBrowserDate(page, dateFromKey(day));
    await page.setViewportSize({ width, height: width < 900 ? 844 : 1000 });
    await page.request.post(`/api/auth/development?fixture=${randomUUID()}`);
    const previous = new Set(
      (await currentNotes(page))
        .filter((note) => !note.deletedAt)
        .map((note) => note.id),
    );
    expect(previous.size).toBe(0);
    await page.goto("/doompile");
    test.skip(
      !(await page.evaluate(() => typeof MediaRecorder !== "undefined")),
      "This Linux WebKit build has no MediaRecorder. Its unsupported-state and editor rendering are checked separately.",
    );
    try {
      const mic = page.getByTestId("record-microphone");
      await expect(mic).toBeEnabled({ timeout: 15000 });
      await expect(mic).toHaveAccessibleDescription("Готов к записи");
      if (width >= 900) {
        // A desktop click starts a draft. Releasing the mouse never publishes it.
        await mic.click();
        const draft = page.getByTestId("locked-voice");
        await expect(draft).toBeVisible();
        const field = page.getByTestId("daily-composer");
        await expect(field).toBeHidden();
        expect((await draft.boundingBox())!.y).toBeLessThan(110);
        await capture(page, info, "voice-desktop-click-light");
        await page.getByTestId("cancel-voice").click();
      } else {
        // An accidental tap must finish the asynchronous permission/start path too.
        // Dispatch both edges in one page turn: CDP round trips on a busy
        // runner can stretch mouse.click into a real >650ms hold.
        await mic.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const position = {
            bubbles: true,
            clientX: rect.x + rect.width / 2,
            clientY: rect.y + rect.height / 2,
            button: 0,
          };
          element.dispatchEvent(
            new MouseEvent("mousedown", { ...position, buttons: 1 }),
          );
          element.dispatchEvent(new MouseEvent("mouseup", position));
        });
      }
      await expect(mic).toBeEnabled({ timeout: 15000 });
      await expect(mic).toHaveAccessibleDescription("Готов к записи");
      await expect(page.locator('[data-testid^="daily-capture-"]')).toHaveCount(
        0,
      );
      await expect(page.getByTestId("recording-result")).toHaveCount(0);
      if (width >= 900) {
        await mic.click();
        await expect(page.getByTestId("send-voice")).toBeVisible();
      } else {
        await holdMicrophone(page);
        await expect(page.getByTestId("voice-recording-state")).toBeVisible();
        await expect(mic).toHaveAccessibleDescription("Идёт запись");
      }
      // Keep playback alive across measured CDP/actionability latency on the devbox.
      await page.waitForTimeout(8000);
      await capture(page, info, "voice-holding-light");
      if (width >= 900) {
        await expect(page.locator('[data-testid^="daily-capture-"]')).toHaveCount(0);
        await page.getByTestId("send-voice").click();
      } else await page.mouse.up();
      const voiceRow = page.getByRole("button", {
        name: /^Воспроизвести голосовое сообщение,/,
      });
      await expect(voiceRow).toHaveCount(1);
      await voiceRow.click();
      await expect(
        page.getByRole("button", {
          name: /^Приостановить голосовое сообщение,/,
        }),
      ).toBeVisible();
      // The player clock updates while audio is running. Use the actual,
      // hit-tested button coordinates rather than waiting for two idle frames.
      const pause = page.getByRole("button", {
        name: /^Приостановить голосовое сообщение,/,
      });
      const point = await pause.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.x + rect.width / 2,
          y = rect.y + rect.height / 2;
        if (!element.contains(document.elementFromPoint(x, y)))
          throw new Error("Pause button is obscured");
        return { x, y };
      });
      await page.mouse.click(point.x, point.y);
      await expect(voiceRow).toBeVisible();
      const track = page.locator('[data-testid^="voice-progress-"]');
      const widthOfTrack = (await track.boundingBox())!.width;
      await track.click({ position: { x: widthOfTrack * .65, y: 22 } });
      await expect.poll(async () => Number(await track.getAttribute("aria-valuenow")) /
        Number(await track.getAttribute("aria-valuemax"))).toBeCloseTo(.65, 1);
      await expect(voiceRow).toBeVisible();
      await capture(page, info, "voice-seek-paused");
      // A horizontal drag across an active track is a seek, even beyond
      // the inbox's reveal threshold. It must leave the player paused.
      const rail = (await track.boundingBox())!;
      const railY = rail.y + rail.height / 2;
      await page.mouse.move(rail.x + rail.width * .9, railY);
      await page.mouse.down();
      await page.mouse.move(rail.x + rail.width * .15, railY, { steps: 8 });
      await page.mouse.up();
      await expect(voiceRow).toBeVisible();
      await expect.poll(async () => Number(await track.getAttribute("aria-valuenow")) /
        Number(await track.getAttribute("aria-valuemax"))).toBeCloseTo(.15, 1);
      await expect(page.getByText("Перемещено в корзину", {exact:true})).toHaveCount(0);
      await expect(page.getByTestId("swipe-left")).toHaveCount(0);
      await expect(page.getByTestId("confirm-remove-capture")).toHaveCount(0);

      await expect
        .poll(async () =>
          (await currentNotes(page)).some(
            (note) =>
              !note.deletedAt &&
              note.content.content?.some((node) => node.type === "audio"),
          ),
        )
        .toBe(true);
      const daily = (await currentNotes(page)).find(
        (note) => !note.deletedAt && note.content.content?.some((node) => node.type === "audio"),
      )!;
      expect(dailyNoteDate(daily)).toBe(day);
      const voiceId = daily.content.content!.find((node) => node.type === "audio")!.attrs!.audioId;
      await expect
        .poll(async () =>
          (await page.request.get(`/api/v2/media/${voiceId}`)).status(),
        )
        .toBe(200);
      const range = await page.request.get(`/api/v2/media/${voiceId}`, {
        headers: { Range: "bytes=0-15" },
      });
      expect(range.status()).toBe(206);
      expect((await range.body()).length).toBe(16);

      if (width >= 900) {
        await mic.click();
      } else {
        const meeting = await holdMicrophone(page);
        await expect(mic).toHaveAccessibleDescription("Идёт запись");
        await page.mouse.move(meeting.x, meeting.y - 40, { steps: 4 });
        await expect
          .poll(() =>
            mic.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              return element.contains(
                document.elementFromPoint(
                  rect.x + rect.width / 2,
                  rect.y + rect.height / 2,
                ),
              );
            }),
          )
          .toBe(true);
        await capture(page, info, "meeting-lock-intermediate");
        await page.mouse.move(meeting.x, meeting.y - 110, { steps: 8 });
      }
      await expect(page.getByTestId("locked-voice")).toBeVisible();
      await expect(page.getByTestId("recording-mode")).toHaveText("Голосовое");
      await expect(page.getByTestId("voice-to-meeting")).toHaveText("Сделать встречей");
      await page.mouse.up();
      await expect(page.getByTestId("send-voice")).toBeVisible();
      await expect(page.getByTestId("meeting-recording-bar")).toHaveCount(0);
      await expect(page.getByTestId("daily-composer")).toBeHidden();
      await page.getByTestId("pause-recording").click();
      await expect(page.getByTestId("resume-recording")).toBeEnabled();
      const elapsed = await page.getByTestId("meeting-duration").innerText();
      await expect(page.getByTestId("recording-mode")).toContainText("Пауза");
      await capture(page, info, "voice-locked-paused");
      await page.waitForTimeout(1100);
      await expect(page.getByTestId("meeting-duration")).toHaveText(elapsed);
      await page.getByTestId("resume-recording").click();
      await expect(page.getByTestId("meeting-duration")).not.toHaveText(elapsed);
      await page.getByTestId("voice-to-meeting").click();
      await expect(page.getByTestId("recording-mode")).toHaveText("Встреча");
      await expect(page.getByTestId("stop-meeting")).toHaveText("Сохранить");
      for (const widthCheck of width === 390 ? [320, 390] : [width]) {
        await page.setViewportSize({ width: widthCheck, height: widthCheck < 900 ? 844 : 1000 });
        const bar = page.getByTestId("meeting-recording-bar");
        await expect(page.getByTestId("stop-meeting")).toBeInViewport({ ratio: 1 });
        expect(await bar.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await capture(page, info, "meeting-mode-" + widthCheck);
      }
      await expect(page.getByTestId("meeting-recording-bar")).toBeVisible();
      await page.getByTestId("nav-notes").click();
      await expect(page.getByTestId("meeting-recording-bar")).toBeVisible();
      await page.waitForTimeout(1100);
      await capture(page, info, "meeting-recording-another-page");
      if (width >= 900) {
        const stop = page.getByTestId("stop-meeting");
        const before = (await stop.boundingBox())!;
        expect(before.y).toBeLessThan(110);
        await page.keyboard.press("Control+k");
        await expect(page.getByTestId("desktop-search-input")).toBeFocused();
        await stop.click({ trial: true });
        expect((await stop.boundingBox())!.y).toEqual(before.y);
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("desktop-search-panel")).toBeHidden();
      }
      await observeOpening(page);
      await page.getByTestId("open-live-meeting").click();
      const live = page.frameLocator('iframe[title="Редактор заметки"]:visible');
      const body = live.getByRole("textbox", { name: "Заметки встречи", exact: true });
      await expect(body).toBeVisible();
      await expect(page.locator("body")).toHaveAttribute("data-opening", /Встреча.*Повестка, мысли и договорённости/);
      await expect(page.getByTestId("opening-text")).toHaveCount(0);
      await body.locator("p").first().click();
      await page.keyboard.insertText("Во время разговора. ");
      await expect(body).toContainText("Во время разговора.");
      await expect(page.getByTestId("open-live-meeting")).toHaveCount(0);
      await expect(live.locator(".meeting-controls")).toBeHidden();
      await expect(live.locator(".meeting-timer:visible")).toHaveCount(0);
      await expect(live.locator(".meeting-record:visible")).toHaveCount(0);
      await expect(page.getByTestId("meeting-duration")).toHaveCount(1);
      await expect(page.getByTestId("stop-meeting")).toHaveCount(1);
      await capture(page, info, "meeting-live-edit");
      await page.getByTestId(width < 900 ? "back-to-notes" : "nav-daily").click();
      await page.getByTestId("stop-meeting").click();
      await expect(page.getByTestId("open-recorded-meeting")).toBeVisible();
      await page.getByTestId("open-recorded-meeting").click();
      const frame = page.frameLocator(
        'iframe[title="Редактор заметки"]:visible',
      );
      const notes = frame.getByRole("textbox", {
        name: "Заметки встречи",
        exact: true,
      });
      await expect(notes).toBeVisible();
      await expect(notes).toContainText("Во время разговора.");
      await expect(page.getByTestId("open-recorded-meeting")).toHaveCount(0);
      await notes.locator("p").first().click();
      await page.keyboard.press("End");
      await page.keyboard.insertText(
        "Решения встречи: следующий шаг записан вручную.",
      );
      await expect(notes).toContainText("следующий шаг записан вручную");
      await expect
        .poll(async () =>
          (await currentNotes(page)).some(
            (note) =>
              !note.deletedAt &&
              JSON.stringify(note.content).includes(
                "следующий шаг записан вручную",
              ),
          ),
        )
        .toBe(true);
      await capture(page, info, "meeting-notes-light");
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(frame.locator("html")).toHaveAttribute("data-theme", "dark");
      await expect(notes).toContainText("следующий шаг записан вручную");
      await capture(page, info, "meeting-notes-dark");
      // A new Daily opens at today's date. Exercise returning the next morning
      // on a phone and reopening on the same day on desktop, even in a midnight run.
      const reopenDay = width === 390 ? addDays(day, 1) : day;
      if (reopenDay !== day) {
        await clock.dispose();
        await setBrowserDate(page, dateFromKey(reopenDay));
      }
      await page.reload();
      await expect(page.getByTestId(`daily-day-${reopenDay}`)).toBeVisible();
      if (reopenDay !== day) {
        await expect(page.getByTestId(/^daily-capture-/)).toHaveCount(0);
        await page.getByTestId("previous-day").click();
      }
      const inbox = page.getByTestId(`daily-day-${day}`);
      await expect(inbox.getByTestId(/^daily-capture-/)).toHaveCount(2);
      await expect(inbox.getByTestId(/^capture-status-/).and(
        page.getByLabel("Синхронизировано", { exact: true }))).toHaveCount(2, { timeout: 15000 });
      await inbox
        .getByTestId(/^daily-capture-/)
        .and(page.getByRole("button", { name: /^Встреча/ }))
        .click();
      await expect(
        page
          .frameLocator('iframe[title="Редактор заметки"]:visible')
          .getByRole("textbox", { name: "Заметки встречи", exact: true }),
      ).toContainText("следующий шаг записан вручную");
      await capture(page, info, "meeting-notes-reopened-dark");
    } finally {
      await page.mouse.up().catch(() => {});
      if (!page.isClosed()) await cleanup(page, previous);
    }
  });

test("a browser without an encoder reports the limitation and leaves its note input usable", async ({
  page,
}, info) => {
  await page.request.post(`/api/auth/development?fixture=${randomUUID()}`);
  await page.goto("/doompile");
  test.skip(
    await page.evaluate(() => typeof MediaRecorder !== "undefined"),
    "The real encoder is exercised by the recording cases.",
  );
  const before = (await currentNotes(page)).filter(
    (note) => !note.deletedAt,
  ).length;
  await page.getByTestId("record-microphone").click();
  await expect(page.getByTestId("recording-start-error")).toContainText(
    "Запись микрофона недоступна",
  );
  await expect(page.getByTestId("retry-recording")).toHaveCount(0);
  await expect(page.getByTestId("daily-composer")).toBeEditable();
  expect(
    (await currentNotes(page)).filter((note) => !note.deletedAt).length,
  ).toBe(before);
  await capture(page, info, "unsupported-recorder");
  await page.getByRole("button", { name: "Закрыть уведомление о записи" }).click();
  await expect(page.getByTestId("recording-result")).toHaveCount(0);
  await expect(page.getByTestId("hands-free")).toHaveCount(0);
});

async function denyFirstStart(page: Page) {
  await page.evaluate(() => {
    let requests = 0;
    const devices = navigator.mediaDevices;
    const get = devices.getUserMedia.bind(devices);
    Object.defineProperty(devices, "getUserMedia", {
      configurable: true,
      value: async (constraints?: MediaStreamConstraints) => {
        document.body.dataset.microphoneRequests = String(++requests);
        if (requests === 1) throw new DOMException("Permission denied", "NotAllowedError");
        return get(constraints);
      },
    });
  });
  return () => page.evaluate(() => Number(document.body.dataset.microphoneRequests || 0));
}

// The opening layer can disappear in the same frame the editor mounts.
// Measure both versions relative to the pane, even during a page transition.
isolated("Opening a meeting with a wrapped title keeps the first line of notes aligned", async ({
  page, browserName,
}, info) => {
  const day = "2030-05-15";
  await setBrowserDate(page, dateFromKey(day));
  await microphone(page);
  await page.goto("/doompile");
  const id = (name: string) => page.getByTestId(name);
  const title = browserName === "chromium"
    ? "Рабочая встреча по подготовке материалов о путешествии и обсуждению предложений для летнего выпуска журнала о культуре"
    : "Рабочая встреча по подготовке летнего выпуска журнала";
  const agenda = "Проверить даты";
  const check = async (button: "meeting-save" | "open-live-meeting") => {
    await page.evaluate(({ title, agenda }) => {
      delete document.body.dataset.meetingOpening;
      const observer = new MutationObserver(() => {
        const card = document.querySelector('[data-testid="opening-text"]')?.firstElementChild;
        const frame = document.querySelector('iframe[title="Редактор заметки"]');
        if (!card || !frame) return;
        const labels = Array.from(card.querySelectorAll("*")).filter(el => !el.childElementCount);
        const name = labels.find(el => el.textContent === title)?.getBoundingClientRect();
        const text = labels.find(el => el.textContent === agenda)?.getBoundingClientRect();
        if (!name || !text) return;
        const pane = frame.getBoundingClientRect(), box = card.getBoundingClientRect();
        document.body.dataset.meetingOpening = JSON.stringify({
          x: box.x - pane.x, y: box.y - pane.y, width: box.width,
          titleX: name.x - pane.x, titleY: name.y - pane.y, titleHeight: name.height, titleWidth: name.width,
          textX: text.x - pane.x, textY: text.y - pane.y,
        });
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }, { title, agenda });
    await id(button).click();
    const card = editorFrame(page).locator(".meeting-card");
    await expect(card.locator(".meeting-title")).toHaveValue(title);
    await expect(card.locator(".meeting-notes p")).toHaveText(agenda);
    await expect(id("opening-text")).toHaveCount(0);
    const first = await page.evaluate(() => JSON.parse(document.body.dataset.meetingOpening ?? "null"));
    expect(first).not.toBeNull();
    const loaded = await card.evaluate(el => {
      const box = el.getBoundingClientRect();
      const name = el.querySelector(".meeting-title")!.getBoundingClientRect();
      const text = el.querySelector(".meeting-notes p")!.getBoundingClientRect();
      return {
        x: box.x, y: box.y, width: box.width,
        titleX: name.x, titleY: name.y, titleHeight: name.height, titleWidth: name.width,
        textX: text.x, textY: text.y,
      };
    });
    expect(loaded.titleHeight).toBeGreaterThan(40);
    for (const [part, value] of Object.entries(loaded)) {
      expect(Math.abs(first[part] - value), `${button} ${part}`).toBeLessThan(2);
    }
    await capture(page, info, "wrapped-title-" + button + "-" + page.viewportSize()!.width);
  };

  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("add-meeting-" + day).click();
  await id("meeting-title").fill(title);
  await id("meeting-add-agenda").click();
  await id("meeting-agenda").fill(agenda);
  await check("meeting-save");
  if (browserName !== "chromium") return;
  await editorFrame(page).getByRole("button", { name: "Записать встречу" }).click();
  await expect(id("stop-meeting")).toBeEnabled();
  for (const width of [page.viewportSize()!.width, 390]) {
    await page.locator('[data-testid^="desktop-close-tab-"]').last().click();
    await expect(id("open-live-meeting")).toBeVisible();
    if (width !== page.viewportSize()!.width) await page.setViewportSize({ width, height: 844 });
    await check("open-live-meeting");
  }
  await id("stop-meeting").click();
  await expect(id("meeting-recording-bar")).toHaveCount(0);
});

isolated("Voice alias keeps the meeting after a microphone denial and records only on explicit retry", async ({
  page, browserName,
}, info) => {
  test.skip(browserName !== "chromium", "Requires MediaRecorder and WebM playback");
  await setBrowserDate(page, dateFromKey("2030-05-15"));
  await microphone(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/doompile");
  const id = (name: string) => page.getByTestId(name);
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  const calls = await denyFirstStart(page);
  const title = "Встреча в пятницу", sentence = "Обсудить договор";
  await openNotes(page);
  await id("create-note").click();
  await editFirstLine(page, title);
  const doc = noteEditor(page), frame = editorFrame(page);
  await doc.press("End");
  await enterParagraph(page);
  await page.keyboard.insertText("/голос");
  await frame.getByRole("menuitem", { name: "Встреча", exact: true }).click();
  const card = doc.locator(".meeting-card");
  await expect(card).toHaveCount(1);
  await page.keyboard.insertText(sentence);
  await expect(card).toContainText(sentence);
  const meetings = async () => (await currentNotes(page))
    .find(note => note.title === title)?.content.content?.filter(node => node.type === "meeting") ?? [];
  await expect.poll(async () => JSON.stringify(await meetings())).toContain(sentence);
  const record = frame.getByRole("button", { name: "Записать встречу" });
  await expect(record).toBeEnabled();
  expect(await calls()).toBe(0);
  await capture(page, info, "voice-alias-card");
  await record.click();
  await expect(id("recording-start-error")).toContainText("доступ к микрофону");
  await expect(doc.locator(".media-error:visible")).toHaveCount(0);
  await expect(id("retry-recording")).toHaveCount(0);
  await expect(id("meeting-duration")).toHaveCount(0);
  await expect(record).toBeEnabled();
  await expect(card).toContainText(sentence);
  await expect(doc).toContainText(title);
  await capture(page, info, "meeting-denied");
  await page.getByRole("button", { name: "Закрыть уведомление о записи" }).click();
  await expect(id("recording-start-error")).toHaveCount(0);
  expect(await calls()).toBe(1);
  await record.click();
  await expect(id("meeting-duration")).toHaveCount(1);
  await expect(id("stop-meeting")).toHaveCount(1);
  expect(await calls()).toBe(2);
  // Give the real encoder enough audio to verify progress after reopening.
  await page.waitForTimeout(4300);
  await capture(page, info, "meeting-retried");
  await id("stop-meeting").click();
  const play = frame.getByRole("button", { name: "Воспроизвести запись встречи" });
  await expect(play).toBeVisible({ timeout: 10000 });
  await expect.poll(async () => (await meetings())[0]?.attrs?.audioId).toBeTruthy();
  const saved = await meetings();
  expect(saved).toHaveLength(1);
  expect(saved[0].attrs?.durationMs).toBeGreaterThan(1000);
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 30000 });
  await openNotes(page);
  await page.getByRole("button", { name: new RegExp("^" + title) }).first().click();
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(sentence);
  expect((await meetings())[0].attrs?.id).toBe(saved[0].attrs?.id);
  await play.click();
  await expect.poll(async () => Number(await card.locator(".audio-progress")
    .getAttribute("aria-valuenow"))).toBeGreaterThan(1000);
  await capture(page, info, "meeting-playing-after-retry");
});

isolated("Daily microphone denial preserves the import error, retry and original file of an interrupted recording", async ({
  page, browserName,
}, info) => {
  test.skip(browserName !== "chromium", "Requires a supported recorder");
  await setBrowserDate(page, dateFromKey("2030-05-15"));
  await microphone(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/doompile");
  const id = (name: string) => page.getByTestId(name);
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  // Leave an undecodable fragment in this isolated browser's local journal.
  // The actual recovery code must retain and export its exact original bytes.
  const fragment = "unfinished recording";
  await page.evaluate(async (data) => {
    const { user } = await (await fetch("/api/session")).json();
    const id = crypto.randomUUID(), owner = "|" + user.id;
    const blob = new Blob([data], { type: "audio/wav" });
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("doompile-audio-v1", 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction("recordings", "readwrite");
        tx.objectStore("recordings").add({
          key: owner + "|" + id, owner, blob, chunks: 1,
          recording: {
            id, userId: user.id, apiOrigin: "", kind: "voice", source: "browser", status: "recording",
            dailyDate: "2030-05-15", mimeType: blob.type, startedAt: new Date().toISOString(), durationMs: 1400,
          },
        });
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
        db.close();
      };
    });
  }, fragment);
  await page.reload();
  const reason = "Не удалось восстановить аудио после закрытия вкладки";
  const result = id("recording-result");
  await expect(result).toContainText(reason, { timeout: 30000 });
  await expect(id("export-recording")).toBeVisible();
  await expect(id("retry-recording")).toBeVisible();
  const calls = await denyFirstStart(page);
  await holdMicrophone(page);
  try {
    await expect(id("recording-start-error")).toContainText("доступ к микрофону");
  } finally {
    await page.mouse.up();
  }
  await expect(id("export-recording")).toHaveCount(0);
  await expect(id("retry-recording")).toHaveCount(0);
  await expect(id("hands-free")).toHaveCount(0);
  await capture(page, info, "daily-microphone-denied");
  await page.getByRole("button", { name: "Закрыть уведомление о записи" }).click();
  await expect(result).toContainText(reason);
  await page.setViewportSize({ width: 320, height: 568 });
  const reasonText = result.getByText(reason);
  await expect.poll(async () => (await reasonText.boundingBox())?.width ?? 0).toBeGreaterThan(200);
  for (const action of [id("export-recording"), id("retry-recording")])
    await expect(action).toBeInViewport({ ratio: 1 });
  await capture(page, info, "daily-import-after-denial");
  const download = page.waitForEvent("download");
  await id("export-recording").click();
  expect(await readFile(await (await download).path(), "utf8")).toBe(fragment);
  await id("retry-recording").click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(result).toContainText(reason);
  await expect(id("export-recording")).toBeVisible();
  await expect(id("daily-composer")).toBeEditable();
  expect(await calls()).toBe(1);
  expect(await currentNotes(page)).toEqual([]);
});

test("Uploaded audio needs two receipts, remains playable across retries, Trash, restart and a second client", async ({
  page, browser, browserName,
}, info) => {
  test.skip(browserName !== "chromium", "Requires MediaRecorder and WebM playback");
  const fixture = randomUUID();
  await page.request.post("/api/auth/development?fixture=" + fixture);
  expect(await currentNotes(page)).toEqual([]);
  const day = "2030-05-15";
  await setBrowserDate(page, dateFromKey(day));
  await microphone(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const control = (key: string) => page.getByTestId(key);
  const statuses = (client: Page) => client.getByTestId(/^capture-status-/);
  const voice = (client: Page) => client.getByRole("button", { name: /^Воспроизвести голосовое сообщение,/ });
  const pause = (client: Page) => client.getByRole("button", { name: /^Приостановить голосовое сообщение,/ });
  const playVoice = async (client: Page) => {
    await voice(client).click();
    await expect(pause(client)).toBeVisible();
    await expect.poll(async () => Number(await client.getByTestId(/^voice-progress-/).getAttribute("aria-valuenow")))
      .toBeGreaterThan(0);
    await pause(client).click();
    await expect(voice(client)).toBeVisible();
  };
  let refused = "", calls = 0, accepted = 0;
  let allow = false;
  await page.route("**/api/v2/media/*", async route => {
    const req = route.request();
    if (req.method() !== "PUT") return route.continue();
    refused ||= req.url();
    if (req.url() === refused && !allow) {
      if (++calls === 1) return route.abort("connectionreset");
      return route.fulfill({ status: 503 });
    }
    accepted++;
    return route.continue();
  });
  const start = async () => {
    const point = await holdMicrophone(page);
    await expect(control("voice-recording-state")).toBeVisible();
    return point;
  };
  const again = async () => {
    const previous = calls;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => calls).toBeGreaterThan(previous);
    await expect(statuses(page).last()).toHaveAccessibleName("Нужен повтор");
    await expect(control("recording-result")).toHaveCount(0);
  };
  try {
    await page.goto("/doompile");
    await expect(control("daily-composer")).toBeEditable({ timeout: 45000 });
    await start();
    await page.waitForTimeout(5000);
    await page.mouse.up();
    await expect(statuses(page)).toHaveAccessibleName("Нужен повтор");
    await expect(control("recording-result")).toHaveCount(0);
    await playVoice(page);
    await again();
    await again();
    await capture(page, info, "voice-local-after-retries");
    await page.reload();
    await expect(statuses(page)).toHaveAccessibleName("Нужен повтор", { timeout: 20000 });
    await expect(control("recording-result")).toHaveCount(0);
    const row = await statuses(page).boundingBox();
    const x = row!.x - 6, y = row!.y + row!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 118, y - 2, { steps: 10 });
    await page.mouse.up();
    await expect(voice(page)).toHaveCount(1);
    await expect(control("swipe-left")).toHaveAccessibleName("Удалить");
    await expect(control("confirm-remove-capture")).toHaveCount(0);
    await control("swipe-left").click();
    await expect(page.getByRole("dialog", { name: "Удалить сообщение?" })).toContainText("Голосовое сообщение");
    await expect(control("confirm-remove-capture")).toHaveAccessibleName("В корзину");
    await control("confirm-remove-capture").click();
    await expect(voice(page)).toHaveCount(0);
    await restoreFromTrash(page);
    await control("nav-daily").click();
    await expect(voice(page)).toHaveCount(1);
    await expect(statuses(page)).toHaveAccessibleName("Нужен повтор");
    const point = await start();
    await page.mouse.move(point.x, point.y - 115, { steps: 6 });
    await page.mouse.up();
    await control("voice-to-meeting").click();
    await expect(control("recording-mode")).toHaveText("Встреча");
    await page.waitForTimeout(4000);
    await control("stop-meeting").click();
    await page.getByRole("button", { name: "Закрыть уведомление о записи" }).click();
    await expect(statuses(page)).toHaveCount(2);
    await expect(statuses(page).first()).toHaveAccessibleName("Синхронизировано");
    await expect(statuses(page).last()).toHaveAccessibleName("Нужен повтор");
    await expect(control("inbox-count")).toHaveText("2");
    await capture(page, info, "independent-voice-and-meeting");
    await control("nav-tasks").click();
    await expect(control("recording-result")).toHaveCount(0);
    await control("nav-notes").click();
    await expect(control("recording-result")).toHaveCount(0);
    await control("nav-search").click({ delay: 620 });
    await expect(control("sync-audio")).toContainText("Сервер не принял файл");
    await expect(control("sync-notes")).toContainText("Синхронизировано");
    await expect(control("sync-open-audio")).toHaveCount(1);
    await control("sync-retry").scrollIntoViewIfNeeded();
    await capture(page, info, "audio-profile");
    await control("sync-open-audio").click();
    await expect(page.frameLocator('iframe[title="Редактор заметки"]:visible').locator(".audio-card")).toBeVisible();
    await control("back-to-notes").click();
    await expect(control("sync-retry")).toBeVisible();
    allow = true;
    await control("sync-retry").click();
    await expect(control("profile-save-status")).toHaveText("Синхронизировано");
    await expect(control("sync-audio")).toContainText("Последнее подтверждение");
    expect(accepted).toBe(2);
    // Detach the fault injector before an ordinary warm start. Interception
    // disables the browser HTTP cache for every asset on the page.
    await page.unroute("**/api/v2/media/*");
    await page.reload();
    await expect(statuses(page)).toHaveCount(2, { timeout: 20000 });
    for (const element of await statuses(page).all()) await expect(element).toHaveAccessibleName("Синхронизировано", { timeout: 15000 });
    await playVoice(page);
    const other = await browser.newContext({
      storageState: { cookies: await page.context().cookies(), origins: [] },
      colorScheme: "dark",
    });
    try {
      const client = await other.newPage();
      await setBrowserDate(client, dateFromKey(day));
      await client.goto(new URL("/doompile", page.url()).href);
      await expect(statuses(client)).toHaveCount(2, { timeout: 20000 });
      for (const element of await statuses(client).all()) await expect(element).toHaveAccessibleName("Синхронизировано", { timeout: 15000 });
      await playVoice(client);
      await capture(client, info, "second-client-voice");
      await client.getByTestId(/^daily-capture-/).and(client.getByRole("button", { name: /^Встреча/ })).click();
      const frame = client.frameLocator('iframe[title="Редактор заметки"]:visible');
      const play = frame.getByRole("button", { name: "Воспроизвести запись встречи" });
      await play.click();
      const stop = frame.getByRole("button", { name: "Приостановить запись встречи" });
      await expect(stop).toBeVisible();
      await expect.poll(async () => Number(await frame.locator(".audio-progress").getAttribute("aria-valuenow")))
        .toBeGreaterThan(0);
      await stop.click();
      await capture(client, info, "second-client-meeting");
      const [daily] = (await currentNotes(client)).filter(note => !note.deletedAt && dailyNoteDate(note) === day);
      expect(daily.content.content!.filter(node => node.attrs?.captureId)).toHaveLength(2);
    } finally { await other.close(); }
  } finally {
    await page.mouse.up().catch(() => {});
    await page.goto("about:blank");
    await cleanup(page, new Set());
  }
});

import { readFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { isolated as test } from "./isolated";
import { setBrowserDate } from "./browser-date";
import { editorFrame, noteEditor } from "./editor-helpers";
import { dailyNoteDate } from "../../../packages/app/src/daily";
import type { Note } from "../../../packages/app/src/model";

const today = "2030-05-15", yesterday = "2030-05-14";
const fixture = "apps/web/test/fixtures/telegram.ogg";

async function shot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, scale: "css" });
  await info.attach(name, { path, contentType: "image/png" });
}

// Only encoder-less WebKit needs the synthetic stop event. The controller,
// editor, IndexedDB and API stay real.
async function microphone(page: Page) {
  await page.addInitScript((audioBase64) => {
    if (window !== window.top) return;
    const devices = navigator.mediaDevices ?? {};
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });
    const encoder = typeof MediaRecorder !== "undefined";
    Object.defineProperty(window, "probeAudio", {
      value: encoder ? "oscillator + MediaRecorder" : "Ogg fixture + simulated recorder",
    });
    Object.defineProperty(devices, "getUserMedia", { configurable: true, value: async () => {
      if (!encoder) return { getTracks: () => [{ stop() {} }] };
      const audio = new AudioContext();
      const oscillator = audio.createOscillator();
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
    } });
    if (encoder) return;
    class Recorder {
      state = "inactive";
      mimeType = "audio/ogg";
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      static isTypeSupported(type: string) { return type.startsWith("audio/ogg"); }
      start() { this.state = "recording"; }
      pause() { this.state = "paused"; }
      resume() { this.state = "recording"; }
      stop() {
        if (this.state === "inactive") return;
        this.state = "inactive";
        queueMicrotask(() => {
          const bytes = Uint8Array.from(atob(audioBase64), char => char.charCodeAt(0));
          this.ondataavailable?.({ data: new Blob([bytes], { type: this.mimeType }) });
          queueMicrotask(() => this.onstop?.());
        });
      }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: Recorder });
  }, (await readFile(fixture)).toString("base64"));
}

async function open(page: Page, info: TestInfo, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : width === 768 ? 1024 : 900 });
  await setBrowserDate(page, new Date(today + "T11:00:00"));
  await microphone(page);
  await page.goto("/doompile");
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
  await expect(page.getByTestId("daily-day-" + today)).toBeVisible();
  const description = await page.evaluate(() => (window as Window & { probeAudio?: string }).probeAudio);
  expect(description).toBeTruthy();
  info.annotations.push({ type: "audio", description: description! });
}

const meetingBody = (page: Page) => editorFrame(page).getByRole("textbox", { name: "Заметки встречи", exact: true });

async function start(page: Page) {
  await page.getByTestId("capture-options").click();
  await page.getByTestId("record-meeting").click();
  await expect(meetingBody(page)).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("stop-meeting")).toBeEnabled();
  await expect(page.getByTestId("meeting-duration")).toHaveText(/0:0[1-9]|0:[1-9]\d/, { timeout: 10000 });
}

async function linkedMeetings(page: Page) {
  const response = await page.request.get("/api/v2/notes");
  expect(response.ok()).toBe(true);
  const notes: Note[] = (await response.json()).notes.filter((note: Note) => !note.deletedAt);
  const meetings = notes.filter(note => note.content.content?.some(node => node.type === "meeting" && node.attrs?.audioId));
  const links = notes.flatMap(day => (day.content.content ?? []).filter(node => node.type === "meetingLink")
    .map(node => ({ date: dailyNoteDate(day), linked: meetings.some(note => note.id === node.attrs?.noteId) })));
  return { meetings: meetings.length, links };
}

test("Direct recording uses the selected Daily date for its single inbox link", async ({ page }, info) => {
  const width = info.project.name === "desktop" ? 1440 : 390;
  const id = (value: string) => page.getByTestId(value);
  await open(page, info, width);
  await id(width >= 900 ? "calendar-previous-day" : "date-" + yesterday).click();
  const day = id("daily-day-" + yesterday);
  await expect(day).toBeVisible();
  await shot(page, info, "22-selected-day");
  await start(page);
  await shot(page, info, "22-live-meeting");
  await id("stop-meeting").click();
  await expect(id("meeting-recording-bar")).toBeHidden({ timeout: 15000 });
  await id(width >= 900 ? "nav-daily" : "back-to-notes").click();
  await expect(day).toBeVisible();
  await expect.poll(() => linkedMeetings(page), { timeout: 15000 }).toMatchObject({
    meetings: 1, links: [{ linked: true }],
  });
  await shot(page, info, "22-selected-day-after-stop");
  const selectedRows = await day.getByTestId(/^daily-capture-/).count();
  await id("calendar-today").click();
  const currentDay = id("daily-day-" + today);
  await expect(currentDay).toBeVisible();
  await shot(page, info, "22-today-after-stop");
  expect(await linkedMeetings(page)).toEqual({ meetings: 1, links: [{ date: yesterday, linked: true }] });
  expect(selectedRows).toBe(1);
  await expect(currentDay.getByTestId(/^daily-capture-/)).toHaveCount(0);
});

test("A quick note shortcut keeps the current recording and returns to the pending draft after stop", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  await open(page, info, 1440);
  const draft = "После разговора";
  await id("daily-composer").fill(draft);
  await start(page);
  await id("desktop-search-input").fill("Справка");
  await expect(id("desktop-search-panel")).toBeVisible();
  await page.keyboard.press("Control+Shift+Enter");
  await expect(id("desktop-search-panel")).toBeHidden();
  await expect(id("daily-day-" + today)).toBeVisible();
  await expect(id("daily-composer")).toBeHidden();
  await expect(id("stop-meeting")).toHaveCount(1);
  await id("stop-meeting").click();
  await expect(id("daily-composer")).toHaveValue(draft);
  await expect(id("daily-composer")).toBeFocused();
  await expect.poll(() => linkedMeetings(page), { timeout: 15000 }).toEqual({
    meetings: 1, links: [{ date: today, linked: true }],
  });
});

for (const width of [390, 768, 1440]) {
  test("Search keeps recording controls usable and returns to editable meeting at " + width + "px", async ({ page }, info) => {
    const desktop = width >= 900;
    const id = (value: string) => page.getByTestId(value);
    await open(page, info, width);
    await start(page);
    const body = meetingBody(page);
    await body.locator("p").first().click();
    await page.keyboard.insertText("План.");
    await expect(body).toContainText("План.");
    await id(desktop ? "nav-daily" : "back-to-notes").click();
    await expect(id("open-live-meeting")).toBeVisible();
    await shot(page, info, "23-daily");
    if (!desktop) await id("nav-search").click();
    const input = id(desktop ? "desktop-search-input" : "search-input");
    await input.fill("План");
    await expect(id(desktop ? "desktop-search-panel" : "search-page")).toBeVisible();
    await expect(input).toBeFocused();
    await shot(page, info, "23-search-with-recording");
    await expect(id("meeting-duration")).toHaveCount(1);
    await expect(id("stop-meeting")).toHaveCount(1);
    // A covered control can have a nonempty layout box. Check actual ownership
    // at its centre and the accessibility tree before using the buttons.
    for (const name of ["stop-meeting", "pause-recording", "open-live-meeting"]) {
      await expect.poll(() => id(name).evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const hit = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        return {
          hit: !!hit && element.contains(hit),
          accessible: !element.closest('[aria-hidden="true"], [inert]'),
        };
      }), { message: name + " must remain usable while search is open", timeout: 3500 })
        .toEqual({ hit: true, accessible: true });
    }
    await id("pause-recording").click();
    await expect(id("resume-recording")).toBeEnabled();
    const pausedAt = await id("meeting-duration").innerText();
    await id("open-live-meeting").click();
    const frame = page.locator('iframe[title="Редактор заметки"]:visible');
    await expect(frame).toHaveCount(1);
    await expect(editorFrame(page).locator(".meeting-controls")).toBeHidden();
    await expect(editorFrame(page).locator("body")).toContainText("План.");
    await shot(page, info, "23-meeting-from-search");
    await expect(frame).not.toHaveAttribute("aria-hidden", "true");
    await expect(frame).not.toHaveCSS("pointer-events", "none");
    await expect(noteEditor(page)).toBeEditable();
    await expect(id(desktop ? "desktop-search-panel" : "search-page")).toBeHidden();
    await expect(id("meeting-duration")).toHaveText(pausedAt);
    await body.locator("p").first().click({ timeout: 5000 });
    await page.keyboard.press("End");
    await page.keyboard.insertText(" Итог.");
    await expect(body).toContainText("План. Итог.");
    await shot(page, info, "23-edit-after-search");
    await id("resume-recording").click();
    await expect(id("meeting-duration")).not.toHaveText(pausedAt);
    await id("stop-meeting").click();
    await expect(id("meeting-recording-bar")).toBeHidden({ timeout: 15000 });
    await expect.poll(() => linkedMeetings(page), { timeout: 15000 }).toEqual({
      meetings: 1, links: [{ date: today, linked: true }],
    });
    await expect(body).toContainText("План. Итог.");
    await shot(page, info, "23-saved-once");
  });
}

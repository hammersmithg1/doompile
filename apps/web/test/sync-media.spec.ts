import { devices, expect, type Browser, type Page, webkit } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { strToU8, zipSync } from "fflate";
import type { Note } from "../../../packages/app/src/model";
import { setBrowserDate } from "./browser-date";
import { isolated as test } from "./isolated";

// This single journey already visits both engines. Run it once per suite.
test.skip(({ browserName }) => browserName !== "chromium");
test("Fresh clients retrieve imported media and share the original checklist", async ({
  page,
  browser,
  baseURL,
}, info) => {
  const day = "2030-05-15";
  const notes = async (): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
  const open = async (client: Page) => {
    await setBrowserDate(client, new Date(day + "T11:00:00"));
    await client.goto("/doompile");
    await expect(client.getByTestId("daily-composer")).toBeEditable({ timeout: 30000 });
  };
  const capture = async (client: Page, name: string) => {
    await client.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled", scale: "css" });
  };
  const fresh = async (engine: Browser, work: (p: Page) => Promise<void>) => {
    const mobile = engine.browserType().name() === "webkit";
    const context = await engine.newContext({ baseURL, ...(mobile ? devices["iPhone 13"] : {}) });
    try {
      // Only the loopback session cookie crosses devices, never IndexedDB or the storage cache.
      await context.addCookies(await page.context().cookies());
      const peer = await context.newPage();
      const errors: string[] = [];
      peer.on("pageerror", (error) => errors.push(error.message));
      await open(peer);
      await work(peer);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  };

  const message = { type: "message", text: "", date: day + "T08:30:00" };
  const archive = Buffer.from(
    zipSync({
      "result.json": strToU8(
        JSON.stringify({
          type: "saved_messages",
          id: 4,
          messages: [
            { ...message, id: 145, photo: "photo/1.png", text: "Идея на завтра" },
            {
              ...message,
              id: 146,
              file: "voice/1.ogg",
              media_type: "voice_message",
              date: day + "T08:35:00",
            },
          ],
        }),
      ),
      "photo/1.png": new Uint8Array(await readFile("apps/web/public/brand/app-192.png")),
      "voice/1.ogg": new Uint8Array(await readFile("apps/web/test/fixtures/telegram.ogg")),
    }),
  );
  await open(page);
  await page.getByTestId("nav-profile").click();
  await page.getByTestId("settings-transfers").click();
  const saved = new Set<string>();
  page.on("response", (r) => {
    if (r.request().method() === "PUT" && r.url().includes("/api/v2/media/") && r.ok()) saved.add(r.url());
  });
  await page.getByTestId("import-files").setInputFiles([
    { name: "Избранное.zip", mimeType: "application/zip", buffer: archive },
    { name: "План.md", mimeType: "text/markdown", buffer: Buffer.from("# План\n\n- [ ] Сверить даты") },
  ]);
  await expect(page.getByTestId("import-preview")).toContainText("Голосовые · 1", { timeout: 20000 });
  expect(saved.size).toBe(0);
  await capture(page, "chromium-preview");
  await page.getByTestId("import-confirm").click();
  await expect(page.getByTestId("transfer-status")).toContainText("устройство · 3");
  await expect.poll(async () => (await notes()).length, { timeout: 15000 }).toBe(2);
  await expect.poll(() => saved.size, { timeout: 15000 }).toBe(2);
  await page.goto("about:blank");

  const data = await notes();
  const daily = data.find((n) => n.content.attrs?.dailyDate === day)!.content.content!;
  const plan = data.find((n) => n.title === "План")!;
  const photo = daily.find((n) => n.type === "photo")!.attrs!.photoId;
  const audio = daily.find((n) => n.type === "audio")!.attrs!.audioId;
  const mobile = await webkit.launch();
  try {
    await fresh(mobile, async (peer) => {
      await expect(peer.getByTestId("photo-" + photo)).toBeVisible({ timeout: 15000 });
      const voice = peer.getByRole("button", { name: /^Воспроизвести голосовое сообщение,/ });
      await voice.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await capture(peer, "webkit-fresh-inbox");
      const received = peer.waitForResponse(
        (r) => r.request().method() === "GET" && r.url().includes("/api/v2/media/" + audio) && r.ok(),
        { timeout: 15000 },
      );
      await peer.evaluate(() => {
        const original = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          HTMLMediaElement.prototype.play = original;
          this.addEventListener("timeupdate", () => {
            if (!this.paused && !this.ended && this.currentTime > 0) {
              document.body.dataset.progress = String(this.currentTime);
            }
          });
          this.addEventListener("ended", () => {
            document.body.dataset.clip = String(this.currentTime);
          });
          return original.call(this);
        };
      });
      await Promise.all([received, voice.click()]);
      await expect
        .poll(() => peer.evaluate(() => Number(document.body.dataset.clip || 0)), { timeout: 15000 })
        .toBeGreaterThan(1);
      const position = await peer.evaluate(() => Number(document.body.dataset.progress || 0));
      expect(position).toBeGreaterThan(0);
      await peer.getByTestId("nav-tasks").click();
      await expect(peer.getByTestId("tasks-all")).toHaveAttribute("aria-pressed", "true");
      const task = peer.getByRole("checkbox", { name: "Сверить даты", exact: true });
      await expect(task).not.toBeChecked();
      await task.click();
      await expect(task).toBeChecked();
      await expect
        .poll(
          async () =>
            (await notes()).find((n) => n.id === plan.id)?.content.content?.find((b) => b.type === "taskList")
              ?.content?.[0].attrs?.checked,
          { timeout: 15000 },
        )
        .toBe(true);
      await capture(peer, "webkit-task-done");
    });
  } finally {
    await mobile.close();
  }
  await fresh(browser, async (desktop) => {
    await desktop.getByTestId("nav-tasks").click();
    const task = desktop.getByRole("checkbox", { name: "Сверить даты", exact: true });
    await expect(desktop.getByTestId("tasks-all")).toHaveAttribute("aria-pressed", "true");
    await expect(task).toBeChecked();
    await expect(desktop.getByTestId("tasks-all")).toHaveAccessibleName("Все, 1");
    await expect(desktop.getByTestId("tasks-open")).toHaveAccessibleName("Открытые, 0");
    await expect(desktop.getByTestId("tasks-done")).toHaveAccessibleName("Готово, 1");
    await desktop.getByTestId("tasks-open").click();
    await expect(desktop.getByTestId("tasks-open")).toHaveAttribute("aria-pressed", "true");
    await expect(task).toHaveCount(0);
    await desktop.getByTestId("tasks-done").click();
    await expect(desktop.getByTestId("tasks-done")).toHaveAttribute("aria-pressed", "true");
    await expect(task).toBeChecked();
    await desktop.getByTestId("tasks-all").click();
    await expect(task).toBeChecked();
    await capture(desktop, "chromium-checked-on-desktop");
  });
});

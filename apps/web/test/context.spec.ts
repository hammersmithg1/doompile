import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import type { Note } from "../../../packages/app/src/model";
import { setBrowserDate } from "./browser-date";
import { noteEditor, editorFrame, setAppTheme } from "./editor-helpers";

const day = "2030-05-15";
const notes = async (page: Page): Promise<Note[]> =>
  (await (await page.request.get("/api/v2/notes")).json()).notes;
const test = base.extend<{ workspace: Page }>({
  workspace: async ({ page }, use) => {
    await setBrowserDate(page, new Date(day + "T11:00:00"));
    await page.request.post("/api/auth/development?fixture=" + randomUUID());
    expect(await notes(page)).toEqual([]);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("same key")) errors.push(message.text());
    });
    try {
      await page.goto("/doompile");
      await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
      await use(page);
      expect(errors).toEqual([]);
    } finally {
      await page.goto("about:blank");
      // The fixture is private to this test. Only its notes are removed here.
      // The loopback server discards the whole temporary account, including media.
      for (const note of await notes(page)) {
        if (note.deletedAt) continue;
        const now = new Date().toISOString();
        const response = await page.request.put("/api/v2/notes/" + note.id, {
          data: {
            baseRevision: note.revision,
            note: { ...note, deletedAt: now, updatedAt: now },
          },
        });
        expect(response.ok()).toBe(true);
      }
    }
  },
});
async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, animations: "disabled", scale: "css" });
  await info.attach(name, { path, contentType: "image/png" });
}
async function back(page: Page, info: TestInfo) {
  await page.getByTestId(info.project.name === "desktop" ? "nav-daily" : "back-to-notes").click();
  await expect(page.getByTestId("daily-composer")).toBeEditable();
}

test("Inbox text, photo, draft recovery, promotion and tasks stay connected", async ({
  workspace: page,
}, info) => {
  const id = (name: string) => page.getByTestId(name);
  const composer = id("daily-composer");
  const message = "Проверить список вещей";
  const captures = page.locator('[data-testid^="daily-capture-"]');
  await setAppTheme(page, "light");
  await capture(page, info, "empty-daily");
  await composer.fill(message);
  await id("send-capture").click();
  await expect(captures.filter({ hasText: message })).toBeInViewport({ ratio: 0.6 });
  await captures.filter({ hasText: message }).click();
  await id("capture-task").click();
  await expect(page.getByRole("checkbox", { name: message, exact: true })).toBeVisible();
  await id("capture-options").click();
  await capture(page, info, "capture-options");
  const choosing = page.waitForEvent("filechooser");
  await id("pick-photo").click();
  await (await choosing).setFiles(resolve("apps/web/public/brand/app-192.png"));
  await expect(id("draft-photo")).toBeVisible();
  await composer.fill("Утренний маршрут #прогулка");
  await capture(page, info, "photo-draft");
  await page.reload();
  await expect(composer).toHaveValue("Утренний маршрут #прогулка", { timeout: 15000 });
  await expect(id("draft-photo")).toBeVisible();
  const upload = page.waitForResponse(
    (r) => r.request().method() === "PUT" && r.url().includes("/api/v2/media/"),
    { timeout: 30000 },
  );
  await id("send-capture").click();
  const uploaded = await upload;
  expect(uploaded.ok()).toBe(true);
  const asset = (await uploaded.json()).asset;
  const image = await page.request.get("/api/v2/media/" + asset.id);
  expect(image.headers()["content-type"]).toBe("image/png");
  await expect(id("photo-" + asset.id)).toBeVisible();
  await expect(id("draft-photo")).toBeHidden();
  await captures.filter({ hasText: "#прогулка" }).click();
  await capture(page, info, "capture-details");
  await id("promote-capture").click();
  const figure = editorFrame(page).locator(".photo-block img");
  await expect(figure).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect(figure).toBeVisible();
  await capture(page, info, "photo-note");
  await back(page, info);
  await expect(captures.filter({ hasText: "#прогулка" })).toHaveCount(1);
  await composer.fill("https://example.org/route");
  await composer.press("Control+Enter");
  await captures.filter({ hasText: "example.org" }).click();
  await expect(id("capture-link")).toHaveAccessibleName("Открыть example.org");
  await id("edit-capture").click();
  await id("capture-edit-text").fill("https://example.org/walk #прогулка");
  await id("capture-save").click();
  await expect(captures.filter({ hasText: "/walk" })).toHaveCount(1);
  await setAppTheme(page, "dark");
  await capture(page, info, "inbox-dark");
  await id("nav-tasks").click();
  const taskList = id("tasks-list");
  await expect(taskList).toContainText(message);
  await taskList.getByRole("button", { name: "Настроить задачу " + message }).click();
  await id("choose-tomorrow").click();
  await page.getByRole("button", { name: "Важная", exact: true }).click();
  await id("save-task").click();
  await id("tasks-upcoming").click();
  await capture(page, info, "tasks-dark");
  await taskList.getByRole("checkbox", { name: message }).click();
  await id("tasks-done").click();
  await expect(taskList.getByRole("checkbox", { name: message })).toBeChecked();
  const mobile = info.project.name === "iphone";
  if (mobile) await id("nav-search").click();
  const search = id(mobile ? "search-input" : "desktop-search-input");
  await search.click();
  await search.fill("#прогулка");
  await id("search-results").getByTestId("scope-photos").click();
  await expect(id("search-results").locator('[data-testid^="result-"]')).toHaveCount(1);
  await capture(page, info, "search-dark");
  await id("search-results").locator('[data-testid^="result-"]').click();
  await expect(figure).toBeVisible();
  await expect.poll(async () => (await notes(page)).length, { timeout: 15000 }).toBe(2);
  await expect
    .poll(async () => JSON.stringify(await notes(page)), { timeout: 15000 })
    .toContain('"checked":true');
});

test("Scheduled meetings share the previous brief while keeping separate editable notes", async ({
  workspace: page,
}, info) => {
  const id = (name: string) => page.getByTestId(name);
  await id("add-meeting-" + day).click();
  await id("meeting-title").fill("Планирование недели");
  await id("meeting-time").fill("1030");
  await id("meeting-repeat").click();
  await id("repeat-weekly").click();
  await id("meeting-add-agenda").click();
  await id("meeting-agenda").fill("Что изменилось в проекте?");
  await capture(page, info, "meeting-schedule");
  await id("meeting-save").click();
  const editor = noteEditor(page);
  await expect(editor).toContainText("Что изменилось в проекте?");
  const write = async (heading: string, text: string) => {
    const paragraph = editor.locator("h2", { hasText: heading }).locator("xpath=following-sibling::p[1]");
    await paragraph.click();
    await page.keyboard.insertText(text);
    await expect(paragraph).toHaveText(text);
  };
  await write("Итоги", "Утвердили план");
  await write("К следующей встрече", "Подготовить смету");
  await capture(page, info, "meeting-notes");
  await expect
    .poll(async () => JSON.stringify(await notes(page)), { timeout: 15000 })
    .toContain("Подготовить смету");
  await id("next-meeting").click();
  await expect(editor.locator(".meeting-notes")).toContainText("Подготовить смету");
  await expect(editor).not.toContainText("Утвердили план");
  await id("previous-meeting").click();
  await expect(id("previous-brief")).toContainText("Утвердили план");
  await setAppTheme(page, "dark");
  await capture(page, info, "meeting-history-dark");
  await id("previous-meeting").click();
  await id("edit-event").click();
  await id("meeting-time").fill("11:30");
  await id("meeting-save").click();
  await expect(id("edit-event")).toContainText("11:30");
  await expect
    .poll(async () => (await notes(page)).filter((n) => n.content.attrs?.eventTime === "11:30").length, {
      timeout: 15000,
    })
    .toBe(1);
  await back(page, info);
  await expect(page.locator('[data-testid^="event-"]').first()).toContainText("Планирование недели");
  await capture(page, info, "agenda-dark");
  await id("open-week").click();
  await expect(id("week-day-" + day)).toBeVisible();
  await capture(page, info, "week-schedule-dark");
  await id("week-forward").click();
  await expect(id("week-day-2030-05-22")).toBeVisible();
  await id("week-back").click();
  await id("week-add-" + day).click();
  await id("meeting-time").fill("1045");
  await expect(id("meeting-overlap")).toContainText("Планирование недели");
  await capture(page, info, "overlap-dark");
  await page.keyboard.press("Escape");
  await expect(id("meeting-title")).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-testid^="event-"]').first()).toContainText("10:30", { timeout: 15000 });
  await page.locator('[data-testid^="event-"]').first().click();
  await id("next-meeting").click();
  await expect(id("edit-event")).toContainText("11:30");
  await id("edit-event").click();
  await id("meeting-unschedule").click();
  await id("confirm-unschedule").click();
  await expect(id("edit-event")).toHaveCount(0);
  await expect(editor).toContainText("Подготовить смету");
});

test("Review a private import, sync once, skip duplicates and export original media", async ({
  workspace: page,
}, info) => {
  const id = (key: string) => page.getByTestId(key);
  if (info.project.name === "iphone") {
    const box = (await id("nav-bar").boundingBox())!;
    const start = { x: box.x + 26, y: box.y + box.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 140, start.y, { steps: 10 });
    await page.mouse.up();
    await expect(id("nav-profile")).toBeInViewport({ ratio: 1 });
  }
  await id("nav-profile").click();
  const archive = Buffer.from(
    zipSync({
      "Проект.md": strToU8("# Проект\n\n[Сроки](Проект/Сроки.md)\n\n![План](Проект/Фото.png)"),
      "Проект/Фото.png": new Uint8Array(await readFile(resolve("apps/web/public/brand/app-192.png"))),
      "Проект/Сроки.md": strToU8("# Сроки\n\n- [ ] Согласовать срок"),
      "result.json": strToU8(
        JSON.stringify({
          type: "saved_messages",
          id: 10,
          messages: [{ type: "message", id: 3, date: day + "T09:00:00", text: "Запись на ходу" }],
        }),
      ),
    }),
  );
  const schedule = Buffer.from(
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:weekly",
      "SUMMARY:Синхронизация",
      "DTSTART:20300515T100000",
      "DTEND:20300515T103000",
      "RRULE:FREQ=WEEKLY",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
  );
  const load = () =>
    id("import-files").setInputFiles([
      { name: "Notion.zip", mimeType: "application/zip", buffer: archive },
      { name: "Work.ics", mimeType: "text/calendar", buffer: schedule },
    ]);
  await load();
  const preview = id("import-preview");
  await expect(preview).toContainText("Заметки · 2", { timeout: 20000 });
  for (const name of ["Встречи", "Сообщения", "Фото"]) await expect(preview).toContainText(name + " · 1");
  expect(await notes(page)).toEqual([]);
  await id("import-confirm").scrollIntoViewIfNeeded();
  await capture(page, info, "import-preview");
  await id("import-confirm").click();
  await expect(id("transfer-status")).toContainText("Добавлено на устройство · 4", { timeout: 15000 });
  await expect.poll(async () => (await notes(page)).length, { timeout: 20000 }).toBe(4);
  await load();
  await expect(preview).toContainText("Уже есть · 4");
  await expect(id("import-confirm")).toHaveCount(0);
  await id("import-dismiss").click();
  await id("show-export").click();
  await id("export-archive").scrollIntoViewIfNeeded();
  await capture(page, info, "export-archive");
  const download = page.waitForEvent("download", { timeout: 20000 });
  await id("export-archive").click();
  const output = unzipSync(await readFile(await (await download).path()));
  const exported = JSON.parse(strFromU8(output["notes.json"]));
  expect(exported.notes.length).toBe(4);
  const parent = exported.notes.find((n: Note) => n.title === "Проект");
  const child = exported.notes.find((n: Note) => n.title === "Сроки");
  expect(child.content.attrs.parentId).toBe(parent.id);
  const markdown = strFromU8(output["notes/" + parent.id + ".md"]);
  expect(markdown).toContain("(" + child.id + ".md)");
  const filename = Object.keys(output).find((file) => file.startsWith("media/"))!;
  expect(markdown).toContain("(../" + filename + ")");
  expect(output[filename].byteLength).toBeGreaterThan(100);
  expect(strFromU8(output["calendar.ics"])).toContain("RRULE:FREQ=WEEKLY");
  await id("nav-daily").click();
  await expect(page.getByText("Запись на ходу", { exact: true })).toBeVisible();
  await expect(page.locator('[data-testid^="event-"]').first()).toContainText("Синхронизация");
});

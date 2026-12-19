import { expect, type Page, type TestInfo } from "@playwright/test";
import { resolve } from "node:path";
import { isolated as test } from "./isolated";
import { setBrowserDate } from "./browser-date";
import { editorFrame, noteEditor, selectText, setAppTheme } from "./editor-helpers";
import type { Note } from "../../../packages/app/src/model";

const today = "2030-05-15";
const notes = async (page: Page): Promise<Note[]> =>
  (await (await page.request.get("/api/v2/notes")).json()).notes.filter((n: Note) => !n.deletedAt);

async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + ".png"), scale: "css" });
}

test.beforeEach(async ({ page }) => {
  await setBrowserDate(page, new Date(today + "T11:00:00"));
  await page.goto("/doompile");
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
});

test("Expand, collapse and discard belong to one local draft until confirmation", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const title = "Билеты в дорогу";
  const draft = title + "\nСравнить время";
  await id("daily-composer").fill(draft);
  for (let i = 0; i < 5; i++) {
    await id("expand-draft").click();
    await expect(noteEditor(page)).toContainText(title);
    await expect(id("collapse-draft")).toBeVisible();
    if (i === 0) await shot(page, info, "local-draft");
    await id("collapse-draft").click();
    await expect(id("daily-composer")).toHaveValue(draft);
    expect(await notes(page)).toEqual([]);
  }
  await id("expand-draft").click();
  await selectText(page, "время");
  await page.keyboard.press("Control+b");
  await expect(noteEditor(page).locator("strong")).toHaveText("время");
  await id("collapse-draft").click();
  await expect(id("structured-draft")).toContainText(title);
  if (info.project.name === "desktop") await id("calendar-toggle").click();
  await id("date-2030-05-14").click();
  await expect(id("daily-composer")).toHaveValue("");
  await id("daily-composer").fill("Только во вторник");
  await page.getByText("Сегодня", { exact: true }).first().click();
  await expect(id("structured-draft")).toContainText(title);
  await page.reload();
  await expect(id("structured-draft")).toContainText(title, { timeout: 30000 });
  await id("structured-draft").click();
  await expect(noteEditor(page).locator("strong")).toHaveText("время");
  expect(await notes(page)).toEqual([]);
  await id("discard-draft").click();
  await id("confirm-discard-draft").click();
  await expect(id("daily-composer")).toHaveValue("");
  expect(await notes(page)).toEqual([]);
  await id("restore-draft").click();
  await id("expand-draft").click();
  await expect(noteEditor(page).locator("strong")).toHaveText("время");
  await id("create-draft-note").evaluate((el: HTMLElement) => { el.click(); el.click(); });
  await expect(id("collapse-draft")).toHaveCount(0);
  await expect.poll(async () => (await notes(page)).length, { timeout: 30000 }).toBe(2);
  const saved = await notes(page);
  const day = saved.find((n) => n.content.attrs?.dailyDate === today)!;
  const note = saved.find((n) => n.content.attrs?.sourceDate === today)!;
  expect(note.title).toBe(title);
  const links = day.content.content?.filter((n) => n.type === "noteLink" && n.attrs?.noteId === note.id);
  expect(links).toHaveLength(1);
  expect(links![0].attrs?.captureId).toBe(note.content.attrs?.inboxOriginId);
  expect(JSON.stringify(note.content)).toContain('"bold"');
});

test("Cancel a photo, clear a growing field, attach a photo and continue a local draft", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const composer = id("daily-composer");
  const height = async () => Math.round((await composer.boundingBox())!.height);
  const baseline = await height();
  if (info.project.name === "iphone") await expect(id("quick-photo")).toHaveCount(0);
  const choose = async () => {
    await id("capture-options").click();
    const event = page.waitForEvent("filechooser");
    await id("pick-photo").click();
    return event;
  };
  await (await choose()).setFiles([]);
  const text = "Первый\nВторой\nТретий\nЧетвёртый\nПятый";
  await composer.fill(text);
  await expect.poll(height).toBeGreaterThanOrEqual(110);
  await shot(page, info, "five-lines");
  await composer.fill("");
  await expect.poll(height).toBe(baseline);
  await shot(page, info, "empty-again");
  await composer.fill(text);
  await id("expand-draft").click();
  await id("collapse-draft").click();
  await id("send-capture").click();
  await expect(page.locator('[data-testid^="daily-capture-"]')).toHaveCount(1);
  await (await choose()).setFiles(resolve("apps/web/public/brand/app-192.png"));
  await expect(id("draft-photo")).toBeVisible();
  await composer.fill(text);
  await setAppTheme(page, "dark");
  await id("expand-draft").click();
  await expect(id("expanded-draft-photo")).toBeVisible();
  await shot(page, info, "draft-with-photo-dark");
  await id("collapse-draft").click();
  await page.reload();
  await expect(id("draft-photo")).toBeVisible({ timeout: 30000 });
  await expect(composer).toHaveValue(text);
  expect(await notes(page)).toHaveLength(1);
  await id("expand-draft").click();
  await id("create-draft-note").click();
  await expect(editorFrame(page).locator(".photo-block img")).toBeVisible();
  await expect.poll(async () => (await notes(page)).length, { timeout: 30000 }).toBe(2);
});

test("Backspacing across a message does not erase it and a legacy empty row can be repaired", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const title = "Связаться с редакцией";
  const messages = page.locator('[data-testid^="daily-capture-"]');
  await id("daily-composer").fill(title);
  await id("send-capture").click();
  await expect(messages).toHaveText(new RegExp(title));
  await id("daily-open-note-" + today).click();
  const editor = noteEditor(page);
  await expect(editor.locator(".inbox-message")).toHaveText(title);
  await selectText(page, title);
  await editor.press("ArrowRight");
  await editor.press("Enter");
  await page.keyboard.insertText("тест");
  await expect(editor.locator("p").last()).toHaveText("тест");
  for (let i = 0; i < 10; i++) await editor.press("Backspace");
  await expect(editor.locator(".inbox-message")).toHaveText(title);
  await page.keyboard.insertText("Отдельная строка");
  await expect(editor.locator("p").last()).toHaveText("Отдельная строка");
  await editor.press("ControlOrMeta+z");
  await expect(editor.locator(".inbox-message")).toHaveText(title);
  await shot(page, info, "daily-boundary");
  await id(info.project.name === "desktop" ? "nav-daily" : "back-to-notes").click();
  await expect(messages).toHaveCount(1);
  await expect(messages).toContainText(title);
  await expect.poll(async () => (await notes(page))[0]?.content.content?.find(n => n.attrs?.captureId)?.content?.[0]?.text,
    { timeout: 30000 }).toBe(title);
  await page.reload();
  await expect(messages).toContainText(title, { timeout: 30000 });
  await page.goto("about:blank");
  const [day] = await notes(page);
  const old = "8b41f052-7f6d-4c6f-9bea-4d69eca37aec";
  day.content.content!.push({ type: "paragraph", attrs: { captureId: old, capturedAt: new Date().toISOString() } });
  const result = await page.request.put("/api/v2/notes/" + day.id, {
    data: { baseRevision: day.revision, note: { ...day, updatedAt: new Date().toISOString() } },
  });
  expect(result.ok()).toBe(true);
  await page.goto("/doompile");
  const repair = id("daily-capture-" + old);
  await expect(repair).toContainText("Пустое сообщение", { timeout: 30000 });
  await shot(page, info, "empty-legacy-message");
  await repair.click();
  await expect(id("capture-task")).toHaveCount(0);
  await id("edit-capture").click();
  await id("capture-edit-text").fill("Восстановлено");
  await id("capture-save").click();
  await expect(repair).toContainText("Восстановлено");
  await expect.poll(async () => (await notes(page))[0]?.content.content?.filter(n => n.attrs?.captureId)
    .map(n => [n.attrs?.captureId, n.content?.[0]?.text]), { timeout: 30000 })
    .toEqual([[expect.any(String), title], [old, "Восстановлено"]]);
});

test("The date strip snaps across a year and does not navigate on a short pull or reversal", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "The desktop has calendar arrows");
  const id = (value: string) => page.getByTestId(value);
  const strip = id("calendar-week");
  const select = async (date: string) => {
    await expect(id("date-" + date)).toHaveAttribute("aria-pressed", "true");
    await expect(id("daily-open-note-" + date)).toBeVisible();
    await expect.poll(async () => {
      const cell = (await id("date-" + date).boundingBox())!;
      const box = (await strip.boundingBox())!;
      return Math.abs(cell.x + cell.width / 2 - box.x - box.width / 2);
    }).toBeLessThan(2);
  };
  const drag = async (steps: number, reverse = false, file?: string) => {
    const rect = (await strip.boundingBox())!;
    const x = rect.x + rect.width * .5, y = rect.y + rect.height * .5;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + rect.width / 7 * steps, y, { steps: 10 });
    if (file) await shot(page, info, file);
    if (reverse) await page.mouse.move(x + 2, y, { steps: 8 });
    await page.waitForTimeout(110);
    await page.mouse.up();
  };
  await select(today);
  expect((await strip.boundingBox())!.height).toBeLessThanOrEqual(50);
  await expect(id("daily-date")).toHaveCount(0);
  await id("daily-composer").fill("Купить билеты");
  await drag(.25);
  await select(today);
  await drag(1.7, true, "date-reverse");
  await select(today);
  await drag(1, false, "date-midpoint");
  await select("2030-05-14");
  await expect(id("daily-composer")).toHaveValue("");
  await drag(-1);
  await select(today);
  await expect(id("daily-composer")).toHaveValue("Купить билеты");
  await id("calendar-toggle").click();
  await expect(id("open-week")).toBeVisible();
  for (let i = 0; i < 4; i++) await id("previous-month").click();
  await id("date-2030-01-01").click();
  await id("calendar-toggle").click();
  await select("2030-01-01");
  await drag(1);
  await select("2029-12-31");
  await shot(page, info, "year-end");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await drag(-1);
  await select("2030-01-01");
  await id("calendar-today").click();
  await select(today);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(id("calendar-month")).toBeInViewport();
  await shot(page, info, "calendar-320");
});

test("Earlier days keep their position and draft date after expansion and scrolling back", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const feed = id("daily-scroll");
  const day = (value: string) => id("daily-day-2030-05-" + value);
  const composer = id("daily-composer");
  const align = async (value: string) => {
    await expect.poll(async () => Math.abs((await day(value).boundingBox())!.y - (await feed.boundingBox())!.y))
      .toBeLessThan(21);
    if (info.project.name === "iphone")
      await expect(id("date-2030-05-" + value)).toHaveAttribute("aria-pressed", "true");
  };
  const append = async (value: string) => {
    await id("previous-day").click();
    await expect(day(value)).toBeVisible();
    await align(value);
  };
  await append("14");
  const text = "Вчера\nСпросить про билеты";
  await composer.fill(text);
  await id("expand-draft").click();
  await expect(noteEditor(page)).toContainText("Спросить про билеты");
  await id("collapse-draft").click();
  await align("14");
  await expect(composer).toHaveValue(text);
  await shot(page, info, "yesterday-restored");
  await id("send-capture").click();
  await expect(day("14").locator('[data-testid^="daily-capture-"]')).toHaveCount(1);
  await expect.poll(async () => (await notes(page)).map(n => n.content.attrs?.dailyDate), { timeout: 30000 })
    .toEqual(["2030-05-14"]);
  await append("13");
  const size = (await day("13").boundingBox())!.height;
  await append("12");
  await shot(page, info, "four-days");
  expect((await day("13").boundingBox())!.height).toBeGreaterThanOrEqual(size - 1);
  await feed.evaluate(el => { el.scrollTop = 0; });
  await align("15");
  await expect(composer).toHaveValue("");
});

test("Overdue tasks open in Daily, update their source and keep the active draft", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const yesterday = "2030-05-14";
  const composer = id("daily-composer");
  const task = (name: string) => page.getByRole("checkbox", { name, exact: true });
  const switchToYesterday = async () => {
    if (info.project.name === "desktop") await id("calendar-toggle").click();
    await id("date-" + yesterday).click();
  };
  await switchToYesterday();
  for (const name of ["Позвонить", "Отправить смету", "Связаться с коллегой"]) {
    await id("add-task-" + yesterday).click();
    await id("daily-task-input").fill(name);
    await id("save-daily-task").click();
    await expect(task(name)).toBeVisible();
  }
  await task("Позвонить").click();
  await id("calendar-today").click();
  await composer.fill("Купить молоко");
  await expect(id("overdue-tasks")).toContainText("2");
  await id("overdue-tasks").click();
  await expect(composer).toHaveValue("Купить молоко");
  await expect(id("nav-daily")).toHaveAttribute("aria-selected", "true");
  await expect(id("overdue-list").getByRole("checkbox")).toHaveCount(2);
  await expect(task("Позвонить")).toHaveCount(0);
  await task("Отправить смету").click();
  await expect(id("overdue-tasks")).toContainText("1");
  await shot(page, info, "overdue-local");
  await page.getByText("Все просроченные", { exact: true }).click();
  await expect(id("nav-tasks")).toHaveAttribute("aria-selected", "true");
  await expect(task("Связаться с коллегой")).toBeVisible();
  await expect(task("Отправить смету")).toHaveCount(0);
  await id("nav-daily").click();
  await expect(composer).toHaveValue("Купить молоко");
  await switchToYesterday();
  await expect(task("Отправить смету")).toBeChecked();
  await expect(task("Связаться с коллегой")).not.toBeChecked();
});

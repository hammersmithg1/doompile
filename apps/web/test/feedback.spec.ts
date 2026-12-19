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

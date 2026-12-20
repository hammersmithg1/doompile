import { expect, type Page, type TestInfo } from "@playwright/test";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { dailyNoteId, quickCaptureNode } from "../../../packages/app/src/daily";
import { isolated as test } from "./isolated";
import { setBrowserDate } from "./browser-date";
import { editorFrame, expectSettledMobilePage, noteEditor, selectText, setAppTheme } from "./editor-helpers";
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
  const boundary = "Проверить ".repeat(9);
  expect(boundary).toHaveLength(90);
  await composer.fill(boundary);
  await expect(id("expand-draft")).toHaveCount(0);
  await composer.fill(boundary + "я");
  await expect(id("expand-draft")).toBeVisible();
  await expect(composer).toHaveValue(boundary + "я");
  if (info.project.name === "iphone") await expect.poll(height).toBeGreaterThan(baseline);
  await composer.fill("");
  await expect(id("expand-draft")).toHaveCount(0);
  await expect.poll(height).toBe(baseline);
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
  const hint = "Удалить сообщение можно в инбоксе дня.";
  await expect(editor.locator(".inbox-message")).toHaveAttribute("aria-description", hint);
  await expect(editorFrame(page).locator("#indent-feedback")).toHaveText(hint);
  await editor.pressSequentially("/h2");
  await editor.press("Enter");
  await page.keyboard.insertText("Глава");
  await expect(editor.locator("h2")).toHaveText("Глава");
  for (let i = 0; i < 10; i++) await editor.press("Backspace");
  await expect(editor.locator("h2")).toHaveCount(0);
  await expect(editor.locator(".inbox-message")).toHaveText(title);
  await page.keyboard.insertText("Отдельная строка");
  await expect(editor.locator(".inbox-message + p")).toHaveText("Отдельная строка");
  await editor.press("ControlOrMeta+z");
  await expect(editor.locator(".inbox-message")).toHaveText(title);
  await shot(page, info, "daily-boundary");
  await selectText(page, title);
  await editor.press("Backspace");
  await expect(editor.locator(".inbox-message")).toHaveText(title);
  await editorFrame(page).getByRole("button", { name: "Блок: " + title, exact: true }).click();
  await expect(editorFrame(page).locator(".inbox-hint")).toHaveText(hint);
  await shot(page, info, "inbox-removal-hint");
  await page.keyboard.press("Escape");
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
  const marked = randomUUID();
  day.content.content!.push({ type: "paragraph", attrs: { captureId: old, capturedAt: new Date().toISOString() } });
  day.content.content!.push({
    type: "paragraph", attrs: { captureId: marked, capturedAt: new Date().toISOString() },
    content: [{ type: "text", text: "  ", marks: [{ type: "bold" }] }],
  });
  const result = await page.request.put("/api/v2/notes/" + day.id, {
    data: { baseRevision: day.revision, note: { ...day, updatedAt: new Date().toISOString() } },
  });
  expect(result.ok()).toBe(true);
  await page.goto("/doompile");
  const repair = id("daily-capture-" + old);
  const spaces = id("daily-capture-" + marked);
  await expect(repair).toContainText("Пустое сообщение", { timeout: 30000 });
  await expect(spaces).toContainText("Пустое сообщение");
  await shot(page, info, "empty-legacy-message");
  await repair.click();
  await expect(id("capture-task")).toHaveCount(0);
  await id("edit-capture").click();
  await id("capture-edit-text").fill("Восстановлено");
  await id("capture-save").click();
  await expect(repair).toContainText("Восстановлено");
  await expect.poll(async () => (await notes(page))[0]?.content.content?.filter(n => n.attrs?.captureId)
    .map(n => [n.attrs?.captureId, n.content?.[0]?.text]), { timeout: 30000 })
    .toEqual([[expect.any(String), title], [old, "Восстановлено"], [marked, "  "]]);
  await spaces.click();
  await id("edit-capture").click();
  await id("capture-edit-text").fill("Вторая строка");
  await id("capture-save").click();
  await expect(spaces).toContainText("Вторая строка");
  await expect.poll(async () => (await notes(page))[0]?.content.content?.find(n => n.attrs?.captureId === marked)
    ?.content?.[0]?.text).toBe("Вторая строка");
});

test("The date strip snaps across a year and does not navigate on a short pull or reversal", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "The desktop has calendar arrows");
  const id = (value: string) => page.getByTestId(value);
  const strip = id("calendar-week");
  const position = () => strip.evaluate(element => {
    const day = element.querySelector<HTMLElement>('[aria-pressed="true"]')!;
    const cell = day.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const transform = getComputedStyle(day.parentElement!).transform;
    return {
      selected: day.dataset.testid,
      delta: cell.x + cell.width / 2 - box.x - box.width / 2,
      translateX: transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41,
    };
  });
  const select = async (date: string) => {
    await expect(id("date-" + date)).toHaveAttribute("aria-pressed", "true");
    await expect(id("daily-open-note-" + date)).toBeVisible();
    // The last 2 px of a snap-back look centered, but the strip still rejects
    // a new gesture until its moving row has returned to zero.
    await expect.poll(async () => {
      const { selected, delta, translateX } = await position();
      return { selected, centered: Math.abs(delta) < 2, translateX };
    }).toEqual({ selected: "date-" + date, centered: true, translateX: 0 });
  };
  const drag = async (steps: number, options: { reverse?: boolean; file?: string; reduce?: boolean } = {}) => {
    const rect = (await strip.boundingBox())!;
    const x = rect.x + rect.width * .5, y = rect.y + rect.height * .5;
    const dx = rect.width / 7 * steps;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 10 });
    expect(Math.abs((await position()).delta - (options.reduce ? 0 : dx))).toBeLessThan(2);
    if (options.file) await shot(page, info, options.file);
    if (options.reverse) await page.mouse.move(x + 2, y, { steps: 8 });
    // Hold still before release so momentum has decayed for this slow drag.
    await page.waitForTimeout(110);
    await page.mouse.up();
  };
  await select(today);
  expect((await strip.boundingBox())!.height).toBeLessThanOrEqual(50);
  await expect(id("daily-date")).toHaveCount(0);
  await id("daily-composer").fill("Купить билеты");
  // Open search when lifting the finger to start the snap. Returning to the
  // mounted page must leave an operable strip, centered on the same day.
  await page.evaluate(() => {
    window.addEventListener("pointerup", () =>
      document.querySelector<HTMLElement>('[data-testid="nav-search"]')!.click(), { once: true });
  });
  await drag(1);
  await expect(id("search-close")).toBeVisible();
  await expect(id("date-" + today)).toHaveCount(0);
  await id("search-close").click();
  await select(today);
  await expect(id("daily-composer")).toHaveValue("Купить билеты");
  await drag(.25);
  await select(today);
  await drag(1.7, { reverse: true, file: "date-reverse" });
  await select(today);
  await drag(1, { file: "date-midpoint" });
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
  await drag(-1, { reduce: true });
  await select("2030-01-01");
  await id("calendar-today").click();
  await select(today);
  await expect(id("daily-composer")).toHaveValue("Купить билеты");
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

test("A horizontal row drag keeps its axis through drift and cancellation across Inbox, tasks and notes", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const title = "Забрать ключи";
  const note = "Написать другу";
  const message = (text: string) => page.locator('[data-testid^="daily-capture-"]').filter({ hasText: text });
  for (const text of [note, title]) {
    await id("daily-composer").fill(text);
    await id("send-capture").click();
    await expect(message(text)).toHaveCount(1);
  }
  const drag = async (target: ReturnType<typeof id>, points: [number, number][], capture?: string) => {
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    const x = box.x + box.width * .42, y = box.y + box.height * .5;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const [dx, dy] of points) await page.mouse.move(x + dx, y + dy, { steps: 4 });
    if (capture) await shot(page, info, capture);
    await page.mouse.up();
    await page.mouse.move(0, 0);
  };
  const button = id("swipe-right").or(id("swipe-left"));
  const task = page.getByRole("checkbox", { name: title, exact: true });
  const first = message(title);
  await drag(first, [[-14, 0]]);
  await expect(button).toHaveCount(0);
  await drag(first, [[-46, 1], [-3, 5]]);
  await expect(button).toHaveCount(0);
  await drag(first, [[1, -22], [112, -50]]);
  await expect(button).toHaveCount(0);
  await expect(first).toHaveCount(1);
  await expect(task).toHaveCount(0);
  const source = (await first.boundingBox())!;
  const x = source.x + source.width * .55, y = source.y + 20;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 125, y + 5, { steps: 6 });
  await first.dispatchEvent("pointercancel", { pointerId: 1, bubbles: true });
  await page.mouse.up();
  await expect(first).toHaveCount(1);
  await expect(id("undo-delete")).toHaveCount(0);
  await expect(button).toHaveCount(0);
  const before = await id("daily-scroll").evaluate(el => el.scrollTop);
  await drag(first, [[-26, 0], [-60, 65]], "drift-left");
  await expect(button).toHaveAccessibleName("Удалить");
  await expect.poll(async () => (await button.boundingBox())!.width).toBeGreaterThanOrEqual(64);
  expect(await id("daily-scroll").evaluate(el => el.scrollTop)).toBe(before);
  await drag(first, [[78, -2]]);
  await expect(button).toHaveCount(0);
  await drag(first, [[22, 0], [52, 72]], "drift-right");
  await expect(button).toHaveAccessibleName("Сделать задачей");
  expect(await id("daily-scroll").evaluate(el => el.scrollTop)).toBe(before);
  await shot(page, info, "open-task-action");
  await button.click();
  await expect(first).toHaveCount(0);
  await expect(task).toHaveCount(1);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await id("nav-tasks").click();
  const taskTitle = page.locator('[data-testid^="open-task-"]').filter({ hasText: title });
  await drag(taskTitle, [[-23, 0], [-50, 25]]);
  await expect(button).toHaveAccessibleName("Закрепить");
  await button.click();
  await drag(taskTitle, [[-48, 0]]);
  await expect(button).toHaveAccessibleName("Открепить");
  await shot(page, info, "pinned-task-action");
  await drag(taskTitle, [[80, 0]]);
  await expect(button).toHaveCount(0);
  await drag(taskTitle, [[39, 1]]);
  await expect(button).toHaveAccessibleName("Выполнить");
  await button.click();
  await expect(task).toBeChecked();
  await id("nav-daily").click();
  await drag(message(note), [[32, 0], [51, 45]]);
  await expect(button).toHaveAccessibleName("Сделать задачей");
  await drag(message(note), [[-71, 0]]);
  await expect(button).toHaveCount(0);
  // Swallow the click dispatched by a reversed drag before a deliberate tap.
  await page.waitForTimeout(300);
  await message(note).click();
  await id("promote-capture").click();
  await expect(noteEditor(page)).toContainText(note);
  if (info.project.name === "iphone") await id("back-to-notes").click();
  await id("nav-notes").click();
  const link = page.locator(info.project.name === "iphone" ? '[data-testid^="note-"][role=button]' :
    '[data-testid^="result-"][role=button]').filter({ hasText: note }).last();
  await drag(link, [[47, 1]]);
  await expect(button).toHaveAccessibleName("В избранное");
  await button.click();
  await drag(link, [[-28, 1], [-55, -60]]);
  await expect(button).toHaveAccessibleName("В корзину");
  await shot(page, info, "note-delete-button");
  await button.click();
  await expect(link).toHaveCount(0);
  await expect(id("undo-delete")).toBeInViewport();
  await id("undo-delete").click();
  await expect(link).toBeVisible();
  await id("nav-daily").click();
  await expect(message(note)).toHaveCount(1);
  await expect(task).toBeChecked();
  await expect.poll(async () => {
    const server = await notes(page);
    const day = server.find(n => n.content.attrs?.dailyDate === today);
    const restored = server.find(n => n.content.attrs?.inboxOriginId && !n.content.attrs?.trashedAt);
    return day?.content.content?.filter(b => b.type === "noteLink" && b.attrs?.noteId === restored?.id &&
      b.attrs?.captureId === restored?.content.attrs?.inboxOriginId).length;
  }, { timeout: 20000 }).toBe(1);
});

test("The active profile retains its icon on rapid search close, rotation and reduced motion", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "The mobile bar has a pull-to-reveal profile");
  const id = (value: string) => page.getByTestId(value);
  const profile = id("nav-profile");
  const assertActive = async () => {
    await expect(id("search-close")).toHaveCount(0);
    await expect(profile).toHaveAttribute("aria-selected", "true");
    await expect(profile).toBeInViewport({ ratio: 1 });
    await expect(id("nav-bar").getByRole("tab", { selected: true })).toHaveCount(1);
    const icon = profile.locator("svg");
    await expect(icon).toBeInViewport({ ratio: 1 });
    await expect.poll(async () => (await icon.boundingBox())!.width).toBeGreaterThanOrEqual(20);
    if (page.viewportSize()!.width >= 390) {
      const label = profile.getByText("Профиль");
      await expect.poll(() => label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    const end = (await id("nav-tasks").boundingBox())!;
    expect(Math.abs(page.viewportSize()!.width - end.x - end.width - 16)).toBeLessThan(2);
  };
  const draft = "Спросить у Макса";
  await id("daily-composer").fill(draft);
  await id("send-capture").click();
  await expect(page.getByRole("button", { name: draft })).toBeVisible();
  await id("nav-search").click({ delay: 620 });
  await expectSettledMobilePage(page, "profile");
  await assertActive();
  await expect(id("theme-toggle")).toBeVisible();
  await expect(id("trash")).toBeVisible();
  await id("trash").click();
  await expect(page.getByText("Корзина пуста")).toBeVisible();
  await page.getByRole("button", { name: "Закрыть", exact: true }).last().click();
  await expect(page.getByText("Корзина пуста")).toHaveCount(0);
  await shot(page, info, "profile-empty-trash");
  await id("nav-search").tap();
  await expect(id("search-input")).toBeFocused();
  // At every width the search pill shrinks back to the real magnifier.
  // Using only the reveal distance puts it over the active profile label.
  const errors = await id("search-overlay").evaluate(async overlay => {
    const full = overlay.getBoundingClientRect();
    const icon = document.querySelector('[data-testid="nav-search"]')!.getBoundingClientRect();
    const samples: number[] = [];
    (overlay.querySelector('[data-testid="search-close"]') as HTMLElement).click();
    while (overlay.isConnected && samples.length < 45) {
      const current = overlay.getBoundingClientRect();
      const closing = (full.width - current.width) / (full.width - icon.width);
      samples.push(Math.abs(current.left - full.left - closing * (icon.left - full.left)));
      await new Promise(requestAnimationFrame);
    }
    return samples;
  });
  expect(Math.max(...errors)).toBeLessThan(2);
  await assertActive();
  for (const [index, width] of [390, 320, 740, 402].entries()) {
    await page.setViewportSize({ width, height: width > 500 ? 370 : 750 });
    if (index === 2) await setAppTheme(page, "dark");
    if (index === 3) await page.emulateMedia({ reducedMotion: "reduce" });
    await id("nav-search").click();
    if (index === 0) {
      // Trigger closure on the first mounted frame of the opening animation.
      await id("search-close").evaluate((el: HTMLElement) => el.click());
    } else {
      await expect(id("search-input")).toBeFocused();
      await id("search-close").click();
    }
    await assertActive();
    await shot(page, info, "profile-after-search-" + width);
  }
  await id("nav-search").click();
  await id("search-input").fill("Макса");
  await page.locator('[data-testid^="result-"]').filter({ hasText: "Макса" }).click();
  await expect(noteEditor(page)).toContainText(draft);
  await id("back-to-notes").click();
  await assertActive();
  await id("nav-notes").click();
  await expectSettledMobilePage(page, "notes");
  await expect(profile).toBeDisabled();
  await expect(profile).not.toBeInViewport();
  await expect(id("mobile-page-notes").getByTestId("trash")).toHaveCount(0);
});

test("Grouping keeps the same tasks, filters and search while creation stays within reach", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const mobile = info.project.name === "iphone";
  const task = (name: string) => page.getByRole("checkbox", { name, exact: true });
  const create = async (value: string, tomorrow = false) => {
    await id("new-task").click();
    await id("task-title").fill(value);
    if (tomorrow) await id("choose-tomorrow").click();
    await id("save-task").click();
    await expect(task(value)).toHaveCount(1);
  };
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 568 });
    await id("nav-notes").click();
    await expectSettledMobilePage(page, "notes");
    await expect(id("create-note")).toBeInViewport();
    await expect(page.getByText("Нажми «+» вверху, чтобы создать заметку.")).toBeVisible();
    await shot(page, info, "notes-empty-narrow");
    await id("nav-daily").click();
    await expectSettledMobilePage(page, "daily");
  }
  await id("add-task-" + today).click();
  await id("daily-task-input").fill("План на день");
  await id("save-daily-task").click();
  await expect(task("План на день")).toBeVisible();
  await id("nav-tasks").click();
  if (mobile) await expectSettledMobilePage(page, "tasks");
  await create("План на завтра", true);
  await create("План на отпуск");
  await create("Отправить макет");
  await task("План на отпуск").click();
  const values = () => id("tasks-list").getByRole("checkbox").evaluateAll(els =>
    els.map(el => el.getAttribute("aria-label")).sort());
  const initial = await values();
  expect(initial).toHaveLength(4);
  const summary = await id("tasks-count").textContent();
  await expect(id("tasks-by-date")).toHaveAttribute("aria-pressed", "true");
  await expect(id("task-group-Завтра")).toBeVisible();
  await id("tasks-list").evaluate(el => { el.scrollTop = 0; });
  await shot(page, info, "group-date");
  await id("tasks-by-note").click();
  await expect(id("tasks-by-note")).toHaveAttribute("aria-pressed", "true");
  await expect(id("task-group-standalone")).toBeVisible();
  await expect(id("task-group-Завтра")).toHaveCount(0);
  expect(await values()).toEqual(initial);
  expect(await id("tasks-count").textContent()).toBe(summary);
  await shot(page, info, "group-note");
  await id("search-tasks").click();
  await id("task-query").fill("План");
  await expect.poll(values).toHaveLength(3);
  await id("task-filters").click();
  await id("tasks-upcoming").click();
  await expect.poll(values).toEqual(["План на завтра"]);
  await id("tasks-by-date").click();
  await expect(id("task-query")).toHaveValue("План");
  await expect(id("clear-task-date")).toContainText("Предстоящие");
  expect(await values()).toEqual(["План на завтра"]);
  await shot(page, info, "group-filter-and-query");
  await id("clear-task-date").click();
  await expect.poll(values).toHaveLength(3);
  await id("tasks-list").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(id("new-task")).toBeInViewport({ ratio: 1 });
  if (mobile) {
    const header = (await id("new-task").boundingBox())!;
    await id("nav-notes").click();
    await expectSettledMobilePage(page, "notes");
    const notesButton = (await id("create-note").boundingBox())!;
    expect(Math.abs(notesButton.x - header.x)).toBeLessThan(1);
    expect(Math.abs(notesButton.y - header.y)).toBeLessThan(1);
    expect(notesButton.width).toBe(header.width);
    await id("create-note").tap();
    await expect(noteEditor(page)).toBeEditable();
  }
});

test("Removing a row from thirty visible messages animates its own slot and preserves list and search actions", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const started = today + "T11:00:00Z";
  const content = Array.from({ length: 32 }, (_, index) =>
    quickCaptureNode(randomUUID(), "План " + (index + 1), started));
  const day = dailyNoteId(today);
  const fixture = async (id: string, title: string, content: Note["content"]) => {
    const response = await page.request.put("/api/v2/notes/" + id, { data: {
      baseRevision: 0,
      note: { id, title, preview: "", content, revision: 0, createdAt: started, updatedAt: started, deletedAt: null },
    } });
    expect(response.ok()).toBe(true);
  };
  await fixture(day, "", { type: "doc", attrs: { editorVersion: 2, dailyDate: today }, content });
  const targets = Array.from({ length: 16 }, (_, index) => "Отпуск " + (index + 1));
  for (const text of targets) await fixture(randomUUID(), text, {
    type: "doc", attrs: { editorVersion: 2 }, content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text }] }],
  });
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  const rows = page.locator('[data-testid^="daily-capture-"]');
  await expect(rows).toHaveCount(30);
  const target = id("daily-capture-" + content.at(-2)!.attrs!.captureId);
  const swipe = async (row: ReturnType<typeof id>) => {
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    const start = box.x + box.width * .55, y = box.y + 21;
    await page.mouse.move(start, y);
    await page.mouse.down();
    await page.mouse.move(start - 120, y + 3, { steps: 7 });
    await page.mouse.up();
    await page.mouse.move(0, 0);
  };
  await target.evaluate(el => {
    const initial = el.getBoundingClientRect().height;
    const observe = () => {
      if (!el.isConnected) return;
      const hidden = el.closest('[aria-hidden="true"]');
      const height = hidden?.getBoundingClientRect().height;
      if (height && height < initial - 1) document.body.dataset.collapsing = "yes";
      requestAnimationFrame(observe);
    };
    requestAnimationFrame(observe);
  });
  await swipe(target);
  await expect(id("undo-delete")).toBeInViewport();
  await expect(target).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-collapsing", "yes");
  await expect(rows).toHaveCount(30);
  await expect(id("daily-capture-" + content[1].attrs!.captureId)).toHaveCount(1);
  await id("undo-delete").click();
  await expect(target).toBeVisible();
  await expect(rows).toHaveCount(30);

  const mobile = info.project.name === "iphone";
  await id("nav-notes").click();
  if (mobile) await expectSettledMobilePage(page, "notes");
  const list = id(mobile ? "note-list" : "notes-overview");
  const bottom = list.getByRole("button", { name: /^Отпуск / }).last();
  await bottom.scrollIntoViewIfNeeded();
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(30);
  await swipe(bottom);
  await expect(id("undo-delete")).toBeInViewport({ ratio: .999 });
  if (mobile) await expect(id("create-note")).toBeInViewport({ ratio: 1 });
  await shot(page, info, "notes-long-list-undo");
  await id("undo-delete").click();
  if (mobile) await id("nav-search").click();
  await id(mobile ? "search-input" : "desktop-search-input").fill("Отпуск");
  const results = id("search-results");
  await swipe(results.getByRole("button", { name: /^Отпуск / }).last());
  await expect.poll(() => results.evaluate(el => el.scrollTop)).toBeGreaterThan(30);
  await expect(id("undo-delete")).toBeInViewport({ ratio: .999 });
  await shot(page, info, "search-long-list-undo");
  await id("undo-delete").click();
  await expect(results.getByRole("button", { name: /^Отпуск / })).toHaveCount(16);
});

test("An independent client waits for the file while neighbouring text stays confirmed through a retry", async ({ page, browser }, info) => {
  const box = page.getByTestId("daily-composer");
  const text = "Соседнее сообщение";
  const caption = "Утренний город";
  const picture = resolve("apps/web/public/brand/app-192.png");
  const send = async (label: string) => {
    await box.fill(label);
    await page.getByTestId("send-capture").click();
  };
  const status = (client: Page, label: string) =>
    client.getByTestId(/^daily-capture-/).filter({ hasText: label }).getByTestId(/^capture-status-/);
  await send(text);
  await expect(status(page, text)).toHaveAccessibleName("Синхронизировано");
  let allow = false;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let uploads = 0;
  await page.exposeFunction("allowUpload", async () => {
    if (!allow) return false;
    uploads++;
    await delayed;
    return true;
  });
  const inject = () => {
    const original = window.fetch;
    window.fetch = async function (input, init) {
      if (init?.method === "PUT" && String(input).includes("/api/v2/media/") &&
          !await (window as Window & typeof globalThis & { allowUpload(): Promise<boolean> }).allowUpload())
        return new Response(null, { status: 403 });
      return original.call(this, input instanceof URL ? input.href : input, init);
    };
  };
  await page.addInitScript(inject);
  await page.evaluate(inject);
  await page.getByTestId("capture-options").click();
  const pick = page.waitForEvent("filechooser");
  await page.getByTestId("pick-photo").click();
  await (await pick).setFiles(picture);
  await expect(page.getByTestId("draft-photo")).toBeVisible();
  await send(caption);
  await expect(status(page, caption)).toHaveAccessibleName("Нужен повтор");
  await expect(status(page, text)).toHaveAccessibleName("Синхронизировано");
  await expect.poll(async () => JSON.stringify((await notes(page))[0]?.content)).toContain(caption);
  await page.reload();
  await expect(status(page, caption)).toHaveAccessibleName("Нужен повтор", { timeout: 30000 });
  await expect(status(page, text)).toHaveAccessibleName("Синхронизировано");
  const mobile = info.project.name === "iphone";
  const profile = async () => {
    if (mobile) {
      await page.getByTestId("nav-search").click({ delay: 620 });
      await expectSettledMobilePage(page, "profile");
    } else await page.getByTestId("nav-profile").click();
  };
  await profile();
  await expect(page.getByTestId("sync-photo")).toContainText("Нет доступа");
  await page.getByTestId("sync-open-photo").click();
  await expect(noteEditor(page)).toContainText(text);
  await page.getByTestId(mobile ? "back-to-notes" : "nav-profile").click();
  await expect(page.getByTestId("sync-retry")).toBeVisible();
  const other = await browser.newContext({
    storageState: { cookies: await page.context().cookies(), origins: [] },
    viewport: page.viewportSize()!, colorScheme: "dark",
  });
  try {
    const client = await other.newPage();
    const invalidMarkup: string[] = [];
    client.on("console", msg => {
      if (msg.type() === "error" && msg.text().includes("In HTML")) invalidMarkup.push("invalid nesting");
    });
    await setBrowserDate(client, new Date(today + "T11:00:00"));
    const url = new URL("/doompile", page.url()).href;
    await client.goto(url);
    await expect(status(client, caption)).toHaveAccessibleName("Нужен повтор", { timeout: 30000 });
    await expect(status(client, text)).toHaveAccessibleName("Синхронизировано");
    await expect(client.getByTestId("inbox-count")).toHaveText("2");
    await expect(client.getByText("Нет фото", { exact: true })).toBeVisible();
    expect(invalidMarkup).toEqual([]);
    await shot(client, info, "receipt-missing");
    allow = true;
    const retry = page.getByTestId("sync-retry");
    await retry.evaluate((button: HTMLElement) => { button.click(); button.click(); });
    await expect(retry).toBeDisabled();
    await expect.poll(() => uploads).toBe(1);
    await expect(page.getByTestId("sync-photo")).toContainText("Отправляется");
    await retry.scrollIntoViewIfNeeded();
    await shot(page, info, "retry-photo-sending");
    release();
    await expect(retry).toBeEnabled();
    await expect(page.getByTestId("sync-photo")).toContainText("Последнее подтверждение");
    await expect(page.getByTestId("profile-save-status")).toHaveText("Синхронизировано");
    expect(uploads).toBe(1);
    await client.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(status(client, caption)).toHaveAccessibleName("Синхронизировано", { timeout: 30000 });
    await expect(status(client, text)).toHaveAccessibleName("Синхронизировано");
    await expect(client.getByTestId(/^daily-capture-/).filter({ hasText: caption }).getByTestId(/^photo-/)).toBeVisible();
    await shot(client, info, "receipt-present");
    await page.getByTestId("nav-daily").click();
    await expect(status(page, caption)).toHaveAccessibleName("Синхронизировано");
    await expect(page.getByTestId("inbox-count")).toHaveText("2");
  } finally {
    release();
    await other.close();
  }
});

test("An unsent original stays queued and recoverable from the profile while its message is in Trash", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = function (input, init) {
      if (init?.method === "PUT" && String(input).includes("/api/v2/media/") &&
          !sessionStorage.getItem("test-allow-photo"))
        return Promise.resolve(new Response(null, { status: 503 }));
      return original.call(this, input instanceof URL ? input.href : input, init);
    };
  });
  const title = "Снимок в дороге";
  const row = page.getByTestId(/^daily-capture-/).filter({ hasText: title });
  await id("capture-options").click();
  const pick = page.waitForEvent("filechooser");
  await id("pick-photo").click();
  await (await pick).setFiles(resolve("apps/web/public/brand/app-192.png"));
  await expect(id("draft-photo")).toBeVisible();
  await id("daily-composer").fill(title);
  await id("send-capture").click();
  await expect(row.getByTestId(/^capture-status-/)).toHaveAccessibleName("Нужен повтор");
  const box = (await row.boundingBox())!;
  const start = box.x + box.width * .7, y = box.y + 21;
  await page.mouse.move(start, y);
  await page.mouse.down();
  await page.mouse.move(start - 154, y + 3, { steps: 7 });
  await page.mouse.up();
  await expect(row).toHaveCount(0);
  if (info.project.name === "iphone") {
    await id("nav-search").click({ delay: 620 });
    await expectSettledMobilePage(page, "profile");
  } else await id("nav-profile").click();
  await expect(id("sync-photo")).toContainText("В корзине · 1");
  await expect(id("sync-open-photo")).toHaveCount(0);
  await id("sync-retry").scrollIntoViewIfNeeded();
  await shot(page, info, "unsent-trash");
  await id("trash").click();
  await page.getByTestId(/^restore-trash-/).click();
  await expect(id("sync-photo")).not.toContainText("В корзине");
  await expect(id("sync-open-photo")).toHaveCount(1);
  await page.evaluate(() => sessionStorage.setItem("test-allow-photo", "true"));
  const uploaded = page.waitForResponse(response => response.url().includes("/api/v2/media/") &&
    response.request().method() === "PUT" && response.ok());
  await id("sync-retry").click();
  const asset = (await uploaded).url().split("/").at(-1)!;
  await expect(id("profile-save-status")).toHaveText("Синхронизировано", { timeout: 15000 });
  await id("nav-daily").click();
  await expect(row.getByTestId("photo-" + asset)).toBeVisible();
  await expect(row.getByTestId(/^capture-status-/)).toHaveAccessibleName("Синхронизировано");
  await expect(id("inbox-count")).toHaveText("1");
});

test("Profile finds a former note in a long Trash and restores only that result", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const started = today + "T10:50:00Z";
  const labels = Array.from({ length: 12 }, (_, i) => i === 6 ? "Билеты в Тулу" : "Билет " + i);
  for (const title of labels) {
    const key = randomUUID();
    const response = await page.request.put("/api/v2/notes/" + key, { data: {
      baseRevision: 0,
      note: { id: key, title, preview: "", revision: 0, createdAt: started, updatedAt: started, deletedAt: null,
        content: { type: "doc", attrs: { editorVersion: 2, trashedAt: started, trashKind: "note" },
          content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] }] } },
    } });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  if (info.project.name === "iphone") {
    await id("nav-search").click({ delay: 620 });
    await expectSettledMobilePage(page, "profile");
  } else await id("nav-profile").click();
  await expect(id("trash")).toContainText("12");
  await id("trash").click();
  const matches = page.locator('[data-testid^="restore-trash-"]');
  await expect(matches).toHaveCount(12);
  const input = page.getByPlaceholder("Найти в корзине");
  await input.fill("Тулу");
  await expect(matches).toHaveCount(1);
  await expect(matches).toHaveAccessibleName("Восстановить Билеты в Тулу");
  await shot(page, info, "trash-search");
  await matches.click();
  await expect(matches).toHaveCount(0);
  await expect(id("trash")).toContainText("11");
  await expect.poll(async () => (await notes(page)).filter(n => !n.content.attrs?.trashedAt).map(n => n.title))
    .toEqual(["Билеты в Тулу"]);
});

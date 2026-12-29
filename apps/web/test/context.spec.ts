import { expect, type Page, type TestInfo } from "@playwright/test";
import { isolated as base } from "./isolated";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { strToU8, strFromU8, unzipSync, zipSync } from "fflate";
import type { Note } from "../../../packages/app/src/model";
import { setBrowserDate } from "./browser-date";
import { noteEditor, editorFrame, editorHistory, observeOpening, selectText, setAppTheme, expectSettledMobilePage, restoreFromTrash } from "./editor-helpers";

const day = "2030-05-15";
const notes = async (page: Page): Promise<Note[]> =>
  (await (await page.request.get("/api/v2/notes")).json()).notes;
const test = base.extend<{ workspace: Page }>({
  workspace: async ({ page }, use) => {
    await setBrowserDate(page, new Date(day + "T11:00:00"));
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("same key")) errors.push(message.text());
    });
    await page.goto("/doompile");
    await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
    await use(page);
    expect(errors).toEqual([]);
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
async function choosePhoto(page: Page) {
  const quick = page.getByTestId("quick-photo");
  if (await quick.isVisible()) await quick.click();
  else {
    await page.getByTestId("capture-options").click();
    await page.getByTestId("pick-photo").click();
  }
}

test("Inbox gestures act on the intended item and trash restores the actual note", async ({ workspace: page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const composer = id("daily-composer");
  const captures = page.locator('[data-testid^="daily-capture-"]');
  const message = (text: string) => captures.filter({ hasText: text });
  const send = async (value: string) => {
    await composer.fill(value);
    await id("send-capture").click();
    await expect(message(value)).toHaveCount(1);
  };
  const drag = async (text: string, dx: number) => {
    const row = message(text);
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    const start = box.x + box.width * (dx > 0 ? .2 : .58);
    await page.mouse.move(start, box.y + 21);
    await page.mouse.down();
    await page.mouse.move(start + dx, box.y + 23, { steps: 6 });
    if (dx > 0) await capture(page, info, "swipe-convert");
    if (dx < -100 && text === "Книжный на углу") await capture(page, info, "swipe-delete");
    await page.mouse.up();
    await page.mouse.move(0, 0);
  };
  await send("Забрать посылку");
  await send("Книжный на углу");
  await send("Идея для поездки");
  await capture(page, info, "compact-inbox");
  await drag("Книжный на углу", -37);
  await expect(id("swipe-left")).toHaveAccessibleName("Удалить");
  await expect(message("Книжный на углу")).toHaveCount(1);
  await drag("Забрать посылку", 155);
  await expect(id("swipe-left")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Забрать посылку" })).toHaveCount(1);
  await expect(message("Забрать посылку")).toHaveCount(0);
  const input = (await composer.boundingBox())!;
  await drag("Книжный на углу", -115);
  await expect(message("Книжный на углу")).toHaveCount(1);
  await expect(id("swipe-left")).toHaveAccessibleName("Удалить");
  await expect(id("confirm-remove-capture")).toHaveCount(0);
  await id("swipe-left").click();
  await expect(page.getByRole("dialog", { name: "Удалить сообщение?" })).toContainText("Книжный на углу");
  await expect(id("confirm-remove-capture")).toHaveAccessibleName("В корзину");
  await expect(id("cancel-remove-capture")).toHaveAccessibleName("Отмена");
  await capture(page, info, "confirm-remove-message");
  await id("confirm-remove-capture").click();
  await expect(message("Книжный на углу")).toHaveCount(0);
  await expect(id("undo-delete")).toHaveCount(0);
  expect((await composer.boundingBox())!.y).toBeCloseTo(input.y, 0);
  await expect(page.getByText("Перемещено в корзину", { exact: true })).toHaveCount(0);
  await restoreFromTrash(page, "Книжный на углу");
  await id("nav-daily").click();
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "daily");
  await expect(message("Книжный на углу")).toHaveCount(1);
  const idea = message("Идея для поездки");
  await idea.scrollIntoViewIfNeeded();
  if (info.project.name === "desktop") await idea.click({ button: "right" });
  else {
    const box = (await idea.boundingBox())!;
    await page.mouse.move(box.x + 55, box.y + 18);
    await page.mouse.down();
    await expect(id("promote-capture")).toBeVisible();
    await page.mouse.up();
  }
  await id("promote-capture").click();
  await expect(noteEditor(page)).toContainText("Идея для поездки");
  await back(page, info);
  await drag("Идея для поездки", -56);
  await expect(id("swipe-left")).toHaveAccessibleName("Удалить");
  await expect(id("confirm-remove-capture")).toHaveCount(0);
  await capture(page, info, "delete-button");
  await id("swipe-left").click();
  await expect(page.getByRole("dialog", { name: "Удалить заметку?" })).toContainText("Идея для поездки");
  await id("cancel-remove-capture").click();
  await expect(message("Идея для поездки")).toHaveCount(1);
  await expect(id("undo-delete")).toHaveCount(0);
  await drag("Идея для поездки", -49);
  await id("swipe-left").click();
  await expect(id("confirm-remove-capture")).toHaveAccessibleName("В корзину");
  await capture(page, info, "delete-owned-note");
  await id("confirm-remove-capture").click();
  await expect(message("Идея для поездки")).toHaveCount(0);
  await expect(id("undo-delete")).toHaveCount(0);
  // Wait for both sides on the server. A reload during the outgoing fetch
  // aborts it in WebKit and would exercise only the local archive.
  await expect.poll(async () => {
    const rows = await notes(page);
    const archived = rows.find((n) => n.title === "Идея для поездки" && n.content.attrs?.trashedAt);
    const daily = rows.find((n) => n.content.attrs?.dailyDate === day);
    return !!archived && !!daily && !daily.content.content?.some((n) => n.attrs?.noteId === archived.id);
  }).toBe(true);
  await page.reload();
  await expect(composer).toBeEditable({ timeout: 20000 });
  await id("nav-notes").click();
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "notes");
  await expect(page.locator('[data-testid^="note-"]').filter({ hasText: "Идея для поездки" })).toHaveCount(0);
  if (info.project.name === "iphone") {
    await id("nav-search").click({ delay: 620 });
    await expectSettledMobilePage(page, "profile");
  }
  await id("trash").click();
  const restore = page.getByRole("button", { name: "Восстановить Идея для поездки" });
  await expect(restore).toBeVisible();
  await capture(page, info, "trash");
  await restore.click();
  await expect(restore).toBeHidden();
  await id("nav-daily").click();
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "daily");
  await expect(message("Идея для поездки")).toHaveCount(1);
  await message("Идея для поездки").click();
  await expect(noteEditor(page)).toContainText("Идея для поездки");
});

test("A Daily with a checklist opens with the task and its message visible together", async ({ workspace: page }, info) => {
  const id = (name: string) => page.getByTestId(name);
  const title = "Забрать ключи";
  const message = "Кафе у воды\nРядом с остановкой";
  await id("add-task-" + day).click();
  await id("daily-task-input").fill(title);
  await id("save-daily-task").click();
  const task = page.getByRole("checkbox", { name: title, exact: true });
  await task.click();
  await expect(task).toBeChecked();
  await id("daily-composer").fill(message);
  await id("send-capture").click();
  await expect(page.locator('[data-testid^="daily-capture-"]')).toHaveCount(1);

  const bodyEditor = id("daily-day-" + day).frameLocator('iframe[title="Заметка дня"]').locator(".tiptap");
  await bodyEditor.locator(":scope > p").first().click();
  await expect(bodyEditor).toBeFocused();
  if (info.project.name === "desktop") {
    await expect(id("focus-composer")).toHaveCount(0);
    await id("daily-composer").click();
  } else {
    await expect(id("daily-composer")).toBeHidden();
    await expect(id("focus-composer")).toHaveAccessibleName("К вводу в Инбоксе");
    await id("focus-composer").click();
  }
  await expect(id("daily-composer")).toBeFocused();
  await expect(id("focus-composer")).toHaveCount(0);
  await observeOpening(page);
  await id("daily-open-note-" + day).click();
  const editor = noteEditor(page);
  await expect(editor.locator('li[data-checked="true"] p')).toHaveText(title);
  await expect(editor.locator("p").last()).toHaveText(message, { useInnerText: true });
  await expect(page.locator("body")).toHaveAttribute("data-opening", /Забрать ключи\s*Кафе у воды\nРядом с остановкой/);
  await expect(id("opening-text")).toHaveCount(0);
  await expect(editor).not.toBeFocused();
  const date = info.project.name === "desktop" ? page.getByRole("tab", { selected: true }) : id("document-day");
  await expect(date).toHaveText(/15 мая.*2030/);
  await capture(page, info, "daily-checklist-and-message");
  // The empty Daily body remains an editable line between tasks and captures.
  // Show writing guidance there only after the user touches that line.
  const body = editor.locator(":scope > p").first();
  const prompt = () => body.evaluate((el) => getComputedStyle(el, "::before").content);
  await expect.poll(prompt).not.toContain("для команд");
  await body.click();
  await expect.poll(prompt).toContain("для команд");
  await page.keyboard.insertText("Встретиться в 12");
  await expect(body).toHaveText("Встретиться в 12");
  await expect(editor.locator("p").last()).toHaveText(message, { useInnerText: true });
});

test("A long draft is visible through editor startup without a second editable copy", async ({ workspace: page }, info) => {
  const title = "План поездки";
  const body = [...Array.from({ length: 43 }, (_, i) => "День " + (i + 1)), "Смета"];
  await page.getByTestId("daily-composer").fill([title, ...body].join("\n"));
  await observeOpening(page);
  await page.getByTestId("expand-draft").click();
  const editor = noteEditor(page);
  await expect(editor.locator("h1")).toHaveText(title);
  await expect(page.getByTestId("expanded-draft")).toBeVisible();
  await expect(page.getByTestId("nav-bar")).toBeHidden();
  await expect(page.getByTestId("desktop-toggle-sidebar")).toBeHidden();
  await expect(page.getByTestId("desktop-new-tab")).toBeHidden();
  await expect(page.getByTestId("daily-composer")).toBeHidden();
  await expect(page.locator("body")).toHaveAttribute("data-opening", /День 43Смета/);
  await expect(page.getByTestId("opening-text")).toHaveCount(0);
  expect((await editor.locator("p").allTextContents()).filter(Boolean)).toEqual(body);
  const last = editor.locator("p").nth(body.length - 1);
  await expect(last).toBeInViewport({ ratio: 1 });
  if (info.project.name === "iphone" && !(await editor.evaluate((el) => document.activeElement === el))) {
    // Mobile WebKit can require a trusted gesture inside the frame. Tapping
    // below the document must resume the same sentence, even with no focus.
    const bottom = (await editor.locator("p").last().boundingBox())!;
    const scroller = (await editorFrame(page).locator(".editor-scroll").boundingBox())!;
    const y = bottom.y + bottom.height + 16;
    expect(y).toBeLessThan(scroller.y + scroller.height);
    await page.touchscreen.tap(bottom.x + 60, y);
  }
  await expect(editor).toBeFocused();
  await page.keyboard.insertText(" на неделю");
  await expect(last).toHaveText("Смета на неделю");
  await expect(editor.locator("h1")).toHaveText(title);
  expect(await notes(page)).toEqual([]);
  await page.getByTestId("create-draft-note").click();
  await expect(page.getByTestId("collapse-draft")).toHaveCount(0);
  await expect(last).toHaveText("Смета на неделю");

  // Close the pane so the cold path also runs on desktop. A 45-line note
  // is longer than the opening preview. Its end should appear before the
  // editor scrolls, and following a link should not summon the keyboard.
  if (info.project.name === "desktop") await page.getByRole("button", { name: "Закрыть вкладку " + title }).click();
  else await back(page, info);
  const clip = "Взять билеты";
  await page.getByTestId("daily-composer").fill(clip);
  await page.getByTestId("send-capture").click();
  await page.locator('[data-testid^="daily-capture-"]').filter({ hasText: clip }).click();
  await page.getByTestId("file-capture").click();
  await expect(page.locator('iframe[title="Редактор заметки"]')).toHaveCount(0);
  await observeOpening(page);
  await page.locator('[data-testid^="capture-target-"]').filter({ hasText: title }).click();
  await expect(page.locator("body")).toHaveAttribute("data-opening", /Смета на неделюВзять билеты/);
  await expect(editor.getByText(clip, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(editor).not.toBeFocused();
  await expect(page.getByTestId("opening-text")).toHaveCount(0);
});

test("Inbox accepts the next line without a second touch or focus change", async ({ workspace: page }, info) => {
  const box = page.getByTestId("daily-composer");
  const send = page.getByTestId("send-capture");
  const messages = page.locator('[data-testid^="daily-capture-"]');
  const labels = () => messages.evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
  const first = "Взять билет вечером";
  const second = "Проверить рейс 🧳";
  const draft = "Уточнить терминал";
  await box.fill(first);
  await box.evaluate((field) => {
    field.addEventListener("blur", () => field.setAttribute("data-lost-focus", "yes"), { once: true });
  });
  if (info.project.name === "iphone") await send.tap();
  else await send.click();
  // No fill, click or locator.press here. Any of them could refocus the field.
  await page.keyboard.insertText(second);
  await expect(box).toHaveValue(second);
  await expect(box).toBeFocused();
  await expect(box).not.toHaveAttribute("data-lost-focus", "yes");
  await expect.poll(labels).toEqual([first]);
  await page.keyboard.press("Control+Enter");
  await page.keyboard.insertText(draft);
  await expect(box).toHaveValue(draft);
  await expect.poll(labels).toEqual([second, first]);
  await expect(box).not.toHaveAttribute("data-lost-focus", "yes");
  await capture(page, info, "consecutive-messages");

  // When the user already left the field, sending must not summon a keyboard.
  await box.blur();
  if (info.project.name === "iphone") await send.tap();
  else await send.click();
  await expect.poll(labels).toEqual([draft, second, first]);
  await expect(box).not.toBeFocused();
  await expect(box).toHaveValue("");
});

test("The first inbox row stays in reach when a draft fills the phone keyboard viewport", async ({
  workspace: page,
}, info) => {
  const id = (name: string) => page.getByTestId(name);
  const input = id("daily-composer");
  const hint = page.getByText("Напиши, добавь фото или запиши голосовое.");
  const mobile = info.project.name === "iphone";
  const viewport = page.viewportSize()!;
  const recent = "Проверить время поезда";
  const draft = Array.from({ length: 10 }, (_, i) => `Пункт ${i + 1}`).join("\n");
  await expect(hint).toBeVisible();
  await input.fill("П");
  await expect(hint).toBeHidden();
  await input.clear();
  await expect(hint).toBeVisible();
  await input.focus();
  if (mobile) await page.setViewportSize({ width: 402, height: 484 });
  await input.fill(draft);
  await expect(hint).toBeHidden();
  await expect(id("expand-draft")).toBeInViewport({ ratio: 1 });
  if (mobile) await expect(id("calendar-week")).toBeHidden();
  await input.fill(recent);
  await id("send-capture").click();
  await expect(input).toHaveValue("");
  await expect(hint).toBeHidden();
  await input.fill(draft);
  await expect(page.getByRole("button", { name: recent, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(id("send-capture")).toBeInViewport({ ratio: 1 });
  await capture(page, info, "draft-with-previous-message");
  if (mobile) {
    // The press blurs the field before the click. Its target must stay put.
    await id("previous-day").click();
    await expect(id("daily-day-2030-05-14")).toBeVisible();
    await expect(input).toHaveValue("");
    await page.setViewportSize(viewport);
    await expect(id("calendar-week")).toBeVisible();
    await id(`date-${day}`).click();
  }
  await expect(input).toHaveValue(draft);
});

test("Filing two messages in the same note retains distinct, actionable rows", async ({ workspace: page }, info) => {
  const title = "Поездка в мае";
  const fragments = ["Спрошу про прокат в пятницу", "Забрать ключ в 16 часов"];
  const id = (name: string) => page.getByTestId(name);
  const rows = page.locator('[data-testid^="daily-capture-"]');
  const submit = async (text: string) => {
    await id("daily-composer").fill(text);
    await id("send-capture").click();
    const row = rows.filter({ hasText: text });
    await expect(row).toHaveCount(1);
    const key = (await row.getAttribute("data-testid"))!;
    await row.click();
    return id(key);
  };
  const pageLink = await submit(title);
  await id("promote-capture").click();
  await expect(noteEditor(page)).toContainText(title);
  await back(page, info);
  const filed = [];
  for (const fragment of fragments) {
    filed.push(await submit(fragment));
    await id("file-capture").click();
    await id("capture-note-search").fill(title);
    await page.locator('[data-testid^="capture-target-"]').click();
    await expect(noteEditor(page)).toContainText(fragment);
    await back(page, info);
  }
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "daily");
  await expect(rows.filter({ hasText: title })).toHaveCount(3);
  await capture(page, info, "filed-inbox");
  await expect(pageLink).toHaveAccessibleName(title);
  for (const [i, row] of filed.entries()) {
    await expect(row).toContainText(fragments[i]);
    await expect(row).toHaveAccessibleName(fragments[i] + ". В заметке «" + title + "»");
  }
  await filed[0].scrollIntoViewIfNeeded();
  const r = (await filed[0].boundingBox())!;
  await page.mouse.move(r.x + 45, r.y + r.height / 2);
  await page.mouse.down();
  await expect(id("remove-capture")).toHaveAccessibleName("Удалить фрагмент");
  await page.mouse.up();
  await id("remove-capture").click();
  const confirmation = page.getByRole("dialog", { name: "Удалить фрагмент?" });
  await expect(confirmation).toContainText(title);
  await expect(confirmation.getByText(fragments[0], { exact: true })).toBeVisible();
  await expect(id("confirm-remove-capture")).toHaveAccessibleName("В корзину");
  await id("confirm-remove-capture").click();
  await expect(filed[0]).toHaveCount(0);
  await expect(filed[1]).toHaveCount(1);
  await expect(pageLink).toHaveCount(1);
  await restoreFromTrash(page, fragments[0]);
  await id("nav-daily").click();
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "daily");
  await expect(filed[0]).toContainText(fragments[0]);
  await filed[0].click();
  const doc = noteEditor(page);
  for (const fragment of fragments) await expect(doc.getByText(fragment, { exact: true })).toHaveCount(1);
  await expect.poll(async () => (await notes(page)).some((n) => n.title === title &&
    fragments.every((text) => JSON.stringify(n.content).includes(text)))).toBe(true);
});

test("Task pages show all statuses, deadline and a persistent body without creating a day", async ({ workspace: page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  if (info.project.name === "iphone") {
    const viewport = page.viewportSize()!;
    // At this intermediate width the selected tab used to truncate Daily Inbox.
    await page.setViewportSize({ width: 362, height: 640 });
    const title = id("nav-daily-label");
    await expect(title).toHaveText("Daily Inbox");
    await expect(title.locator("..")).toHaveCSS("opacity", "1");
    await expect.poll(() => title.evaluate(el => el.clientWidth >= el.scrollWidth)).toBe(true);
    await page.setViewportSize(viewport);
  }
  await id("nav-tasks").click();
  await expect(id("tasks-all")).toHaveAttribute("aria-pressed", "true");
  await id("new-task").click();
  await id("task-title").fill("Купить билеты");
  await id("task-status-doing").click();
  await expect(id("task-status-doing")).toHaveAttribute("aria-pressed", "true");
  await id("choose-tomorrow").click();
  await id("add-task-source").click();
  await id("task-url").fill("https://example.org/train");
  await capture(page, info, "task-properties-sheet");
  await id("save-task").click();
  await id("new-task").click();
  await id("task-title").fill("Заполнить анкету");
  await id("save-task").click();
  const done = page.getByRole("checkbox", { name: "Заполнить анкету" });
  await done.click();
  await expect(done).toBeChecked();
  await expect(id("tasks-count")).toContainText("Готово1");
  await capture(page, info, "tasks-all");
  if (info.project.name === "iphone") {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 568 });
    const status = id("tasks-open").getByText("Открытые");
    await expect.poll(() => status.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect.poll(() => id("nav-tasks").evaluate(el => {
      const box = el.getBoundingClientRect();
      const icon = el.firstElementChild!;
      const frame = icon.getBoundingClientRect();
      const agent = document.querySelector('[data-testid="nav-agent"]')!.getBoundingClientRect();
      return Math.abs(agent.right - innerWidth + 16) < 1 && box.right <= agent.left &&
        frame.left >= box.left && frame.right <= box.right && frame.width >= 20 &&
        Number(getComputedStyle(icon).opacity) === 1;
    })).toBe(true);
    await capture(page, info, "tasks-narrow");
    await page.setViewportSize(viewport);
  }
  await id("tasks-open").click();
  await expect(done).toHaveCount(0);
  await id("tasks-all").click();
  await expect(done).toBeChecked();
  await page.getByRole("button", { name: "Открыть задачу Купить билеты" }).click();
  await expect(id("task-properties")).toContainText("В работе");
  await expect(id("task-properties")).toContainText("Завтра");
  await expect(id("task-external-source")).toHaveAccessibleName("Открыть example.org");
  await noteEditor(page).locator("p").last().click();
  await page.keyboard.insertText("Поезд до Выборга");
  await expect(noteEditor(page)).toContainText("Поезд до Выборга");
  await capture(page, info, "standalone-task");
  await expect.poll(async () => (await notes(page)).some((note) => note.preview.includes("Выборга"))).toBe(true);
  expect((await notes(page)).filter((note) => note.content.attrs?.dailyDate)).toHaveLength(0);
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 20000 });
  await id("nav-tasks").click();
  await expect(done).toBeChecked();
  await page.getByRole("button", { name: "Открыть задачу Купить билеты" }).click();
  await expect(noteEditor(page)).toContainText("Поезд до Выборга");
});

test("Search finds unopened checkboxes and task details, with one result per task", async ({
  workspace: page,
}, info) => {
  const id = (name: string) => page.getByTestId(name);
  const title = "Забрать ключи";
  const draft = id("daily-task-input");
  await id("add-task-" + day).click();
  await draft.fill(title);
  await id("save-daily-task").click();
  await expect(page.getByRole("checkbox", { name: title, exact: true })).toBeVisible();
  const search = async (term: string) => {
    const mobile = info.project.name === "iphone";
    if (mobile) await id("nav-search").click();
    const input = id(mobile ? "search-input" : "desktop-search-input");
    await input.click();
    await input.fill(term);
    const panel = id("search-results");
    await panel.getByTestId("scope-tasks").click();
    await expect(panel.getByRole("button", { name: "Открыть задачу " + title })).toHaveCount(1);
    return panel;
  };
  const panel = await search("ключи");
  await expect
    .poll(async () => (await notes(page)).filter((n) => !!n.content.attrs?.taskStatus).length)
    .toBe(0);
  await capture(page, info, "task-search-unopened");
  await panel.getByRole("button", { name: "Открыть задачу " + title }).click();
  const body = noteEditor(page);
  await body.locator("p").last().click();
  await page.keyboard.insertText("У консьержа");
  await expect(body).toContainText("У консьержа");
  await expect
    .poll(async () => (await notes(page)).filter((n) => n.preview.includes("консьержа")).length)
    .toBe(1);
  await id(info.project.name === "desktop" ? "nav-daily" : "back-to-notes").click();
  const details = await search("консьержа");
  await expect(details.getByText("У консьержа", { exact: true })).toBeVisible();
  await expect(details.getByRole("checkbox", { name: title })).toHaveCount(1);
  await details.getByRole("checkbox", { name: title }).click();
  await expect(details.getByRole("checkbox", { name: title })).toBeChecked();
  await capture(page, info, "task-search-details");
});

test("Queued photos keep the draft usable offline, retry a refused upload and send it once", async ({
  workspace: page,
}, info) => {
  const box = page.getByTestId("daily-composer");
  const rows = page.locator('[data-testid^="daily-capture-"]');
  const alert = page.getByTestId("save-error");
  const status = page.locator('[data-testid^="capture-status-"]');
  const count = page.getByTestId("inbox-count");
  const input = (await box.boundingBox())!;
  // Continue syncing the day while the media endpoint refuses uploads.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = function (input, init) {
      if (init?.method === "PUT" && String(input).includes("/api/v2/media/") &&
          !sessionStorage.getItem("test-allow-photo"))
        return Promise.resolve(new Response(null, { status: 503 }));
      return original.call(this, input instanceof URL ? input.href : input, init);
    };
  });
  const draft = "Ещё одна мысль";
  await page.context().setOffline(true);
  try {
    const choosing = page.waitForEvent("filechooser");
    await choosePhoto(page);
    await (await choosing).setFiles(resolve("apps/web/public/brand/app-192.png"));
    await expect(page.getByTestId("draft-photo")).toBeVisible();
    await page.getByTestId("send-capture").click();
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('[data-testid^="photo-"]')).toBeVisible();
    await box.fill(draft);
    await expect(status).toHaveAccessibleName("На устройстве");
    await expect(count).toHaveText("1");
    await expect(alert).toHaveCount(0);
    await capture(page, info, "photo-queued");
  } finally {
    await page.context().setOffline(false);
  }
  await expect(status).toHaveAccessibleName("Нужен повтор");
  await expect(alert).toHaveCount(0);
  await expect(count).toHaveText("1");
  await box.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("!");
  await expect(box).toHaveValue(draft + "!");
  await expect(page.getByTestId("send-capture")).toBeInViewport({ ratio: 1 });
  expect(Math.abs((await box.boundingBox())!.y - input.y)).toBeLessThan(3);
  await capture(page, info, "photo-retry");
  if (info.project.name === "iphone") {
    await page.getByTestId("nav-search").click({ delay: 620 });
    await expectSettledMobilePage(page, "profile");
  } else await page.getByTestId("nav-profile").click();
  await expect(page.getByTestId("sync-photo")).toContainText("Сервер не принял файл");
  await expect(page.getByTestId("sync-open-photo")).toHaveCount(1);
  await expect(page.getByTestId("sync-notes")).toContainText("Синхронизировано");
  await expect(page.getByTestId("sync-audio")).toContainText("Очередь пуста");
  await page.getByTestId("sync-retry").scrollIntoViewIfNeeded();
  await capture(page, info, "photo-profile");
  const uploaded = page.waitForResponse(response =>
    response.url().includes("/api/v2/media/") && response.request().method() === "PUT" && response.ok(),
  );
  await page.evaluate(() => sessionStorage.setItem("test-allow-photo", "true"));
  await page.getByTestId("sync-retry").click();
  const id = (await uploaded).url().split("/").at(-1)!;
  await expect(page.getByTestId("sync-photo")).toContainText("Последнее подтверждение");
  await expect(page.getByTestId("profile-save-status")).toHaveText("Синхронизировано");
  await capture(page, info, "photo-profile-confirmed");
  await page.getByTestId("nav-daily").click();
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "daily");
  await expect(status).toHaveAccessibleName("Синхронизировано");
  await expect(alert).toHaveCount(0);
  await expect(rows).toHaveCount(1);
  await expect(box).toHaveValue(draft + "!");
  await expect.poll(async () => {
    const daily = (await notes(page)).find((n) => n.content.attrs?.dailyDate === day);
    return daily?.content.content?.filter((item) => item.attrs?.photoId === id).length;
  }).toBe(1);
  await expect.poll(async () => (await page.request.get("/api/v2/media/" + id)).ok()).toBe(true);
});

test("Quick photos use their own footprint and a caption shares the row with the thumbnail", async ({ workspace: page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const rows = page.locator('[data-testid^="daily-capture-"]');
  for (const caption of ["", "Кафе у воды"]) {
    const choosing = page.waitForEvent("filechooser");
    await choosePhoto(page);
    await (await choosing).setFiles(resolve("apps/web/public/brand/app-192.png"));
    await expect(id("draft-photo")).toBeVisible();
    await expect(page.getByText("Напиши, добавь фото или запиши голосовое.")).toBeHidden();
    if (caption) await id("daily-composer").fill(caption);
    await id("send-capture").click();
    await expect(id("draft-photo")).toBeHidden();
    await expect(rows).toHaveCount(caption ? 2 : 1);
  }
  const image = rows.filter({ hasNotText: "Кафе у воды" });
  const captioned = rows.filter({ hasText: "Кафе у воды" });
  const thumbnail = image.locator('[data-testid^="photo-"]');
  await expect(thumbnail).toBeVisible();
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(100);
  await expect.poll(async () => (await image.boundingBox())!.width).toBeLessThan(140);
  await expect.poll(async () => (await captioned.boundingBox())!.height).toBeLessThan(96);
  await capture(page, info, "photos-together");
  // A wide shot should not get a square inbox frame.
  const choosing = page.waitForEvent("filechooser");
  await choosePhoto(page);
  const wide = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 240;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#b1d5ca";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await (await choosing).setFiles({ name: "wide.png", mimeType: "image/png", buffer: Buffer.from(wide, "base64") });
  await expect(id("draft-photo")).toBeVisible();
  await id("send-capture").click();
  await expect(rows).toHaveCount(3);
  const wideRow = rows.first();
  const widePhoto = wideRow.locator('[data-testid^="photo-"]');
  await expect.poll(async () => {
    const rect = await widePhoto.boundingBox();
    if (!rect) return false;
    const frame = await wideRow.boundingBox();
    return frame && rect.width > 220 && Math.abs(rect.width - rect.height * 2) <= 1 &&
      Math.abs(frame.width - rect.width) <= 1 && Math.abs(frame.height - rect.height) <= 1;
  }).toBe(true);
  await capture(page, info, "photos-wide");
  await widePhoto.click();
  await expect(id("promote-capture")).toBeVisible();
});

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
  if (info.project.name === "iphone") {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 340 });
    await composer.fill("Подпись к фото\n" + "Утренний маршрут и план прогулки. ".repeat(5));
    await expect.poll(async () => (await composer.boundingBox())!.width).toBeGreaterThan(180);
    await expect(id("send-capture")).toBeInViewport({ ratio: 1 });
    await expect(id("expand-draft")).toBeInViewport({ ratio: 1 });
    await expect(id("calendar-month")).toHaveText(/май 2030/i);
    await capture(page, info, "photo-small-keyboard");
    await page.setViewportSize(viewport);
  }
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
  // Hold the first image delivery inside the frame. Checking the dimensions
  // alone misses an opaque browser canvas covering the preview in dark mode.
  const delayPhoto = await page.addInitScript(() => {
    if (window === window.parent) return;
    const pending: MessageEventInit[] = [];
    const hold = (event: MessageEvent) => {
      if (event.source !== window.parent || event.data?.type !== "media-state" ||
          !document.documentElement?.hasAttribute("data-opening-photo")) return;
      // A stopped event can remain stopped when dispatched again in Chromium.
      pending.push({ data: event.data, origin: event.origin, source: event.source });
      document.documentElement.dataset.held = "true";
      event.stopImmediatePropagation();
    };
    window.addEventListener("message", hold, true);
    window.addEventListener("deliver-photo", () => {
      window.removeEventListener("message", hold, true);
      for (const message of pending) window.dispatchEvent(new MessageEvent("message", message));
      delete document.documentElement.dataset.held;
    }, { once: true });
  });
  await observeOpening(page);
  await id("promote-capture").click();
  await expect(page.locator("body")).toHaveAttribute("data-opening", /Утренний маршрут #прогулка/);
  const frame = page.locator('iframe[title="Редактор заметки"]:visible');
  const root = editorFrame(page).locator("html");
  await expect(root).toHaveAttribute("data-held", "true");
  await expect(root).toHaveAttribute("data-opening-photo", "");
  await expect(frame).toHaveCSS("opacity", "0");
  await expect(id("opening-text").locator("img")).toBeInViewport();
  await root.evaluate(() => window.dispatchEvent(new Event("deliver-photo")));
  await expect(root).not.toHaveAttribute("data-held", "true");
  await expect(root).not.toHaveAttribute("data-opening-photo", "");
  await expect(frame).toHaveCSS("opacity", "1");
  await delayPhoto.dispose();
  const figure = editorFrame(page).locator(".photo-block img");
  await expect(figure).toHaveAttribute("src", /^data:image\/png;base64,/);
  await expect(figure).toBeVisible();
  await expect(editorFrame(page).locator(".editor-scroll")).toHaveCSS("opacity", "1");
  await expect(id("opening-text")).toHaveCount(0);
  await capture(page, info, "photo-note");
  await back(page, info);
  await expect(captures.filter({ hasText: "#прогулка" })).toHaveCount(1);
  await composer.fill("https://example.org/route");
  await expect(composer).toHaveValue("https://example.org/route");
  await composer.press("Control+Enter");
  await expect(captures.filter({ hasText: "example.org" })).toHaveCount(1);
  await expect(composer).toHaveValue("");
  await expect(composer).toBeFocused();
  await captures.filter({ hasText: "example.org" }).click();
  await expect(id("capture-link")).toHaveAccessibleName("Открыть example.org");
  await id("edit-capture").click();
  await id("capture-edit-text").fill("https://example.org/walk #прогулка");
  await id("capture-save").click();
  await expect(captures.filter({ hasText: "/walk" })).toHaveCount(1);
  await setAppTheme(page, "dark");
  await capture(page, info, "inbox-dark");
  await captures.filter({ hasText: "/walk" }).click();
  await id("file-capture").click();
  await id("capture-note-search").fill("утренний");
  await capture(page, info, "file-message");
  await page.locator('[data-testid^="capture-target-"]').click();
  await expect(figure).toBeVisible();
  await expect(noteEditor(page)).toContainText("/walk");
  await back(page, info);
  await expect(captures.filter({ hasText: "Утренний маршрут" })).toHaveCount(2);
  await id("nav-tasks").click();
  const taskList = id("tasks-list");
  await expect(taskList).toContainText(message);
  await taskList.getByRole("button", { name: "Настроить задачу " + message }).click();
  await id("choose-tomorrow").click();
  await expect(id("task-important")).toHaveAccessibleName("Закрепить");
  await id("task-important").click();
  await expect(id("task-important")).toHaveAccessibleName("Открепить");
  await id("save-task").click();
  await id("task-filters").click();
  await id("tasks-upcoming").click();
  await expect(id("clear-task-date")).toBeVisible();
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
  await expect.poll(async () => JSON.stringify(await notes(page))).toContain("example.org/walk");
  await page.reload();
  await expect(composer).toBeEditable({ timeout: 45000 });
  await expect(captures).toHaveCount(2);
  await captures.first().click();
  await expect(noteEditor(page)).toContainText("example.org/walk");
});

test("Multiline paste in a blank document keeps the title, caret and single undo step", async ({
  workspace: page,
}, info) => {
  await page.getByTestId("nav-notes").click();
  await page.getByTestId("create-note").click();
  const editor = noteEditor(page);
  const frame = editorFrame(page);
  await expect(editor).toBeEditable({ timeout: 30000 });
  const paste = async (text: string) => {
    await editor.focus();
    await editor.evaluate((root, text) => {
      const transfer = new DataTransfer();
      transfer.setData("text/plain", text);
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: transfer });
      root.dispatchEvent(event);
    }, text);
  };
  const entry = "Следующий шаг\nОдна заметка. Одна хорошая идея.";
  await paste(entry);
  await expect(editor.locator("h1")).toHaveText("Следующий шаг");
  await expect(editor.locator("p").first()).toHaveText("Одна заметка. Одна хорошая идея.");
  await page.keyboard.insertText(" Ещё одна.");
  await expect(editor.locator("p").first()).toHaveText("Одна заметка. Одна хорошая идея. Ещё одна.");
  await capture(page, info, "plain-paste-light");
  const undo = frame.locator('[data-editor-action="undo"]');
  await editorHistory(page, "undo");
  await expect(editor.locator("p").first()).toHaveText("Одна заметка. Одна хорошая идея.");
  await editorHistory(page, "undo");
  await expect(editor).toHaveText("");
  await editorHistory(page, "redo");
  await expect(editor.locator("h1")).toHaveText("Следующий шаг");
  await selectText(page, "Одна хорошая идея.");
  await setAppTheme(page, "dark");
  await expect(undo).toBeEnabled();
  expect(await editor.evaluate(() => window.getSelection()?.toString())).toBe("Одна хорошая идея.");
  await expect(editor.locator("h1[data-placeholder='Начни с мысли…']")).toHaveCount(0);
  await capture(page, info, "plain-paste-dark");
  await editorHistory(page, "undo");
  const body = "Длинный первый абзац остаётся обычным текстом. ".repeat(5);
  await paste(body);
  await expect(editor.locator("h1")).toHaveCount(0);
  await expect(editor.locator("p").first()).toHaveText(body.trim());
  await capture(page, info, "plain-paste-paragraph");
});

test("An offline burst keeps each message separate and leaves the next draft intact", async ({
  workspace: page,
}, info) => {
  const box = page.getByTestId("daily-composer");
  const button = page.getByTestId("send-capture");
  const texts = ["Встреча в пятницу", "Ключи", "Ключи", "Велосипед 🚲"];
  const next = "Велосипед 🚲";
  await page.context().setOffline(true);
  try {
    await box.focus();
    for (const text of texts) {
      // No wait for the preceding write, animation or network response.
      if (info.project.name === "iphone") await box.focus();
      await page.keyboard.insertText(text);
      if (info.project.name === "iphone") await button.click();
      else await page.keyboard.press("Control+Enter");
    }
    if (info.project.name === "iphone") await box.focus();
    await page.keyboard.insertText(next);
    await expect(box).toHaveValue(next);
    for (const text of new Set(texts)) {
      const row = page.getByRole("button", { name: text, exact: true });
      await expect(row).toHaveCount(texts.filter((s) => s === text).length);
    }
    await capture(page, info, "inbox-quick-offline");
  } finally {
    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
  }
  await expect
    .poll(async () => {
      const daily = (await notes(page)).find((n) => n.content.attrs?.dailyDate === day);
      return daily?.content.content?.filter((item) => item.attrs?.captureId).length;
    }, { timeout: 30000 })
    .toBe(texts.length);
  await page.reload();
  await expect(box).toHaveValue(next, { timeout: 30000 });
  await expect(page.locator('[data-testid^="daily-capture-"]')).toHaveCount(texts.length);
});

test("A failed draft read can be retried without overwriting the saved inbox", async ({
  workspace: page,
}, info) => {
  const box = page.getByTestId("daily-composer");
  const text = "Сначала вернуть черновик";
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (typeof key === "string" && key.startsWith("doompile:drafts:") && key.endsWith(":text")) {
        this.transaction.addEventListener("complete", () => (document.body.dataset.draftSaved = "yes"));
      }
      return put.call(this, value, key);
    };
  });
  await box.fill(text);
  await expect(page.locator("body")).toHaveAttribute("data-draft-saved", "yes");
  await page.addInitScript(() => {
    const get = IDBObjectStore.prototype.get;
    Object.assign(window, {
      recoverDraft: () => {
        IDBObjectStore.prototype.get = get;
      },
    });
    IDBObjectStore.prototype.get = function (key) {
      if (typeof key === "string" && key.startsWith("doompile:drafts:") && key.endsWith(":text")) {
        throw new DOMException("Test unavailable", "InvalidStateError");
      }
      return get.call(this, key);
    };
  });
  await page.reload();
  const failure = page.getByRole("alert").filter({ hasText: "Не удалось открыть черновики" });
  await expect(failure).toBeVisible({ timeout: 45000 });
  await expect(box).not.toBeEditable();
  await capture(page, info, "draft-read-failed");
  await page.evaluate(() => (window as unknown as { recoverDraft(): void }).recoverDraft());
  await failure.getByRole("button", { name: "Повторить" }).click();
  await expect(box).toBeEditable();
  await expect(box).toHaveValue(text);
  await expect(failure).toHaveCount(0);
  await capture(page, info, "draft-read-recovered");
});

test("A failed local write keeps the inline task draft and a retry commits it exactly once", async ({
  workspace: page,
}, info) => {
  const title = "Забрать ключи";
  const draft = page.getByTestId("daily-task-input");
  await page.getByTestId("add-task-" + day).click();
  await draft.fill(title);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    Object.assign(window, {
      recoverDisk: () => {
        IDBObjectStore.prototype.put = original;
      },
    });
    IDBObjectStore.prototype.put = function (value, key) {
      if (typeof key === "string" && key.startsWith("doompile:v2:"))
        throw new DOMException("Test quota", "QuotaExceededError");
      return original.call(this, value, key);
    };
  });
  const button = page.getByTestId("save-daily-task");
  await button.click();
  // Next also keeps an empty live region for announcing route changes.
  const failure = page.getByRole("alert").filter({ hasText: /сохран/i });
  await expect(failure).toHaveCount(1);
  await expect(failure).toContainText("Не удалось сохранить на устройстве.");
  await expect(page.getByText("Не получилось сохранить.", { exact: false })).toHaveCount(0);
  await expect(failure).toBeVisible();
  await expect(draft).toHaveValue(title);
  await capture(page, info, "inline-task-local-error");
  await page.evaluate(() => (window as unknown as { recoverDisk(): void }).recoverDisk());
  await failure.getByRole("button", { name: "Повторить", exact: true }).click();
  await expect(draft).toHaveCount(0);
  await expect(failure).toHaveCount(0);
  const saved = page.getByRole("checkbox", { name: title, exact: true });
  await expect(saved).toHaveCount(1);
  await expect.poll(async () => JSON.stringify(await notes(page)), { timeout: 30000 }).toContain(title);
  await page.reload();
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
  await expect(draft).toHaveCount(0);
  await expect(saved).toHaveCount(1);
  await capture(page, info, "inline-task-recovered");
});

test("Bookmarks open after filing without changing the note or disclosing the address on load", async ({
  workspace: page,
}, info) => {
  const id = (name: string) => page.getByTestId(name);
  const target = "https://docs.example.org/start";
  const second = "https://data.example.org/2";
  const text = "Посмотреть " + target + " и " + second + ".";
  const destinations: string[] = [];
  await page.context().route("https://*.example.org/**", async (route) => {
    destinations.push(route.request().url());
    await route.fulfill({ contentType: "text/html", body: "<title>Локальная проверка</title>" });
  });
  await id("daily-composer").fill(text);
  await id("send-capture").click();
  await page.getByRole("button", { name: text, exact: true }).click();
  await expect(id("capture-link")).toContainText("docs.example.org");
  await expect(id("capture-link-2")).toContainText("data.example.org");
  await capture(page, info, "capture-sites");
  await id("promote-capture").click();
  const editor = noteEditor(page);
  await expect(editor).toContainText(text);
  const link = editor.getByRole("link", { name: target });
  const touch = info.project.use.hasTouch;
  if (touch) await link.tap();
  else await link.click();
  const go = editorFrame(page).getByRole("link", { name: "Открыть docs.example.org" });
  await expect(go).toBeInViewport();
  if (touch) {
    await expect(editor).not.toBeFocused();
    await expect(editor).toContainText(text);
  }
  await capture(page, info, "site-action");
  const normal = page.viewportSize()!;
  await page.setViewportSize({ ...normal, height: normal.height - 230 });
  await expect(go).toBeInViewport();
  await page.setViewportSize(normal);
  if (touch) await editorFrame(page).getByRole("button", { name: "Закрыть ссылку" }).tap();
  else await page.keyboard.press("Escape");
  await expect(go).toBeHidden();
  if (touch) await link.tap();
  else await link.click();
  await expect(go).toBeVisible();
  expect(destinations).toEqual([]);
  const opened = page.context().waitForEvent("page", { timeout: 8000 });
  if (touch) await go.tap();
  else await go.click();
  const other = await opened;
  await other.waitForLoadState("domcontentloaded");
  expect(other.url()).toEqual(target);
  expect(await other.evaluate(() => window.opener === null)).toBe(true);
  await other.close();
  expect(destinations).toEqual([target]);
  await expect(editor).toContainText(text);
  await expect
    .poll(async () => (await notes(page)).filter((n) => !n.content.attrs?.dailyDate).length)
    .toBe(1);
});

test("Scheduled meetings share the previous brief while keeping separate editable notes", async ({
  workspace: page,
}, info) => {
  const id = (name: string) => page.getByTestId(name);
  await id("add-meeting-" + day).click();
  await expect(page.getByRole("dialog", { name: "Новая встреча" })).toHaveCount(1);
  await expect(id("nav-daily").locator("xpath=ancestor::*[@inert]")).toHaveCount(1);
  const meetingName = "Планирование недели";
  await id("meeting-title").pressSequentially(meetingName);
  await expect(id("meeting-title")).toHaveValue(meetingName);
  await id("meeting-time").fill("1030");
  await id("meeting-repeat").click();
  await id("repeat-weekly").click();
  await id("meeting-add-agenda").click();
  const address = "https://call.example.org/planning";
  await id("meeting-agenda").fill("Что изменилось в проекте?\n" + address);
  await capture(page, info, "meeting-schedule");
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: viewport.width, height: 456 });
  await expect
    .poll(async () => {
      const field = await id("meeting-agenda").boundingBox();
      const submit = await id("meeting-save").boundingBox();
      return Boolean(field && submit && field.y >= 50 && field.y + field.height <= submit.y);
    })
    .toBe(true);
  await expect(id("meeting-agenda")).toBeFocused();
  await capture(page, info, "meeting-short-viewport");
  await page.setViewportSize(viewport);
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
  await expect(editor).not.toContainText(address);
  const checkClock = async () => {
    await expect(id("meeting-context-time")).toContainText("10:30");
    for (const key of ["meeting-context-date", "meeting-context-time"]) {
      const field = id(key);
      await expect(field).toBeInViewport();
      await expect
        .poll(() =>
          field.evaluate((el) => {
            const edit = el.closest('[data-testid="edit-event"]')!;
            return (
              el.scrollWidth <= el.clientWidth + 1 &&
              el.getBoundingClientRect().right <= edit.getBoundingClientRect().right + 1
            );
          }),
        )
        .toBe(true);
    }
  };
  await checkClock();
  if (info.project.name === "iphone") {
    const normal = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 590 });
    await checkClock();
    await capture(page, info, "meeting-tight");
    await page.setViewportSize(normal);
    await checkClock();
  }
  await id("meeting-links").click();
  await expect(id("meeting-url")).toContainText(address);
  await capture(page, info, "meeting-room");
  await page.keyboard.press("Escape");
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
  if (info.project.name === "iphone") await id("calendar-toggle").click();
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
  await id("note-more").click();
  await id("schedule-note").click();
  await id("meeting-title").fill("Проверка сметы");
  await id("meeting-add-agenda").click();
  const added = "Запросить цены у поставщиков";
  await id("meeting-agenda").fill(added);
  await id("meeting-save").click();
  await expect(id("edit-event")).toBeVisible();
  await expect(editor.locator(".meeting-notes")).toContainText("Подготовить смету");
  await expect(editor.locator(".meeting-notes")).toContainText(added);
  await expect
    .poll(
      async () =>
        (await notes(page)).filter(
          (note) => note.title === "Проверка сметы" && JSON.stringify(note.content).includes(added),
        ).length,
      { timeout: 15000 },
    )
    .toBe(1);
  await capture(page, info, "meeting-retained-rescheduled");
});

test("Task, search and filed messages open their own blocks inside a long document", async ({
  page,
}, info) => {
  const id = (key: string) => page.getByTestId(key);
  const mobile = info.project.name === "iphone";
  const title = "Весенняя поездка";
  const noteId = crypto.randomUUID();
  const now = new Date().toISOString();
  const task = "Записаться на экскурсию";
  const match = "Встретиться у фонтана";
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const filler = Array.from({ length: 35 }, (_, i) => paragraph("Вариант маршрута " + (i + 1)));
  const note = {
    id: noteId,
    title,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    content: {
      type: "doc",
      attrs: { editorVersion: 2 },
      content: [
        { ...paragraph(title), type: "heading", attrs: { level: 1 } },
        ...filler,
        paragraph(match),
        ...filler,
        {
          type: "taskList",
          content: [{ type: "taskItem", attrs: { checked: false }, content: [paragraph(task)] }],
        },
        ...filler,
      ],
    },
  };
  const result = await page.request.put("/api/v2/notes/" + noteId, { data: { note, baseRevision: 0 } });
  expect(result.ok()).toBe(true);
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("nav-tasks").click();
  await id("tasks-list")
    .getByRole("button", { name: "Открыть источник " + title })
    .click();
  const editor = noteEditor(page);
  const checkLocation = async (label: string) => {
    const target = editor.locator("p").filter({ hasText: label });
    await expect(target).toBeInViewport({ ratio: 0.95, timeout: 15000 });
    await expect(editor).not.toBeFocused();
    expect(await editor.evaluate((el) => el.closest(".editor-scroll")!.scrollTop)).toBeGreaterThan(300);
  };
  await checkLocation(task);
  await capture(page, info, "task-location");
  if (mobile) {
    await id("back-to-notes").click();
    await id("nav-search").click();
  } else {
    // A hit in a previously focused tab must reveal the match without
    // resuming the old caret, which may be many screens away.
    await editor.focus();
    await expect(editor).toBeFocused();
  }
  const input = id(mobile ? "search-input" : "desktop-search-input");
  await input.click();
  await input.fill("фонтана");
  await id("search-results")
    .getByTestId("result-" + noteId)
    .click();
  await checkLocation(match);
  await capture(page, info, "search-location");
  expect((await notes(page))[0].revision).toBe(1);
  if (mobile) await id("back-to-notes").click();
  await id("nav-daily").click();
  const last = "Купить билеты на поезд";
  await id("daily-composer").fill(last);
  await id("send-capture").click();
  const row = page.locator('[data-testid^="daily-capture-"]').first();
  await row.click();
  await id("file-capture").click();
  await id("capture-target-" + noteId).click();
  await checkLocation(last);
  await back(page, info);
  await row.click();
  await checkLocation(last);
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
    }),
  );
  const telegram = Buffer.from(
    zipSync({
      "chats/5/files/Other.txt": strToU8("Вложение из другого чата"),
      "voice_messages/1.ogg": new Uint8Array(await readFile(resolve("apps/web/test/fixtures/telegram.ogg"))),
      "result.json": strToU8(
        JSON.stringify({
          type: "saved_messages",
          id: 10,
          messages: [
            { type: "message", id: 3, date: day + "T09:00:00", text: "Запись на ходу" },
            {
              type: "message",
              id: 4,
              date: day + "T09:01:00",
              media_type: "voice_message",
              file: "voice_messages/1.ogg",
              text: "",
            },
          ],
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
  const writes: string[] = [];
  page.on("request", (req) => {
    if (req.method() === "PUT" && req.url().includes("/api/v2/media/"))
      writes.push(req.headers()["content-type"]);
  });
  const load = () =>
    id("import-files").setInputFiles([
      { name: "Notion.zip", mimeType: "application/zip", buffer: archive },
      { name: "Work.ics", mimeType: "text/calendar", buffer: schedule },
      { name: "Telegram.zip", mimeType: "application/zip", buffer: telegram },
    ]);
  await id("settings-transfers").click();
  await load();
  const preview = id("import-preview");
  await expect(preview).toContainText("Заметки · 2", { timeout: 20000 });
  for (const name of ["Встречи", "Голосовые", "Фото"]) await expect(preview).toContainText(name + " · 1");
  await expect(preview).toContainText("Сообщения · 2");
  expect(writes).toEqual([]);
  expect(await notes(page)).toEqual([]);
  await id("import-warnings").click();
  await expect(preview).toContainText("только «Избранное», его фото и голосовые");
  await expect(preview).not.toContainText("Other.txt");
  await id("import-confirm").scrollIntoViewIfNeeded();
  await capture(page, info, "import-preview");
  await id("import-confirm").click();
  await expect(id("transfer-status")).toContainText("Добавлено на устройство · 5", { timeout: 15000 });
  await expect.poll(async () => (await notes(page)).length, { timeout: 20000 }).toBe(4);
  expect(JSON.stringify(await notes(page))).not.toContain("Вложение из другого чата");
  await load();
  await expect(preview).toContainText("Уже есть · 5");
  await expect.poll(() => writes.filter((type) => type === "audio/mp4").length).toBe(1);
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
  const recording = Object.keys(output).find((file) => file.startsWith("media/") && file.endsWith(".m4a"))!;
  expect(strFromU8(output[recording].slice(4, 8))).toBe("ftyp");
  expect(output[recording].length).toBeGreaterThan(1900);
  const filename = Object.keys(output).find((file) => file.startsWith("media/") && file !== recording)!;
  expect(markdown).toContain("(../" + filename + ")");
  expect(output[filename].byteLength).toBeGreaterThan(100);
  expect(strFromU8(output["calendar.ics"])).toContain("RRULE:FREQ=WEEKLY");
  await id("nav-daily").click();
  await expect(page.getByText("Запись на ходу", { exact: true })).toBeVisible();
  const voice = page.getByRole("button", { name: /^Воспроизвести голосовое сообщение,/ });
  await expect(voice).toHaveCount(1);
  await voice.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
  await expect(voice).toBeInViewport({ ratio: 1 });
  await capture(page, info, "imported-messages");

  // Watch the real off-DOM player. A changed icon alone doesn't prove the
  // browser decoded the file, and a short recording can end before a poll.
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      this.addEventListener(
        "ended",
        () => {
          if (this.currentSrc.startsWith("blob:")) document.body.dataset.voiceEnd = String(this.currentTime);
        },
        { once: true },
      );
      return play.call(this);
    };
  });
  await page.context().setOffline(true);
  try {
    await voice.click();
    await expect
      .poll(() => page.evaluate(() => Number(document.body.dataset.voiceEnd || 0)), {
        timeout: 10000,
      })
      .toBeGreaterThan(1);
  } finally {
    await page.context().setOffline(false);
  }
  await expect(page.locator('[data-testid^="event-"]').first()).toContainText("Синхронизация");
  if (info.project.name === "desktop") {
    const original = page.viewportSize()!;
    const week = page.getByText("В ближайшие 7 дней", { exact: true });
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(week).toBeVisible();
    await capture(page, info, "daily-desktop-1024");
    const chrome = 1024 - Math.round((await id("daily-columns").boundingBox())!.width);
    await page.setViewportSize({ width: chrome + 679, height: 768 });
    await expect(week).toBeHidden();
    await id("desktop-toggle-sidebar").click();
    await expect(week).toBeVisible();
    await id("desktop-toggle-sidebar").click();
    await page.setViewportSize(original);
    await expect(week).toBeVisible();
  }
  await id("nav-tasks").click();
  await id("new-task").click();
  await id("task-title").pressSequentially("Обычная задача");
  await id("task-title").press("Enter");
  await expect(page.getByRole("checkbox", { name: "Обычная задача" })).toHaveCount(1);
  await id("task-filters").click();
  await id("tasks-by-note").click();
  await expect(id("task-group-" + parent.id)).toHaveText(/Проект/);
  await expect(id("task-group-standalone")).toBeVisible();
  await capture(page, info, "tasks-by-note");
  await id("task-group-" + parent.id).click();
  const task = page.getByRole("checkbox", { name: "Согласовать срок" });
  await expect(task).toBeHidden();
  await id("search-tasks").click();
  await id("task-query").fill("Проект");
  await expect(task).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Обычная задача" })).toHaveCount(0);
});

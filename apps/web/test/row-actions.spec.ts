import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import manifest from "../../../package.json";
import { meetingDocument } from "../../../packages/app/src/agenda";
import { dailyNoteId, quickCaptureNode, voiceCaptureNode } from "../../../packages/app/src/daily";
import type { Note } from "../../../packages/app/src/model";
import { pageDocument } from "../../../packages/app/src/task-pages";
import { setBrowserDate } from "./browser-date";
import { isolated as test } from "./isolated";
import { restoreFromTrash } from "./editor-helpers";

const day = "2030-05-15";
const startedAt = day + "T11:00:00Z";
async function seed(page: Page, id: string, title: string, content: Note["content"]) {
  const note = { id, title, preview: "", content, revision: 0, createdAt: startedAt, updatedAt: startedAt, deletedAt: null };
  const result = await page.request.put("/api/v2/notes/" + id, { data: { baseRevision: 0, note } });
  expect(result.ok()).toBe(true);
}
async function open(page: Page) {
  await setBrowserDate(page, new Date(day + "T11:00:00"));
  await page.goto("/doompile");
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
}
async function drag(page: Page, row: Locator, points: [number, number][], fraction = .5) {
  await row.scrollIntoViewIfNeeded();
  const box = (await row.boundingBox())!;
  const x = box.x + box.width * fraction, y = box.y + box.height * .5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const [dx, dy] of points) await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}
const selectedText = (page: Page) => page.evaluate(() => window.getSelection()?.toString() ?? "");

test("Holding anywhere on a task opens actions once, and deleting restores only the chosen item", async ({ page }, info) => {
  const title = "Согласовать договор";
  const sibling = "Проверить бюджет";
  const taskId = randomUUID();
  const dayId = dailyNoteId(day);
  const own = randomUUID();
  const doc = { type: "doc", attrs: { editorVersion: 2, dailyDate: day }, content: [
    { type: "taskList", attrs: { dailyTasks: true }, content: [
      { type: "taskItem", attrs: { taskId, checked: false },
        content: [{ type: "paragraph", content: [{ type: "text", text: title, marks: [{ type: "bold" }] }] }] },
      { type: "taskItem", attrs: { taskId: randomUUID(), checked: false },
        content: [{ type: "paragraph", content: [{ type: "text", text: sibling }] }] },
    ] },
    { type: "paragraph", content: [{ type: "text", text: "Не потерять записи за день" }] },
  ] };
  await seed(page, dayId, "", doc);
  await seed(page, own, "Подготовить отчёт", pageDocument("Подготовить отчёт", { taskOnly: true }));
  await open(page);
  const id = (value: string) => page.getByTestId(value);
  const shot = (name: string) => page.screenshot({ path: info.outputPath(name + ".png"), scale: "css" });
  const taskKey = dayId + "/" + taskId;
  async function hold(row: Locator, name: string) {
    await row.click({ trial: true });
    const box = (await row.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(id("row-delete")).toBeVisible();
    await expect(id("row-task-edit")).toBeVisible();
    await page.mouse.move(x + 5, y + 4);
    // Releasing well past the previous 400 ms suppression window must
    // neither navigate nor activate a button in the newly opened menu.
    await page.waitForTimeout(800);
    await shot(name + "-held");
    await page.mouse.up();
    await expect(id("row-menu")).toBeInViewport({ ratio: 1 });
    await expect(id("note-more")).toHaveCount(0);
    await expect(id("save-task")).toHaveCount(0);
    await expect(id("confirm-delete-note")).toHaveCount(0);
    await shot(name + "-released");
  }
  const check = () => page.getByRole("checkbox", { name: title, exact: true });
  await hold(check(), "daily-check");
  await id("row-task-edit").click();
  await expect(id("save-task")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(check()).not.toBeChecked();
  const dailyLink = id("daily-task-" + taskKey);
  await drag(page, dailyLink, [[-28, 1], [-180, 8]], .86);
  const remove = id("swipe-left");
  await expect(remove).toHaveAccessibleName("Удалить");
  await expect(check()).not.toBeChecked();
  await expect(id("confirm-delete-note")).toHaveCount(0);
  await shot("delete-revealed");
  await remove.click();
  await shot("delete-confirmation");
  await id("cancel-delete-note").click();
  await expect(check()).not.toBeChecked();
  await id("nav-tasks").click();
  const item = id("open-task-" + taskKey);
  await hold(id("edit-task-" + taskKey), "list-date");
  await id("row-delete").click();
  await expect(page.getByRole("dialog")).toContainText(title);
  await id("confirm-delete-note").click();
  await expect(item).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: sibling, exact: true })).toBeVisible();
  const list = async (): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
  await expect.poll(async () => (await list()).find(n => n.id === taskId)?.content.attrs?.trashKind).toBe("checklist");
  await expect.poll(async () => (await list()).find(n => n.id === dayId)?.content.content?.[0].content?.length).toBe(1);
  await restoreFromTrash(page, title);
  await expect.poll(async () => (await list()).find(n => n.id === dayId)?.content).toEqual(doc);
  await id("nav-tasks").click();
  await expect(item).toBeVisible();
  const separate = id("open-task-" + own);
  await drag(page, separate, [[-38, 0], [-95, 4]], .9);
  await remove.click();
  await id("confirm-delete-note").click();
  await expect(separate).toHaveCount(0);
  await id("tasks-view-board").click();
  await hold(id("board-task-" + taskKey), "board");
  await id("row-delete").click();
  await id("cancel-delete-note").click();
  await id("board-task-" + taskKey).click();
  await expect(id("note-more")).toBeVisible();
});

test("Settings group real controls in both themes and keep the system preference explicit", async ({ page }, info) => {
  await open(page);
  const id = (value: string) => page.getByTestId(value);
  const mobile = info.project.name === "iphone";
  await page.emulateMedia({ colorScheme: "light" });
  if (mobile) await id("nav-search").click({ delay: 660 });
  else await id("nav-profile").click();
  const profile = id("settings-page");
  await expect(profile.getByRole("heading", { name: "Doompile" })).toHaveCount(0);
  await expect(profile.locator("img")).toHaveCount(0);
  const version = profile.getByTestId("settings-version");
  await expect(version).toHaveText("Версия " + manifest.version);
  await expect(profile.getByTestId("people-button")).toBeVisible();
  await expect(profile.getByTestId("trash")).toBeVisible();
  await expect(id("settings-sync")).toHaveAttribute("aria-expanded", "false");
  await expect(id("profile-save-status")).toHaveText("Синхронизировано");
  await expect(id("settings-sync")).toHaveAccessibleName("Заметки и файлы · Синхронизировано");
  const appearance = id("settings-appearance");
  await expect(appearance).toContainText("Как в системе");
  for (const state of ["light", "dark"]) {
    await page.screenshot({ path: info.outputPath("settings-" + state + ".png"), scale: "css" });
    await appearance.click();
    await expect(profile).toBeHidden();
    await expect(id(state === "light" ? "system-theme" : "dark-theme")).toBeChecked();
    await page.screenshot({ path: info.outputPath("appearance-" + state + ".png"), scale: "css" });
    const theme = state === "light" ? "dark-theme" : "system-theme";
    await id(theme).click();
    await expect(id(theme)).toBeChecked();
    await expect(id("light-theme")).not.toBeChecked();
    if (mobile) await id("settings-back").click();
    else await page.keyboard.press("Escape");
    await expect(appearance).toContainText(state === "light" ? "Тёмная" : "Как в системе");
  }
  await id("settings-agents").click();
  await expect(id("settings-agent-threads")).toBeVisible();
  await expect(id("settings-agent-controls")).toBeVisible();
  await expect(id("settings-complaint")).toBeVisible();
  await page.screenshot({ path: info.outputPath("agents.png"), scale: "css" });
  await id("settings-agent-identity").click();
  await expect(id("agent-save-identity")).toBeVisible();
  await id("agent-back").click();
  await expect(id("agent-panel")).toHaveCount(0);
  await id("settings-agent-clients").click();
  await expect(id("agent-new-mcp")).toBeVisible();
  await id("agent-back").click();
  await expect(id("agent-panel")).toHaveCount(0);
  await id("settings-back").click();
  await id("settings-sync").click();
  await expect(id("sync-audio")).toBeVisible();
  await id("settings-sync").click();
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 640 });
    await version.scrollIntoViewIfNeeded();
    await expect(version).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("settings-narrow.png"), scale: "css" });
  }
  await id("settings-transfers").click();
  await expect(id("select-import")).toBeVisible();
  await id("import-files").setInputFiles({ name: "План.md", mimeType: "text/markdown", buffer: Buffer.from("# План") });
  await expect(id("import-preview")).toBeVisible({ timeout: 20000 });
  await id("settings-back").click();
  await expect(id("select-import")).toBeHidden();
  await id("settings-transfers").click();
  await expect(id("import-preview")).toBeVisible();
  await page.screenshot({ path: info.outputPath("transfer.png"), scale: "css" });
  await id("settings-back").click();
  await id("people-button").click();
  await expect(id("person-search")).toBeVisible();
});

test("An exposed action and a confirmation cannot delete a message edited in another tab", async ({ page }) => {
  const message = randomUUID();
  const initial = "Взять билет";
  await seed(page, dailyNoteId(day), "", {
    type: "doc", attrs: { editorVersion: 2, dailyDate: day }, content: [quickCaptureNode(message, initial, startedAt)],
  });
  await open(page);
  const id = (value: string) => page.getByTestId(value);
  const row = id("daily-capture-" + message);
  const other = await page.context().newPage();
  try {
    await open(other);
    const change = async (text: string) => {
      await other.bringToFront();
      await other.getByTestId("daily-capture-" + message).press("Shift+F10");
      await other.getByTestId("edit-capture").click();
      await other.getByTestId("capture-edit-text").fill(text);
      await other.getByTestId("capture-save").click();
      await expect(other.getByTestId("daily-capture-" + message)).toContainText(text);
      await page.bringToFront();
      await expect(row).toContainText(text, { timeout: 15000 });
    };
    await page.bringToFront();
    await expect(row).toContainText(initial);
    await drag(page, row, [[-130, 0]], .68);
    await expect(id("swipe-left")).toHaveAccessibleName("Удалить");
    await expect(id("confirm-remove-capture")).toHaveCount(0);
    await change("Взять два билета");
    await expect(id("swipe-left")).toHaveCount(0);
    await row.press("Shift+F10");
    await id("remove-capture").click();
    const confirm = id("confirm-remove-capture");
    await expect(confirm).toBeVisible();
    const updated = "Поездка перенесена";
    await change(updated);
    if (await confirm.isVisible() && await confirm.isEnabled()) await confirm.click();
    await expect(row).toContainText(updated);
    await expect(id("undo-delete")).toHaveCount(0);
    await page.reload();
    await expect(row).toContainText(updated, { timeout: 30000 });
  } finally {
    await other.close();
  }
});

test("Task checks keep the full 44px target and let a swipe take precedence at 320px", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const today = { id: randomUUID(), title: "Позвонить", date: day };
  const late = { id: randomUUID(), title: "Отправить", date: "2030-05-14" };
  const other = { id: randomUUID(), title: "Написать", date: null };
  for (const task of [today, late, other]) {
    await seed(page, task.id, task.title, pageDocument(task.title, { taskOnly: true, taskDeadline: task.date }));
  }
  await open(page);
  const id = (v: string) => page.getByTestId(v);
  for (const task of [today, late, other]) {
    const library = task === other;
    if (task === late) await id("overdue-tasks").click();
    if (library) await id("nav-tasks").click();
    const list = id(library ? "tasks-list" : task === late ? "overdue-list" : "daily-scroll");
    const check = list.getByRole("checkbox", { name: task.title, exact: true });
    const text = list.getByTestId((library ? "open-task-" : "daily-task-") + task.id);
    await check.scrollIntoViewIfNeeded();
    await text.click({ trial: true });
    await expect(check).toBeInViewport({ ratio: 1 });
    const box = (await check.boundingBox())!;
    expect(box).toMatchObject({ x: library ? 10 : 9, width: 44, height: 44 });
    expect((await text.boundingBox())!.x).toBe(library ? 59 : 53);
    expect(await check.evaluate(el => {
      const { x, y } = el.getBoundingClientRect();
      return [1, 10, 43].every(dx => [1, 22, 43].every(dy => el.contains(document.elementFromPoint(x + dx, y + dy))));
    })).toBe(true);
    await page.mouse.move(160, 6);
    await page.screenshot({ path: info.outputPath("edge-" + (library ? "library" : task === late ? "late" : "daily") + ".png"), scale: "css" });
    for (const side of ["right", "left"]) {
      if (side === "right") await drag(page, check, [[110, 0]], 4 / box.width);
      else await drag(page, text, [[-110, 0]], .8);
      const action = id("swipe-" + side);
      await expect(action).toHaveAccessibleName(side === "right" ? "Закрепить" : "Удалить");
      await expect(check).not.toBeChecked();
      await text.press("Escape");
      await expect(action).toHaveCount(0);
      await expect.poll(async () => (await check.boundingBox())!.x).toBe(box.x);
    }
    const hit = async (dx: number) => {
      await text.click({ trial: true });
      const { x, y } = (await check.boundingBox())!;
      if (info.project.use.hasTouch) await page.touchscreen.tap(x + dx, y + 22);
      else await page.mouse.click(x + dx, y + 22);
    };
    await hit(4);
    if (task === today) {
      await expect(check).toBeChecked();
      await hit(42);
      await expect(check).not.toBeChecked();
    } else {
      await expect.poll(async () => {
        const { notes } = await (await page.request.get("/api/v2/notes")).json();
        return notes.find((n: Note) => n.id === task.id)?.content.attrs?.taskStatus;
      }).toBe("done");
    }
    await expect(id(library ? "nav-tasks" : "nav-daily")).toHaveAttribute("aria-selected", "true");
    await expect(id("save-task")).toHaveCount(0);
    await expect(id("swipe-right")).toHaveCount(0);
    await expect(id("swipe-left")).toHaveCount(0);
  }
});

test("Daily task controls and meetings reveal commands without opening, toggling or scrolling", async ({ page }, info) => {
  const task = "Проверить срок";
  const title = "Сверить смету";
  const event = randomUUID();
  const message = randomUUID();
  await seed(page, event, title, meetingDocument(event, { title, date: day, time: "15:00", minutes: 30, repeat: "none" }));
  await seed(page, dailyNoteId(day), "", {
    type: "doc", attrs: { editorVersion: 2, dailyDate: day }, content: [quickCaptureNode(message, task, startedAt)],
  });
  await open(page);
  const id = (value: string) => page.getByTestId(value);
  const inbox = id("daily-capture-" + message);
  const meeting = id("event-" + event + "-" + day);
  const left = id("swipe-left"), right = id("swipe-right");
  await expect(meeting).toContainText(title);
  await drag(page, inbox, [[-120, 0]], .7);
  await expect(left).toHaveAccessibleName("Удалить");
  expect(await selectedText(page)).toBe("");
  await id("add-meeting-" + day).click();
  await expect(id("meeting-title")).toBeVisible();
  await expect(left).toHaveCount(0);
  await page.keyboard.press("Escape");
  await drag(page, inbox, [[154, 0]], .2);
  const check = id("daily-plan-" + day).getByRole("checkbox", { name: task, exact: true });
  await expect(check).toHaveCount(1);
  await expect(inbox).toHaveCount(0);
  expect(await selectedText(page)).toBe("");
  await expect.poll(async () => (await check.boundingBox())!.y < (await meeting.boundingBox())!.y).toBe(true);
  await check.press("Space");
  await expect(check).toBeChecked();
  await check.press("Enter");
  await expect(check).not.toBeChecked();
  const menu = page.getByTestId(/^actions-task-/);
  await check.press("Tab");
  await expect(page.getByRole("button", { name: "Открыть задачу " + task, exact: true })).toBeFocused();
  if (info.project.name === "desktop") {
  await page.keyboard.press("Tab");
  await expect(menu).toBeFocused();
  expect(await menu.evaluate(button => {
    const style = getComputedStyle(button);
    const width = parseFloat(style.outlineWidth);
    return button.matches(":focus-visible") && width > 0 && width + parseFloat(style.outlineOffset) <= 0;
  })).toBe(true);
  await page.screenshot({ path: info.outputPath("daily-task-menu-focus.png"), scale: "css" });
  } else await expect(menu).toHaveCount(0);
  const titleButton = page.getByRole("button", { name: "Открыть задачу " + task, exact: true });
  await drag(page, check, [[0, 12]]);
  await expect(check).not.toBeChecked();
  await drag(page, check, [[23, 0], [125, 60]]);
  await expect(right).toHaveAccessibleName("Закрепить");
  expect(await selectedText(page)).toBe("");
  await expect(check).not.toBeChecked();
  await right.click();
  await expect(check).not.toBeChecked();
  await titleButton.click({ trial: true });
  await drag(page, info.project.name === "desktop" ? menu : titleButton, [[-115, 3]], .78);
  await expect(left).toHaveAccessibleName("Удалить");
  expect(await selectedText(page)).toBe("");
  await expect(id("save-task")).toHaveCount(0);
  await left.click();
  await expect(id("confirm-delete-note")).toBeVisible();
  await id("cancel-delete-note").click();
  await expect(check).not.toBeChecked();
  await check.click();
  await expect(check).toBeChecked();
  if (info.project.name === "desktop") await menu.press("Enter");
  else await titleButton.press("Shift+F10");
  await id("row-task-edit").click();
  await expect(id("task-important")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await drag(page, meeting, [[-26, 0], [-123, 44]], .72);
  await expect(left).toHaveAccessibleName("Параметры встречи");
  await expect(id("meeting-title")).toHaveCount(0);
  expect(await selectedText(page)).toBe("");
  await page.screenshot({ path: info.outputPath("daily-meeting-action.png"), scale: "css" });
  await left.click();
  await expect(id("meeting-title")).toHaveValue(title);
  await id("meeting-title").selectText();
  expect(await id("meeting-title").evaluate((field: HTMLInputElement) =>
    field.value.slice(field.selectionStart!, field.selectionEnd!))).toBe(title);
  await page.keyboard.press("Escape");
  await expect(meeting).toContainText(title);
  await expect(check).toBeChecked();
  const heading = info.project.name === "desktop" ? "Встречи" : "План";
  await id("daily-plan-" + day).getByText(heading, { exact: true }).selectText();
  expect((await selectedText(page)).trim()).toBe(heading);
});

test("A promoted note that now owns a series names the consequence in both deletion prompts", async ({ page }, info) => {
  const title = "Совещание";
  const root = randomUUID(), capture = randomUUID();
  const content = meetingDocument(root, { title, date: day, time: "15:00", minutes: 45, repeat: "weekly" });
  content.attrs = { ...content.attrs, sourceDate: day, inboxOriginId: capture };
  await seed(page, root, title, content);
  await seed(page, dailyNoteId(day), "", {
    type: "doc", attrs: { editorVersion: 2, dailyDate: day }, content: [{
      type: "noteLink", attrs: { noteId: root, title, capturedAt: startedAt, startedAt, captureId: capture, durationMs: 0 },
    }],
  });
  await open(page);
  const id = (value: string) => page.getByTestId(value);
  const link = id("daily-capture-" + capture);
  const event = id("event-" + root + "-" + day);
  const confirm = page.getByRole("dialog", { name: "Удалить серию встреч?" });
  await expect(event).toContainText(title);
  await link.click();
  await id("note-more").click();
  await id("delete-note").click();
  await expect(confirm).toContainText("со всем повторяющимся расписанием");
  await id("cancel-delete-note").click();
  if (info.project.name === "desktop") await id("nav-daily").click();
  else await id("back-to-notes").click();
  await link.press("Shift+F10");
  await expect(id("remove-capture")).toHaveAccessibleName("Удалить серию встреч");
  await id("remove-capture").click();
  await expect(confirm).toContainText("со всем повторяющимся расписанием");
  await expect(confirm).toContainText(title);
  await page.screenshot({ path: info.outputPath("series-confirmation.png"), scale: "css" });
  await id("cancel-remove-capture").click();
  await expect(event).toContainText(title);
  await drag(page, link, [[-158, 22]], .75);
  await expect(confirm).toHaveCount(0);
  await id("swipe-left").click();
  await expect(confirm).toContainText("Уже открытые встречи останутся");
  await id("confirm-remove-capture").click();
  await expect(event).toHaveCount(0);
  await expect(link).toHaveCount(0);
  await restoreFromTrash(page);
  await id("nav-daily").click();
  await expect(link).toHaveCount(1);
  await expect(event).toContainText(title);
});

test("Tasks without a parent stay in one named group with the same query and filter", async ({ page }) => {
  for (const title of ["План на май", "План на июнь", "Купить билеты"])
    await seed(page, randomUUID(), title, pageDocument(title, { taskOnly: true }));
  await open(page);
  const id = (value: string) => page.getByTestId(value);
  await id("nav-tasks").click();
  await id("search-tasks").click();
  await id("task-query").fill("План");
  await id("task-filters").click();
  await id("tasks-unscheduled").click();
  const rows = id("tasks-list").getByRole("checkbox");
  await expect(rows).toHaveCount(2);
  const summary = await id("tasks-count").textContent();
  await id("task-filters").click();
  await id("tasks-by-note").click();
  await expect(id("task-group-standalone")).toContainText("Самостоятельные");
  await expect(id("tasks-list").getByTestId(/^task-group-/)).toHaveCount(1);
  await expect(id("task-query")).toHaveValue("План");
  await expect(id("clear-task-date")).toBeVisible();
  await expect(rows).toHaveCount(2);
  expect(await id("tasks-count").textContent()).toBe(summary);
});

test.describe("Axis lock", () => {
  test.use({ hasTouch: true });

  test("Horizontal intent survives drift, a pause and pointer cancellation in the middle of the feed", async ({
    page, browserName,
  }, info) => {
    const messages = Array.from({ length: 28 }, (_, i) => quickCaptureNode(randomUUID(), "Список " + (i + 1), startedAt));
    await seed(page, dailyNoteId(day), "", { type: "doc", attrs: { editorVersion: 2, dailyDate: day }, content: messages });
    await open(page);
    const id = (value: string) => page.getByTestId(value);
    const row = id("daily-capture-" + messages[14].attrs!.captureId);
    await row.evaluate(element => element.scrollIntoView({ block: "center" }));
    const offset = () => id("daily-scroll").evaluate(el => el.scrollTop);
    const before = await offset();
    expect(before).toBeGreaterThan(0);
    const box = (await row.boundingBox())!;
    const x = box.x + box.width * .7, y = box.y + box.height * .5;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 25, y, { steps: 3 });
    await page.mouse.move(x - 115, y - 93, { steps: 5 });
    await page.waitForTimeout(460); // Past the 415 ms long-press threshold.
    await page.screenshot({ path: info.outputPath("inbox-drag-drift.png"), scale: "css" });
    await row.dispatchEvent("pointercancel", { pointerId: 1, bubbles: true });
    await page.mouse.up();
    await expect(id("swipe-left")).toHaveCount(0);
    await expect(id("remove-capture")).toHaveCount(0);
    expect(await offset()).toBe(before);
    if (browserName === "chromium") {
      // CDP drives real touch arbitration in Chromium. WebKit uses an actual
      // tap below and mouse drags here. Native finger drags have their own run.
      const session = await page.context().newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", dx = 0, dy = 0) =>
        session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: x + dx, y: y + dy }] });
      try {
        await touch("touchStart");
        await touch("touchMove", -19, 0);
        await touch("touchMove", -47, -8);
        await touch("touchMove", -100, -130);
        await touch("touchEnd");
      } finally {
        await session.detach();
      }
    } else await drag(page, row, [[-19, 0], [-47, -8], [-100, -130]], .7);
    await expect(id("swipe-left")).toHaveAccessibleName("Удалить");
    expect(await offset()).toBe(before);
    await expect(id("confirm-remove-capture")).toHaveCount(0);
    await id("swipe-left").tap();
    await expect(id("confirm-remove-capture")).toBeVisible();
    await page.getByRole("button", { name: "Отмена", exact: true }).tap();
    await expect(row).toBeVisible();
    await drag(page, row, [[0, 17], [-120, 21]], .7);
    await expect(id("swipe-left")).toHaveCount(0);
    await expect(id("remove-capture")).toHaveCount(0);
  });
});

test("Dragging a paused track only seeks, and its own menu never covers the controls", async ({ page }) => {
  const voice = randomUUID();
  // WebKit can load media outside Playwright's request interception. Put
  // twelve seconds of PCM silence in the same local journal as the recorder.
  const size = 8000 * 2 * 12 + 44;
  const pcm = Buffer.alloc(44);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(size - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(8000, 24);
  pcm.writeUInt32LE(16000, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(size - 44, 40);
  const localVoice = (save: boolean) => page.evaluate(async ({ id, header, size, day, startedAt, save }) => {
    const { user } = await (await fetch("/api/session")).json();
    const owner = "|" + user.id, key = owner + "|" + id;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("doompile-audio-v1", 1);
      request.onerror = () => reject(request.error);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore("recordings", { keyPath: "key" }).createIndex("owner", "owner");
        db.createObjectStore("chunks", { keyPath: "key" });
      };
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction(["recordings", "chunks"], "readwrite");
        const recordings = tx.objectStore("recordings"), chunks = tx.objectStore("chunks");
        const chunk = key + "|0000000000";
        if (save) {
          const bytes = new Uint8Array(size);
          bytes.set(header);
          chunks.add({ key: chunk, bytes: bytes.buffer });
          recordings.add({
            key, owner, chunks: 1,
            recording: {
              id, userId: user.id, apiOrigin: "", kind: "voice", source: "browser", status: "ready",
              dailyDate: day, mimeType: "audio/wav", startedAt, durationMs: 12000, bytes: bytes.byteLength,
              imported: true, uploaded: true, playable: true,
            },
          });
        } else {
          recordings.delete(key);
          chunks.delete(chunk);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
        db.close();
      };
    });
  }, { id: voice, header: Array.from(pcm), size, day, startedAt, save });
  await seed(page, dailyNoteId(day), "", {
    type: "doc", attrs: { editorVersion: 2, dailyDate: day }, content: [
      voiceCaptureNode({ id: voice, startedAt, durationMs: 12000 }),
    ],
  });
  await open(page);
  await localVoice(true);
  try {
    const play = page.getByTestId("daily-capture-" + voice);
    const track = page.getByTestId("voice-progress-" + voice);
    const menu = page.getByTestId("capture-actions-" + voice);
    const position = async () => Number(await track.getAttribute("aria-valuenow"));
    await expect(track).toHaveAttribute("tabindex", "-1");
    await expect(page.getByRole("slider")).toHaveCount(0);
    await play.click();
    await expect(play).toHaveAccessibleName(/^Приостановить/);
    await expect.poll(position).toBeGreaterThan(0);
    await play.click();
    await expect(play).toHaveAccessibleName(/^Воспроизвести/);
    await expect(track).toHaveAttribute("aria-valuemax", "12000");
    await expect(track).toHaveAttribute("tabindex", "0");
    await track.press("Home");
    await expect.poll(position).toBe(0);
    await track.press("ArrowRight");
    await expect.poll(position).toBe(5000);
    const mobile = await page.getByTestId("nav-bar").count() > 0;
    if (mobile) await expect(menu).toHaveCount(0);
    else await menu.hover();
    for (const control of (mobile ? [play, track] : [play, track, menu]))
      expect(await control.evaluate(el => {
        const b = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
      })).toBe(true);
    const width = (await track.boundingBox())!.width;
    await track.click({ position: { x: width * .8, y: 20 } });
    await expect.poll(async () => await position() / 12000).toBeCloseTo(.8, 1);
    await drag(page, track, [[-width * .3, 0], [-width * .7, 42]], .9);
    await expect.poll(async () => await position() / 12000).toBeCloseTo(.2, 1);
    expect(await selectedText(page)).toBe("");
    await expect(play).toHaveAccessibleName(/^Воспроизвести/);
    await expect(page.getByTestId(/^swipe-/)).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Resume the actual player from the seek point, beyond the drag preview.
    const paused = await position();
    await play.click();
    await expect(play).toHaveAccessibleName(/^Приостановить/);
    await expect.poll(position).toBeGreaterThan(paused + 100);
    await play.click();
    await expect(play).toHaveAccessibleName(/^Воспроизвести/);
    if (mobile) await play.press("Shift+F10");
    else await menu.click();
    await expect(page.getByTestId("remove-capture")).toBeVisible();
  } finally {
    await localVoice(false);
  }
});

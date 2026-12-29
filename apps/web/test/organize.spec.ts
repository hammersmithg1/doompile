import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isolated as test } from "./isolated";
import { setBrowserDate } from "./browser-date";
import { expectSettledMobilePage, noteEditor, setAppTheme } from "./editor-helpers";
import type { Note } from "../../../packages/app/src/model";
import { pageDocument } from "../../../packages/app/src/task-pages";
import { dailyNoteId, quickCaptureNode } from "../../../packages/app/src/daily";

const day = "2030-05-15";
const records = async (page: Page): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
async function seed(page: Page, title: string, attrs: Record<string, unknown> = {}, order = 0, content?: Note["content"]) {
  const id = attrs.dailyDate ? dailyNoteId(day) : randomUUID();
  const time = day + "T11:00:0" + order + ".000Z";
  const note = { id, title, preview: "", content: content ?? pageDocument(title, { taskStatus: null, ...attrs }),
    revision: 0, createdAt: time, updatedAt: time, deletedAt: null };
  const saved = await page.request.put("/api/v2/notes/" + id, { data: { baseRevision: 0, note } });
  expect(saved.ok()).toBe(true);
  return id;
}
async function open(page: Page) {
  await setBrowserDate(page, new Date(day + "T11:05:00"));
  await page.goto("/doompile");
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
}
async function shot(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, scale: "css" });
  await info.attach(name, { path, contentType: "image/png" });
}
async function visibleMenu(page: Page) {
  // A mounted menu can still be transparent while its anchor is measured.
  const menu = page.getByTestId("row-menu");
  await expect(menu.locator("..")).toHaveCSS("opacity", "1");
  await expect(menu).toBeInViewport({ ratio: 1 });
}
async function hold(page: Page, row: Locator) {
  await row.scrollIntoViewIfNeeded();
  await row.click({ trial: true });
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width * .42, box.y + box.height * .5);
  await page.mouse.down();
  await page.waitForTimeout(540);
}

test("A held note can be reordered, nested, taken out and linked without opening a menu while dragging", async ({ page }, info) => {
  const mobile = info.project.name === "iphone";
  const id = (value: string) => page.getByTestId(value);
  const a = await seed(page, "Работа", {}, 5);
  const b = await seed(page, "Север", {}, 4);
  const c = await seed(page, "Обратная связь", {}, 3);
  await seed(page, "Личное", {}, 2);
  await seed(page, "Цели", {}, 1);
  await seed(page, "Архив");
  await open(page);
  if (mobile) {
    await id("nav-notes").click();
    await expectSettledMobilePage(page, "notes");
  }
  const tree = (item: string) => id("tree-all-" + item);
  const link = (item: string) => tree(item).getByTestId("note-" + item);
  const rows = () => page.getByTestId(/^tree-all-/).evaluateAll(els => els.map(el => el.getAttribute("data-testid")!.slice(9)));
  await expect(link(a)).toBeVisible();
  expect((await rows()).slice(0, 3)).toEqual([a, b, c]);
  const x = async (locator: Locator) => (await locator.boundingBox())!.x;
  if (mobile) {
    await expect(page.getByTestId(/^actions-/)).toHaveCount(0);
    expect(await x(id("tree-recent-" + a).getByText("Работа"))).toEqual(await x(link(a).getByText("Работа")));
    await shot(page, info, "aligned-notes");
    await page.getByRole("button", { name: "Недавние", exact: true }).click();
  }
  const drag = async (source: string, target: string, fraction: number, label?: string) => {
    const origin = (await tree(source).boundingBox())!;
    await hold(page, link(source));
    await expect(id("row-menu")).toBeVisible();
    const box = (await tree(target).boundingBox())!;
    await page.mouse.move(box.x + box.width * .46, box.y + box.height * fraction, { steps: 8 });
    await expect(id("drag-preview")).toBeVisible();
    if (!mobile) {
      const lifted = (await id("drag-preview").boundingBox())!;
      expect(Math.abs(lifted.y + origin.height / 2 - box.y - box.height * fraction)).toBeLessThan(3);
    }
    await expect(id("row-menu")).toHaveCount(0);
    if (label) {
      await expect(id("drag-preview")).toContainText(label);
      await shot(page, info, "drag-" + (fraction === .5 ? "nest" : "order"));
    }
    await page.mouse.up();
    await expect(id("drag-preview")).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(id("note-more")).toHaveCount(0);
  };
  if (!mobile) {
    await link(c).click({ button: "right" });
    await expect(id("row-move")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(id("row-move")).toHaveCount(0);
  }
  await drag(c, a, .12, "Выше");
  await expect.poll(async () => (await rows()).slice(0, 3)).toEqual([c, a, b]);
  await drag(b, a, .5, "Вложить");
  await expect.poll(async () => (await records(page)).find(item => item.id === b)?.content.attrs?.parentId).toBe(a);
  expect(await x(link(b))).toBeGreaterThan(await x(link(a)));
  await drag(a, b, .5);
  expect(await x(link(b))).toBeGreaterThan(await x(link(a)));
  await page.getByRole("button", { name: "Свернуть Работа", exact: true }).click();
  await expect(tree(b)).toHaveCount(0);
  await page.getByRole("button", { name: "Развернуть Работа", exact: true }).click();
  await setAppTheme(page, "dark");
  await shot(page, info, "tree-dark");
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  if (mobile) {
    await id("nav-notes").click();
    // Two frame reads during the page slide can disagree by more than
    // the indentation of the child. Measure both after the transition.
    await expectSettledMobilePage(page, "notes");
  }
  await expect(link(b)).toBeVisible();
  await expect.poll(async () => (await rows()).slice(0, 3)).toEqual([c, a, b]);
  expect(await x(link(b))).toBeGreaterThan(await x(link(a)));
  await hold(page, link(b));
  await expect(id("row-move")).toBeVisible();
  await visibleMenu(page);
  await shot(page, info, "held-note-menu");
  await page.mouse.up();
  await expect(id("note-more")).toHaveCount(0);
  await id("row-move").click();
  await shot(page, info, "move-sheet");
  await id("move-root").click();
  await expect.poll(async () => (await rows())[0]).toBe(b);
  await link(b).click();
  await expect(noteEditor(page).locator("h1")).toHaveText("Север", { timeout: 45000 });
  await id("note-more").click();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => document.documentElement.dataset.noteUrl = value,
    } });
  });
  await id("copy-note-link").click();
  await expect(id("note-link-copied")).toBeVisible();
  const url = await page.evaluate(() => document.documentElement.dataset.noteUrl);
  expect(url).toBe(new URL("/notes/" + b, page.url()).href);
  await page.goto(url!);
  await expect(noteEditor(page).locator("h1")).toHaveText("Север", { timeout: 45000 });
});

test("Phone note actions release the keyboard and preserve the editor and its caret", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "The mobile document menu shares the keyboard viewport");
  const key = await seed(page, "Север");
  await open(page);
  await page.getByTestId("nav-notes").click();
  await expectSettledMobilePage(page, "notes");
  await page.getByTestId("note-" + key).first().click();
  const frame = page.locator('iframe[data-note-id="' + key + '"]');
  const html = frame.contentFrame().locator("html");
  const editor = noteEditor(page);
  const title = editor.locator("h1");
  await expect(title).toHaveText("Север", { timeout: 45000 });
  await title.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("!");
  await expect(title).toHaveText("Север!");
  await page.keyboard.press("ArrowLeft");
  const document = await frame.getAttribute("srcdoc");
  await page.getByTestId("note-more").click();
  await expect(html).toHaveAttribute("data-active", "false");
  await expect(page.getByTestId("delete-note")).toBeInViewport({ ratio: 1 });
  await shot(page, info, "actions-after-typing");
  await page.getByRole("button", { name: "Закрыть меню", exact: true }).click({ position: { x: 4, y: 120 } });
  await expect(html).toHaveAttribute("data-active", "true");
  await expect(frame).toHaveAttribute("srcdoc", document!);
  await editor.focus();
  await page.keyboard.insertText("ный");
  await expect(title).toHaveText("Северный!");
});

test("Finger movement chooses between a normal swipe, a cancelled lift and a drop into a note", async ({ page, browserName }, info) => {
  test.skip(browserName !== "chromium", "This case sends touchscreen packets through Chromium.");
  const id = (value: string) => page.getByTestId(value);
  const project = await seed(page, "Разработка", {}, 1);
  const source = await seed(page, "Спецификация", {}, 2);
  await page.setViewportSize({ width: 375, height: 685 });
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const touch = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", x = 0, y = 0) =>
    session.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" || type === "touchMove" ? [{ x, y }] : [] });
  try {
    await open(page);
    await id("nav-notes").click();
    await expectSettledMobilePage(page, "notes");
    await expect(id("note-" + source)).toBeVisible();
    const row = (await id("tree-all-" + source).boundingBox())!;
    const destination = (await id("tree-all-" + project).boundingBox())!;
    const x = Math.round(row.x + row.width / 3), y = Math.round(row.y + row.height / 2);
    const target = Math.round(destination.y + destination.height / 2);
    const parent = async () => (await records(page)).find(item => item.id === source)?.content.attrs?.parentId;
    await touch("touchStart", x, y);
    await touch("touchMove", x + 24, y);
    await touch("touchMove", x + 71, y);
    await touch("touchEnd");
    await expect(id("swipe-right")).toHaveAccessibleName("Закрепить");
    await id("note-" + source).press("Escape");
    await expect(id("swipe-right")).toHaveCount(0);
    for (const action of ["touchCancel", "touchEnd"] as const) {
      await touch("touchStart", x, y);
      await page.waitForTimeout(540);
      await expect(id("row-move")).toBeVisible();
      await touch("touchMove", x, y + 10);
      await expect(id("row-move")).toBeVisible();
      await touch("touchMove", x, target);
      await expect(id("drag-preview")).toContainText("Вложить");
      if (action === "touchEnd") await shot(page, info, "finger-drop");
      await touch(action);
      await expect(id("drag-preview")).toHaveCount(0);
      await expect(id("row-move")).toHaveCount(0);
      if (action === "touchCancel") expect(await parent()).toBeFalsy();
    }
    await expect.poll(parent).toBe(project);
  } finally {
    await session.detach();
  }
});

test("The board and list use one set of tasks, support lateral drag, create in status and restore the chosen view", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const mobile = info.project.name === "iphone";
  const project = await seed(page, "Север");
  const task = await seed(page, "Согласовать план запуска", { taskStatus: "todo", parentId: project, taskDeadline: day, taskPinned: true }, 2);
  await seed(page, "Проверить бюджет", { taskStatus: "todo", taskOnly: true, taskDeadline: "2030-05-12" }, 1);
  await seed(page, "Подготовить материалы для обсуждения с командой", { taskStatus: "doing", parentId: project }, 3);
  await seed(page, "Выбрать площадку", { taskStatus: "done", taskOnly: true }, 4);
  await open(page);
  await id("nav-tasks").click();
  if (mobile) await expectSettledMobilePage(page, "tasks");
  await expect(id("tasks-view-list")).toHaveAttribute("aria-pressed", "true");
  await shot(page, info, "list");
  await id("tasks-view-board").click();
  const board = id("tasks-board");
  await expect(board).toBeVisible();
  await expect(id("board-count-todo")).toHaveText("2");
  await expect(id("board-count-doing")).toHaveText("1");
  await shot(page, info, "board");
  const card = id("board-task-" + task);
  await hold(page, card);
  await expect(id("row-task-edit")).toBeVisible();
  await visibleMenu(page);
  await shot(page, info, "held-board-menu");
  const box = (await board.boundingBox())!;
  const target = (await id("column-doing").boundingBox())!;
  // Passing the top of a column used to flip the caption by 96 points.
  if (mobile) {
    const marker = id("drag-preview");
    const x = box.x + box.width / 2;
    await page.mouse.move(x, box.y + 55, { steps: 4 });
    await expect(marker).toBeVisible();
    const first = (await marker.boundingBox())!.y;
    await page.mouse.move(x, box.y + 90, { steps: 4 });
    await expect.poll(async () => Math.round((await marker.boundingBox())!.y - first)).toBe(35);
  }
  await page.mouse.move(Math.min(box.x + box.width - 18, target.x + target.width / 2), target.y + 110, { steps: 10 });
  await expect(id("drag-preview")).toContainText("В работе");
  await expect(id("board-drop-slot")).toBeVisible();
  await shot(page, info, "board-drag");
  await page.mouse.up();
  await expect(id("board-count-doing")).toHaveText("2");
  await expect(id("board-count-todo")).toHaveText("1");
  await expect.poll(async () => (await records(page)).find(note => note.id === task)?.content.attrs?.taskStatus).toBe("doing");
  await id("board-add-doing").click();
  await expect(id("task-status-doing")).toHaveAttribute("aria-pressed", "true");
  await id("task-title").fill("Назначить встречу с дизайном");
  await id("save-task").click();
  await expect(id("board-count-doing")).toHaveText("3");
  await id("task-filters").click();
  if (!mobile) {
    const trigger = (await id("task-filters").boundingBox())!;
    const dialog = page.getByRole("dialog", { name: "Фильтры" });
    await expect(dialog.locator("..")).toHaveCSS("opacity", "1");
    await expect.poll(async () => (await dialog.boundingBox())?.y ?? 0).toBeCloseTo(trigger.y + trigger.height + 4, 0);
    await shot(page, info, "board-filters");
  }
  await id("filter-by-folder").click();
  await id("facet-" + project).click();
  await expect(id("board-count-doing")).toHaveText("2");
  await expect(id("board-count-done")).toHaveText("0");
  await id("clear-task-folder").click();
  await expect(id("board-count-doing")).toHaveText("3");
  await setAppTheme(page, "dark");
  if (mobile) {
    await id("jump-done").click();
    await expect(id("column-done")).toBeInViewport({ ratio: .95 });
    await id("jump-doing").click();
    await expect(id("column-doing")).toBeInViewport({ ratio: .95 });
  }
  await shot(page, info, "board-dark");
  await page.reload();
  await expect(id("nav-tasks")).toBeVisible({ timeout: 45000 });
  await id("nav-tasks").click();
  if (mobile) await expectSettledMobilePage(page, "tasks");
  await expect(id("tasks-view-board")).toHaveAttribute("aria-pressed", "true");
  await expect(id("board-count-doing")).toHaveText("3");
  await id("tasks-view-list").click();
  await expect(id("task-" + task)).toContainText("В работе");
  await expect(id("tasks-list").getByRole("checkbox")).toHaveCount(5);
});

test("Creating in a filtered board keeps the nested project and person on the new card", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const work = await seed(page, "Работа");
  const project = await seed(page, "Север", { parentId: work });
  const employee = await seed(page, "Анастасия Александрова", { person: true });
  const properties = [{ id: randomUUID(), kind: "note", name: "Исполнитель", value: employee }];
  await seed(page, "Показать макеты", { parentId: project, taskStatus: "todo", properties });
  await seed(page, "Уточнить срок", { parentId: project, taskStatus: "todo" });
  await seed(page, "Проверить протокол", { parentId: work, taskStatus: "todo", properties });
  await open(page);
  await id("nav-tasks").click();
  if (info.project.name === "iphone") await expectSettledMobilePage(page, "tasks");
  await id("tasks-view-board").click();
  await expect(id("board-count-todo")).toHaveText("3");
  await id("task-filters").click();
  await id("filter-by-folder").click();
  await id("facet-" + project).click();
  await expect(id("board-count-todo")).toHaveText("2");
  await id("task-filters").click();
  await id("filter-by-person").click();
  await id("facet-" + employee).click();
  await expect(id("board-count-todo")).toHaveText("1");
  await shot(page, info, "project-board");
  await id("board-add-todo").click();
  await expect(id("new-task-parent")).toContainText("Север");
  await expect(id("task-assignee")).toContainText("Анастасия");
  const title = "Передать в разработку";
  await id("task-status-doing").click();
  await id("task-title").fill(title);
  await shot(page, info, "new-project-card");
  await id("save-task").click();
  await expect(id("clear-task-folder")).toContainText("Север");
  await expect(id("clear-task-person")).toContainText("Анастасия");
  await expect(id("board-count-todo")).toHaveText("1");
  await expect(id("board-count-doing")).toHaveText("1");
  await expect(id("column-doing")).toBeInViewport({ ratio: .95 });
  if (info.project.name === "iphone") await expect(id("jump-doing")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => {
    const attrs = (await records(page)).find(item => item.title === title)?.content.attrs;
    return [attrs?.parentId, attrs?.properties?.[0]?.value];
  }).toEqual([project, employee]);
  await id("tasks-view-list").click();
  await expect(id("tasks-list").getByRole("checkbox")).toHaveCount(2);
  await id("clear-task-folder").click();
  await id("clear-task-person").click();
  await id("search-tasks").click();
  await id("task-query").fill("Север");
  await expect(id("tasks-list").getByRole("checkbox")).toHaveCount(3);
  await id("tasks-list").getByRole("button", { name: "Открыть источник Север" }).first().click();
  await expect(noteEditor(page).locator("h1")).toHaveText("Север", { timeout: 45000 });
});

test("Inbox actions on phone keep controls out of the feed and distinguish a short swipe from a full one", async ({ page }, info) => {
  const mobile = info.project.name === "iphone";
  const id = (value: string) => page.getByTestId(value);
  const message = randomUUID();
  await seed(page, "", { dailyDate: day }, 0, { type: "doc", attrs: { editorVersion: 2, dailyDate: day },
    content: [quickCaptureNode(message, "Перенесли открытие на пятницу", day + "T11:00:00Z")] });
  const task = await seed(page, "Жду договор от подрядчика", { taskStatus: "todo", taskDeadline: day, taskOnly: true });
  await open(page);
  const row = id("daily-capture-" + message);
  const title = id("daily-task-" + task);
  await expect(row).toBeVisible();
  if (mobile) {
    await expect(id("capture-actions-" + message)).toHaveCount(0);
    await expect(id("actions-task-" + task)).toHaveCount(0);
  }
  await shot(page, info, "inbox-rest");
  await hold(page, row);
  await page.mouse.up();
  await expect(id("edit-capture")).toBeVisible();
  await page.keyboard.press("Escape");
  const swipe = async (distances: number[]) => {
    await title.click({ trial: true });
    const pos = (await title.boundingBox())!;
    const start = pos.x + 14;
    await page.mouse.move(start, pos.y + 16);
    await page.mouse.down();
    for (const distance of distances) await page.mouse.move(start + distance, pos.y + 16, { steps: 6 });
    await page.mouse.up();
  };
  await swipe([60]);
  await expect(id("swipe-right")).toHaveAccessibleName("Закрепить");
  await title.press("Escape");
  await swipe([164, 3]);
  await expect(id("swipe-right")).toHaveCount(0);
  await swipe([168]);
  await expect.poll(async () => (await records(page)).find(note => note.id === task)?.content.attrs?.taskPinned).toBe(true);
  await expect(id("swipe-right")).toHaveCount(0);
  await expect(title).toBeVisible();
  if (mobile) {
    await id("nav-search").click();
    await expect(id("search-input")).toBeFocused();
    await expect(id("open-preferences")).toHaveCount(0);
    await shot(page, info, "search");
    await id("search-close").click();
    await expect(id("search-overlay")).toHaveCount(0);
    await id("nav-search").click({ delay: 650 });
    await expect(id("profile-save-status").or(id("trash")).first()).toBeAttached();
    await shot(page, info, "profile-motion");
    await expectSettledMobilePage(page, "profile");
    await expect(id("search-overlay")).toHaveCount(0);
    await expect.poll(async () => {
      const agent = (await id("nav-agent").boundingBox())!;
      return Math.abs(page.viewportSize()!.width - agent.x - agent.width - 16);
    }).toBeLessThan(2);
    await expect(id("nav-tasks").locator("svg")).toBeInViewport({ ratio: 1 });
    await expect(id("open-agents")).toBeInViewport({ ratio: 1 });
    await expect(id("nav-profile").locator("svg")).toBeInViewport({ ratio: 1 });
    await shot(page, info, "profile");
  }
});

test("The desktop search opens the highlighted document and Escape dismisses only the active layer", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const id = (value: string) => page.getByTestId(value);
  await seed(page, "Пилот запуска", {}, 2);
  await seed(page, "Пилот отчёт", {}, 1);
  await open(page);
  await id("calendar-toggle").click();
  await expect(id("calendar-toggle")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(id("calendar-toggle")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Control+k");
  const field = id("desktop-search-input");
  await expect(field).toBeFocused();
  await field.fill("пилот");
  const hits = id("search-results").locator('[data-testid^="result-"]');
  await expect(hits).toHaveCount(2);
  const target = await hits.nth(1).getAttribute("data-testid");
  await field.press("ArrowDown");
  await expect(id("search-highlight").getByTestId(target!)).toBeVisible();
  await expect(field).toBeFocused();
  await shot(page, info, "keyboard-search");
  await field.press("Enter");
  await expect(id("desktop-search-panel")).toHaveCount(0);
  await expect(id(target!.replace("result-", "desktop-tab-"))).toHaveAttribute("aria-selected", "true");
  const editor = page.locator('iframe[title="Редактор заметки"]:visible').contentFrame();
  await expect(editor.locator('[data-editor-action=keyboard]')).toBeHidden();
  const toolbar = editor.locator("#editor-toolbar");
  const body = editor.locator(".tiptap");
  await expect(toolbar).toBeHidden();
  await body.locator("h1").first().hover();
  await expect(editor.locator(".block-add:visible").first()).toBeVisible();
  await body.click();
  await page.keyboard.press("Control+k");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("");
  await field.press("Escape");
  await expect(id("desktop-search-panel")).toHaveCount(0);
  await expect(id("note-more")).toBeVisible();
});

test("A busy day keeps the plan visible and the draft reachable on each platform", async ({ page }, info) => {
  const desktop = info.project.name === "desktop";
  const id = (value: string) => page.getByTestId(value);
  // The new daily task sorts behind both pinned rows, outside the folded plan.
  for (let i = 0; i < 5; i++)
    await seed(page, i === 2 ? "Сверить смету" : "Шаг " + (i + 1),
      { taskOnly: true, taskStatus: "todo", taskPinned: i < 2, taskDeadline: day }, i);
  await open(page);
  const composer = id("daily-composer");
  const plan = id("daily-plan-" + day);
  const checks = plan.getByRole("checkbox");
  await expect(checks.first()).toBeVisible({ timeout: 25000 });
  await expect(checks.first()).toBeInViewport({ ratio: 1 });
  await expect(composer).toBeInViewport({ ratio: 1 });
  const draftBox = (await composer.boundingBox())!;
  const planBox = (await plan.boundingBox())!;
  const feed = (await id("daily-scroll").boundingBox())!;
  if (desktop) {
    expect(draftBox.y + draftBox.height).toBeLessThanOrEqual(feed.y);
    expect(planBox.x).toBeGreaterThanOrEqual(feed.x + feed.width - 1);
    await checks.first().click({ button: "right" });
    await expect(id("row-delete")).toBeVisible();
    await visibleMenu(page);
    await shot(page, info, "plan-context");
    await page.keyboard.press("Escape");
    await expect(id("row-delete")).toHaveCount(0);
    await expect(checks.first()).not.toBeChecked();
  } else {
    expect(draftBox.y).toBeGreaterThan(planBox.y + planBox.height);
    await expect(checks).toHaveCount(2);
    await id("all-daily-tasks-" + day).click();
    await expect(checks).toHaveCount(5);
    await expect(composer).toBeInViewport({ ratio: 1 });
    await id("all-daily-tasks-" + day).click();
    await id("add-task-" + day).click();
    await id("daily-task-input").fill("Проверить накладную");
    await id("save-daily-task").click();
    await expect(plan.getByRole("checkbox", { name: "Проверить накладную" })).toBeInViewport({ ratio: 1 });
    await expect(checks).toHaveCount(3);
    await id("all-daily-tasks-" + day).click();
    await expect(checks).toHaveCount(6);
    await id("all-daily-tasks-" + day).click();
    await expect(checks).toHaveCount(2);
  }
  await shot(page, info, "visible-plan");
  await id("nav-tasks").click();
  if (!desktop) await expectSettledMobilePage(page, "tasks");
  await id("search-tasks").click();
  await id("task-query").fill("смету");
  await id("tasks-view-board").click();
  await expect(id("board-count-todo")).toHaveText("1");
  await id("tasks-board").locator('[data-testid^="board-task-"]').first().click();
  await expect(id("note-more")).toBeVisible();
  await id(desktop ? "desktop-section-tab" : "back-to-notes").click();
  await expect(id("task-query")).toHaveValue("смету");
  await expect(id("board-count-todo")).toHaveText("1");
});

test("A narrow phone board leaves room for complete status names and double-digit counts", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone");
  await page.setViewportSize({ width: 320, height: 640 });
  for (let i = 0; i < 10; i++) await seed(page, "Пункт " + (i + 1), { taskOnly: true, taskStatus: "todo" }, i);
  const id = (value: string) => page.getByTestId(value);
  await open(page);
  await id("nav-tasks").click();
  await expectSettledMobilePage(page, "tasks");
  await id("tasks-view-board").click();
  await expect(id("board-count-todo")).toHaveText("10");
  const label = id("jump-todo").getByText("К выполнению", { exact: true });
  await expect(label).toBeVisible();
  await expect.poll(() => label.evaluate(el => {
    const tab = el.parentElement!, count = el.nextElementSibling!;
    return tab.clientWidth - el.scrollWidth - count.clientWidth - parseFloat(getComputedStyle(tab).columnGap);
  })).toBeGreaterThan(2);
  await shot(page, info, "board-phone-double-digits");
  await id("jump-doing").click();
  await expect(id("jump-doing")).toHaveAttribute("aria-pressed", "true");
  await expect(id("column-doing")).toBeInViewport({ ratio: .99 });
});

test("A narrow desktop board keeps both drop targets and the last column after resizing", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const id = (value: string) => page.getByTestId(value);
  for (const [order, taskStatus] of ["todo", "doing", "done"].entries()) {
    await seed(page, ["Предложить сроки", "Собрать вопросы", "Согласовать план"][order],
      { taskOnly: true, taskStatus }, order);
  }
  await open(page);
  await id("nav-tasks").click();
  await id("tasks-view-board").click();
  await page.setViewportSize({ width: 900, height: 660 });
  const visible = (column: string) => expect(id("column-" + column)).toBeInViewport({ ratio: .99 });
  const heading = id("column-todo").getByText("К выполнению", { exact: true });
  await expect(id("next-columns")).toBeVisible();
  await expect.poll(() => heading.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("separator").first().press("End");
  await expect(id("next-columns")).toBeVisible();
  await expect.poll(() => heading.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(id("board-count-doing")).toHaveCount(1);
  await visible("todo");
  await visible("doing");
  await id("next-columns").click();
  await visible("done");
  await shot(page, info, "board-narrow-last-pair");
  await page.setViewportSize({ width: 1360, height: 760 });
  await visible("todo");
  await visible("done");
  await expect(id("next-columns")).toHaveCount(0);
  await page.setViewportSize({ width: 900, height: 660 });
  await visible("done");
  await id("previous-columns").click();
  await visible("todo");
});

test("Reordering in one board column keeps the order across reload without changing statuses", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const ids = await Promise.all(["Зал", "Музыка", "Свет"].map((label, i) =>
    seed(page, label, { taskStatus: "todo", taskDeadline: "2030-05-" + (21 + i) })));
  await open(page);
  const control = (key: string) => page.getByTestId(key);
  await control("nav-tasks").click();
  await control("tasks-view-board").click();
  const order = () => control("cards-todo").locator('[data-testid^="board-task-"]').evaluateAll(
    rows => rows.map(row => row.getAttribute("data-testid")!.slice("board-task-".length)));
  await expect.poll(order).toEqual(ids);
  const from = (await control("board-task-" + ids[2]).boundingBox())!;
  const target = (await control("card-" + ids[0]).boundingBox())!;
  await page.mouse.move(from.x + 14, from.y + 16);
  await page.mouse.down();
  await page.mouse.move(target.x + 60, target.y + 8, {steps: 14});
  await expect(control("board-drop-slot")).toBeVisible();
  await shot(page, info, "board-in-column");
  await page.mouse.up();
  const after = [ids[2], ids[0], ids[1]];
  await expect.poll(order).toEqual(after);
  await expect.poll(async () => (await records(page)).find(n => n.id === ids[2])?.content.attrs?.boardRank, {timeout:30000}).toBeTruthy();
  await page.reload();
  await expect(control("nav-tasks")).toBeVisible({timeout:45000});
  await control("nav-tasks").click();
  await expect.poll(order).toEqual(after);
  for (const note of (await records(page)).filter(n => ids.includes(n.id))) {
    expect(note.content.attrs?.taskStatus).toBe("todo");
    expect(note.content.attrs?.activity).toBeUndefined();
  }
});

import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isolated as test } from "./isolated";
import { editorFrame, noteEditor, enterParagraph, setAppTheme } from "./editor-helpers";
import type { Note } from "../../../packages/app/src/model";
import type { JSONContent } from "@tiptap/core";
import { library } from "../../../packages/app/src/library";

const paragraph = (text?: string) => ({ type: "paragraph", ...(text && { content: [{ type: "text", text }] }) });
const item = (text: string, attrs = {}, children: JSONContent[] = []) => ({
  type: "taskItem", attrs: { taskId: randomUUID(), ...attrs }, content: [paragraph(text), ...children],
});

async function start(page: Page, title: string, body: JSONContent[], attrs = {}) {
  const id = randomUUID();
  const content = { type: "doc", attrs: { editorVersion: 2, ...attrs }, content: [
    { ...paragraph(title), type: "heading", attrs: { level: 1 } }, ...body,
  ] };
  expect((await page.request.put("/api/v2/notes/" + id, { data: {
    baseRevision: 0, note: { id, title, content, updatedAt: new Date().toISOString(), deletedAt: null },
  } })).ok()).toBe(true);
  await page.goto("/notes/" + id);
  await expect(noteEditor(page)).toBeEditable({ timeout: 45000 });
  await expect(noteEditor(page).locator("h1")).toHaveText(title);
  return id;
}
async function notes(page: Page): Promise<Note[]> {
  return (await (await page.request.get("/api/v2/notes")).json()).notes;
}

test("A checklist stays local until a keyboard or row command promotes it", async ({ page }, info) => {
  const editor = noteEditor(page), frame = editorFrame(page);
  await start(page, "Подготовка к поездке", [paragraph(), paragraph(), paragraph()]);
  await editor.locator("p").last().click();
  await expect(editor.locator('[data-placeholder="Текст или / для команд"]')).toHaveCount(1);
  if (info.project.name === "desktop") await expect(frame.locator("#editor-toolbar")).toBeHidden();
  const command = frame.getByRole("menuitem", { name: "Чек-лист", exact: true });
  for (const alias of ["/todo", "/туду", "/ещвщ", "/nele"]) {
    await page.keyboard.insertText(alias);
    await expect(command).toBeVisible();
    if (alias !== "/nele") for (let i = 0; i < alias.length; i++) await page.keyboard.press("Backspace");
  }
  await page.keyboard.press("Enter");
  // Mobile WebKit commits Return asynchronously. If a hardware key accepted
  // a slash command, wait for the real list and its live insertion point.
  await expect(editor.locator('ul[data-type="taskList"] li p')).toHaveCount(1);
  await page.keyboard.insertText("Взять паспорт");
  await enterParagraph(page);
  await page.keyboard.insertText("Забронировать билеты");
  const rows = editor.locator('ul[data-type="taskList"] li');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1).locator("p")).toHaveText("Забронировать билеты");
  await expect(rows.locator(".task-promote")).toHaveCount(info.project.name === "desktop" ? 2 : 0);
  await expect.poll(async () => JSON.stringify((await notes(page))[0].content), { timeout: 20000 }).toContain("Забронировать билеты");
  expect(library(await notes(page)).tasks).toHaveLength(0);
  await editor.press("ControlOrMeta+Enter");
  await expect(editor.locator("li.inline-task")).toHaveCount(1);
  await enterParagraph(page);
  await page.keyboard.insertText("Уточнить время вылета");
  await expect(editor.locator("li.inline-task")).toHaveCount(2);
  await editor.press("Tab");
  await expect(editor.locator("li.inline-task li.inline-task")).toHaveCount(1);
  await editor.getByRole("button", { name: "Свернуть Забронировать билеты" }).click();
  await expect(rows.nth(2)).toBeHidden();
  await editor.getByRole("button", { name: "Развернуть Забронировать билеты" }).click();
  await expect(rows.nth(2)).toBeVisible();
  await page.screenshot({path: info.outputPath("inline-tasks-light.png")});
  await frame.getByRole("button", { name: "Блок: Уточнить время вылета" }).click();
  await frame.getByRole("menuitem", { name: "Вернуть в чек-лист" }).click();
  await expect(editor.locator("li.inline-task")).toHaveCount(1);
  await expect.poll(async () => library(await notes(page)).tasks.map(task => task.text), { timeout: 20000 }).toEqual(["Забронировать билеты"]);
  await page.reload();
  await expect(editor).toBeEditable({ timeout: 45000 });
  await expect(editor.locator("li.inline-task")).toHaveCount(1);
  await expect(rows).toHaveCount(3);
  await editor.getByRole("button", { name: "Открыть задачу Забронировать билеты" }).click();
  await expect(noteEditor(page).locator("h1")).toHaveText("Забронировать билеты");
  await expect.poll(async () => library(await notes(page)).tasks).toHaveLength(1);
});

test("An embedded board projects the real task rows and keeps rich descendants and following text", async ({ page }, info) => {
  const editor = noteEditor(page);
  const a = item("Выбрать площадку для встречи", {}, [{ type: "taskList", content: [item("Согласовать даты")] }]);
  const b = item("Запросить смету", { inProgress: true });
  const c = item("Пригласить команду", { checked: true });
  const id = await start(page, "Выезд команды", [
    paragraph("План на март"), { type: "taskList", attrs: { board: true }, content: [a, b, c] },
    paragraph("Итоги встречи"), paragraph(),
  ]);
  const board = editor.locator(".note-board");
  const task = board.getByRole("button", { name: "Открыть задачу Выбрать площадку для встречи" });
  await expect(task).toBeVisible();
  await page.screenshot({ path: info.outputPath("note-board-light.png") });
  if (info.project.name === "desktop") {
    const source = (await task.boundingBox())!;
    const target = (await board.locator(".note-lane").nth(1).boundingBox())!;
    await page.mouse.move(source.x + 14, source.y + 13);
    await page.mouse.down();
    await page.mouse.move(target.x + 65, target.y + target.height - 15, { steps: 15 });
    await expect(editorFrame(page).locator(".board-lift")).toBeVisible();
    await page.screenshot({ path: info.outputPath("note-board-drag.png") });
    await page.mouse.up();
  } else {
    await board.getByRole("combobox", { name: "Статус · Выбрать площадку для встречи" }).selectOption("doing");
  }
  await expect(board.locator('[data-status="doing"] .note-card')).toHaveCount(2);
  await expect.poll(async () => library(await notes(page)).tasks.find(t => t.taskId === a.attrs.taskId)?.status).toBe("doing");
  await board.getByRole("button", { name: "Добавить задачу · К выполнению" }).click();
  const input = board.getByRole("textbox", { name: "Новая задача · К выполнению" });
  await input.fill("Забронировать зал");
  await input.press("Enter");
  await expect(board.locator(".note-card")).toHaveCount(4);
  await setAppTheme(page, "dark");
  await page.screenshot({ path: info.outputPath("note-board-dark.png") });
  await board.getByRole("button", { name: "Список", exact: true }).click();
  await expect(editor.locator(".inline-task .inline-task")).toHaveCount(1);
  await expect(editor.locator(".inline-task")).toHaveCount(5);
  await expect(editor).toContainText("Итоги встречи");
  await editor.getByRole("button", { name: "Доска", exact: true }).click();
  await expect(board).toBeVisible();
  const persisted = async () => (await notes(page)).find(n => n.id === id)!;
  await expect.poll(async () => {
    const saved = await persisted();
    return [saved.content.content?.[2].attrs?.board, library([saved]).tasks.length];
  }, { timeout: 20000 }).toEqual([true, 5]);
  await page.reload();
  await expect(editor).toBeEditable({ timeout: 45000 });
  await expect(board.locator(".note-card")).toHaveCount(4);
  await task.click();
  await expect(noteEditor(page).locator("h1")).toHaveText("Выбрать площадку для встречи");
});

test("The task timeline keeps a draft across tabs and adds a result with its own downloadable file", async ({ page }, info) => {
  const id = await start(page, "Подготовить отчёт", [paragraph("Проверить источники"), paragraph()], { taskStatus: "doing" });
  const control = (name: string) => page.getByTestId(name);
  const input = control("activity-input");
  await noteEditor(page).locator("p").last().click();
  await page.keyboard.insertText("Добавить выводы");
  await control("task-activity-tab").click();
  await expect(control("task-activity")).toBeVisible();
  await expect(control("activity-title")).toHaveText("Подготовить отчёт");
  await input.fill("Берём период за квартал?");
  await control("task-body-tab").click();
  await expect(noteEditor(page)).toContainText("Добавить выводы");
  await control("task-activity-tab").click();
  await expect(input).toHaveValue("Берём период за квартал?");
  if (info.project.name === "desktop") await input.press("ControlOrMeta+Enter");
  else await control("activity-send").click();
  await expect(control("event-comment")).toHaveText(/Берём период за квартал/);
  const picked = page.waitForEvent("filechooser");
  await control("activity-attach").click();
  const data = Buffer.from("source,total\nmobile,127\ndesktop,45\n");
  await (await picked).setFiles({ name: "stats.csv", mimeType: "text/csv", buffer: data });
  await expect(page.getByRole("button", { name: "Убрать stats.csv" })).toBeVisible();
  await input.fill("Да, вот цифры за третий квартал.");
  await control("activity-result").click();
  await control("activity-send").click();
  await expect(page.getByRole("button", { name: "Скачать stats.csv" })).toBeVisible();
  await expect.poll(async () => (await notes(page)).find(n => n.id === id)?.content.attrs?.activity?.length,
    { timeout: 30000 }).toBe(2);
  const saved = (await notes(page)).find(n => n.id === id)!;
  expect(JSON.stringify(saved.content.content)).not.toContain("Берём период");
  expect(JSON.stringify(saved.content)).not.toContain("base64");
  const file = saved.content.attrs!.activity[1].files[0];
  const url = "/api/v2/media/" + file.fileId;
  await expect.poll(async () => (await page.request.get(url)).status(), { timeout: 30000 }).toBe(200);
  expect(await (await page.request.get(url)).body()).toEqual(data);
  await page.screenshot({path: info.outputPath("activity-light.png")});
  const route = "/api/v2/notes/" + id + "/activity";
  await input.fill("Проверю этот расчёт");
  const update = { id: randomUUID(), kind: "comment", name: "Аналитик", text: "Сверил цифры с источником." };
  expect((await page.request.post(route, { data: update })).status()).toBe(201);
  expect((await page.request.post(route, { data: update })).status()).toBe(200);
  const updated = (await notes(page)).find(n => n.id === id)!;
  expect(updated.content.content).toEqual(saved.content.content);
  expect(updated.content.attrs?.activity).toHaveLength(3);
  // A background sync can append an agent's answer while the author is typing.
  // Wait for the regular refresh without reloading or touching the editor.
  await expect(control("event-comment").filter({hasText: "Аналитик"})).toHaveText(/Сверил цифры/, {timeout: 35000});
  await expect(input).toHaveValue("Проверю этот расчёт");
  await input.fill("");
  await page.reload();
  await expect(noteEditor(page)).toBeEditable({ timeout: 45000 });
  await expect(noteEditor(page)).toContainText("Добавить выводы");
  await control("task-activity-tab").click();
  await expect(control("event-comment").filter({hasText: "Аналитик"})).toHaveText(/Сверил цифры/, {timeout:30000});
  await expect(control("event-comment")).toHaveCount(2);
  await expect(control("event-result").filter({hasText: "Да, вот"})).toHaveCount(1);
  if (info.project.name === "desktop") {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать stats.csv" }).click();
    expect((await download).suggestedFilename()).toBe("stats.csv");
  }
  await setAppTheme(page, "dark");
  await page.screenshot({path: info.outputPath("activity-dark.png")});
});

test("A file picker, clipboard image and file drop use the note body and survive reload", async ({ page }, info) => {
  const id = await start(page, "Вложения", [paragraph("Документы"), paragraph(), paragraph("Ниже — выводы")]);
  const editor = noteEditor(page);
  await editor.locator("p").nth(1).click();
  if (info.project.name === "iphone") {
    await page.getByTestId("note-add").click();
    await expect(page.getByTestId("note-add-photo")).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("note-attach")).toBeInViewport({ ratio: 1 });
  }
  const picked = page.waitForEvent("filechooser");
  await page.getByTestId("note-attach").click();
  await (await picked).setFiles({ name: "budget.txt", mimeType: "text/plain", buffer: Buffer.from("124") });
  await expect(editor.getByRole("button", { name: "Скачать budget.txt" })).toBeVisible();
  await editor.locator("p").last().click();
  await editor.evaluate(async node => {
    const canvas = node.ownerDocument.createElement("canvas");
    canvas.width = 780;
    canvas.height = 1260;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#bcd893";
    context.fillRect(0, 0, canvas.width, canvas.height);
    const image = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!)));
    const clip = new DataTransfer();
    clip.items.add(new File([image], "shot.png", { type: "image/png" }));
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clip });
    node.dispatchEvent(paste);
  });
  await expect(editor.locator(".photo-block img")).toBeVisible({ timeout: 20000 });
  await expect(editor.locator(".photo-block textarea")).toBeInViewport({ ratio: 1 });
  await expect(editor.locator("p").last()).toBeInViewport({ ratio: 1 });
  await editor.locator("p").first().scrollIntoViewIfNeeded();
  await editor.locator("p").first().evaluate(node => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["123"], "review.pdf", { type: "application/pdf" }));
    const box = node.getBoundingClientRect();
    for (const type of ["dragover", "drop"]) {
      const drop = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: box.left + 5, clientY: box.top + 10 });
      Object.defineProperty(drop, "dataTransfer", { value: transfer });
      node.dispatchEvent(drop);
    }
  });
  await expect(editor.getByRole("button", { name: "Скачать review.pdf" })).toBeVisible();
  await expect.poll(async () => {
    const doc = (await notes(page)).find(n => n.id === id)?.content;
    return doc?.content?.filter(n => n.type === "attachment" || n.type === "photo").map(n => n.attrs?.name || "photo");
  }, { timeout: 30000 }).toEqual(["review.pdf", "budget.txt", "photo"]);
  await page.screenshot({ path: info.outputPath("note-attachments.png") });
  await page.reload();
  await expect(editor).toBeEditable({ timeout: 45000 });
  await expect(editor.locator(".attachment")).toHaveCount(2);
  await expect(editor.locator(".photo-block img")).toBeVisible({ timeout: 20000 });
  await expect(editor.locator("p")).toContainText(["Документы", "Ниже — выводы"]);
});

test("An empty tab is disposable and keeps its previous editor, lifted blocks track the pointer", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  const id = await start(page, "План запуска", [
    paragraph("Поговорить с командой"), paragraph("Собрать вопросы"), paragraph("Обновить график"), paragraph(),
  ]);
  const editor = noteEditor(page);
  const control = (name: string) => page.getByTestId(name);
  await control("desktop-new-tab").click();
  await expect(control("desktop-start-page")).toBeVisible();
  await expect(control("start-recent-" + id)).toHaveText("План запуска");
  await page.screenshot({path: info.outputPath("empty-tab-light.png")});
  await control("desktop-close-tab-new").click();
  await expect(editor).toContainText("Собрать вопросы");
  await control("desktop-new-tab").click();
  await control("start-search").click();
  await expect(control("desktop-search-input")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(control("desktop-start-page")).toBeVisible();
  await control("start-recent-" + id).click();
  expect(await notes(page)).toHaveLength(1);
  const frame = editorFrame(page);
  const status = control("save-status").first();
  const pin = control("pin-document");
  await expect(pin).toBeVisible();
  const before = (await pin.boundingBox())!.x;
  await editor.locator("p").last().click();
  await page.keyboard.type("2027", {delay: 30});
  await expect(status.locator("svg")).toHaveCount(0);
  await expect(status.getByRole("progressbar")).toHaveCount(0);
  expect((await pin.boundingBox())!.x).toEqual(before);
  const grip = frame.getByRole("button", { name: "Блок: Обновить график", exact: true });
  const a = (await grip.boundingBox())!;
  const b = (await editor.locator("p").first().boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  const to = b.y + b.height * .18;
  await page.mouse.move(a.x + a.width / 2, to, { steps: 10 });
  await expect(frame.locator(".block-lift")).toBeVisible();
  const lifted = (await frame.locator(".block-lift").boundingBox())!;
  expect(Math.abs(lifted.y + lifted.height / 2 - to)).toBeLessThan(12);
  await expect(frame.locator(".block-drop")).toBeVisible();
  await page.screenshot({path: info.outputPath("block-lift.png")});
  await page.mouse.up();
  await expect(editor.locator("p").first()).toHaveText("Обновить график");
  await expect(frame.locator(".block-lift")).toHaveCount(0);
  await expect.poll(async () => (await notes(page))[0].content.content?.[1].content?.[0].text, {timeout:30000}).toBe("Обновить график");
  await expect(status).toHaveAttribute("aria-label", "Синхронизировано", {timeout:30000});
  await expect(status.locator("svg")).toHaveCount(0);
  await control("desktop-new-tab").click();
  await control("start-create").click();
  await expect(editor.locator("h1")).toHaveText("");
  await page.keyboard.insertText("Новая страница");
  await expect.poll(async () => (await notes(page)).length, {timeout:20000}).toBe(2);
});

test("Slash inserts a live board and leaves an editable line below it", async ({ page }, info) => {
  const id = await start(page, "План запуска", [paragraph()]);
  const editor = noteEditor(page);
  await editor.locator("p").last().click();
  await page.keyboard.insertText("/kanban");
  await editorFrame(page).getByRole("menuitem", { name: "Доска задач", exact: true }).click();
  const board = editor.locator(".note-board");
  const field = board.getByRole("textbox", { name: "Новая задача · К выполнению" });
  await expect(field).toBeFocused();
  await field.fill("Согласовать бюджет");
  await field.press("Enter");
  await expect(board.getByRole("button", { name: "Открыть задачу Согласовать бюджет" })).toBeVisible();
  await board.getByRole("button", { name: "Добавить задачу · В работе" }).click();
  const second = board.getByRole("textbox", { name: "Новая задача · В работе" });
  await second.fill("Снять первые кадры");
  await board.getByRole("button", {name: "Сохранить задачу"}).click();
  await expect(board.locator(".note-card")).toHaveCount(2);
  await editor.locator("p").last().click();
  await page.keyboard.insertText("Итоги");
  await expect(board.locator(".note-card")).toHaveCount(2);
  await expect.poll(async () => (await notes(page)).find(n => n.id === id)?.content.content?.at(-1)?.content?.[0].text, {timeout:30000}).toBe("Итоги");
  await page.screenshot({path: info.outputPath("inline-board-light.png")});
  await board.getByRole("button", { name: "Открыть задачу Согласовать бюджет" }).click();
  await expect(editor.locator("h1")).toHaveText("Согласовать бюджет", {timeout:30000});
  await page.getByTestId("task-activity-tab").click();
  await page.getByTestId("activity-input").fill("Кто согласует финальную сумму?");
  await page.getByTestId("activity-send").click();
  await expect(page.getByTestId("event-comment")).toHaveText(/финальную сумму/);
  await expect.poll(async () => (await notes(page)).find(n => n.id !== id)?.content.attrs?.activity?.length, {timeout:30000}).toBe(1);
  expect(library(await notes(page)).tasks).toHaveLength(2);
});

test("A long board keeps the column action in reach and opens the first logged move directly", async ({ page }, info) => {
  const backlog = Array.from({ length: 16 }, (_, i) =>
    item("Запланировать проверку макета для этапа " + (i + 1) + " и подготовить материалы"));
  await start(page, "Подготовка выставки", [
    { type: "taskList", attrs: { board: true }, content: backlog }, paragraph("После доски"),
  ]);
  const board = noteEditor(page).locator(".note-board");
  const lane = board.locator('[data-status="todo"]');
  const head = lane.locator(".lane-heading");
  const originalY = (await head.boundingBox())!.y;
  const last = lane.locator(".note-card").last();
  await lane.evaluate(column => { column.scrollTop = column.scrollHeight; });
  await expect(last).toBeInViewport();
  expect(Math.abs((await head.boundingBox())!.y - originalY)).toBeLessThan(2);
  await page.screenshot({path: info.outputPath("long-board.png")});
  await last.locator("select").selectOption("doing");
  const moved = board.locator('[data-status="doing"] .note-card');
  await expect(moved.locator(".note-card-log")).toHaveText("1", {timeout:30000});
  await expect.poll(async () => (await notes(page)).find(n => n.id === backlog[15].attrs.taskId)?.content.attrs?.activity?.length,
    {timeout:30000}).toBe(1);
  await moved.locator(".note-card-log").click();
  await expect(page.getByTestId("event-status")).toContainText(/В работе/);
  await expect(page.getByTestId("activity-title")).toContainText("16");
  await page.screenshot({path: info.outputPath("activity-status.png")});
});

import { expect, type Page, type TestInfo } from "@playwright/test";
import { isolated as test } from "./isolated";
import { editorFrame, editorHistory, enterParagraph, noteEditor, setAppTheme } from "./editor-helpers";
import type { Note } from "../../../packages/app/src/model";

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, scale: "css" });
  await info.attach(name, { path, contentType: "image/png" });
}
const notes = async (page: Page): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
const command = (page: Page, name: string) => editorFrame(page).getByRole("button", { name, exact: true });
async function add(page: Page, what: "task" | "property" | "child") {
  await page.getByTestId("note-add").click();
  await page.getByTestId("note-add-" + what).click();
}
async function start(page: Page, title: string) {
  await page.goto("/doompile");
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
  await page.getByTestId("nav-notes").click();
  await page.getByTestId("create-note").click();
  const body = noteEditor(page);
  await expect(body).toBeEditable({ timeout: 30000 });
  await body.locator("h1").click();
  await page.keyboard.insertText(title);
  await expect(body.locator("h1")).toHaveText(title);
}

test("A project, child task and linked person form one editable loop", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const id = (value: string) => page.getByTestId(value);
  const frame = editorFrame(page);
  const editor = noteEditor(page);
  const project = "Переезд студии";
  const task = "Согласовать план помещения";
  const person = "Анна Белова";
  await start(page, project);
  await enterParagraph(page);
  await page.keyboard.insertText("К февралю команда должна обжиться в новом офисе.");
  await expect(editor.locator("p").first()).toContainText("К февралю");
  await capture(page, info, "plain-note");
  await add(page, "property");
  await id("property-name").fill("Этап");
  await id("property-value").fill("Подготовка");
  await id("property-save").click();
  await expect(command(page, "Этап · Подготовка")).toBeVisible();
  await add(page, "task");
  await id("task-title").fill(task);
  await id("choose-today").click();
  await id("save-task").click();
  await command(page, "Открыть " + task).click();
  await expect(id("task-properties-edit")).toBeVisible();
  await add(page, "property");
  await id("property-name").fill("Ведёт");
  await id("property-kind-note").click();
  await expect(id("property-search")).toBeFocused();
  await id("property-search").fill(person);
  await id("property-create-reference").click();
  await capture(page, info, "person-choice");
  await id("property-save").click();
  await expect(command(page, "Открыть " + person)).toBeVisible();
  await editor.locator("p").first().click();
  await page.keyboard.insertText("Проверить розетки и свет в переговорной.");
  await capture(page, info, "assigned-task");
  await command(page, "Открыть " + person).click();
  await expect(editor.locator("h1")).toHaveText(person);
  await add(page, "property");
  await id("property-name").fill("Роль");
  await id("property-value").fill("Архитектор");
  await id("property-save").click();
  await expect(frame.getByText("Обратные ссылки", { exact: false })).toBeVisible();
  const check = frame.getByRole("checkbox", { name: task });
  await check.click();
  await expect(check).toHaveAttribute("aria-checked", "true");
  await expect(frame.locator(".related-row")).toContainText("Ведёт · " + project);
  await capture(page, info, "person-backlinks");
  if (info.project.name === "iphone") await id("back-to-notes").click();
  else await command(page, "Открыть " + task).click();
  await expect(id("task-properties-edit")).toContainText("Готово");
  await expect(editor).toContainText("Проверить розетки");
  await command(page, "Открыть родительскую заметку " + project).click();
  await expect(check).toHaveAttribute("aria-checked", "true");
  await check.click();
  await expect(check).toHaveAttribute("aria-checked", "false");
  await add(page, "child");
  await expect(editor.locator("h1")).toHaveText("");
  await editor.locator("h1").click();
  await page.keyboard.insertText("Требования к свету");
  await command(page, "Открыть родительскую заметку " + project).click();
  await expect(editor.locator("h1")).toHaveText(project);
  await expect(command(page, "Открыть Требования к свету")).toHaveCount(0);
  await expect(frame.locator(".related-row").first()).toContainText("Ведёт · " + person);
  await capture(page, info, "project-overview");
  await setAppTheme(page, "dark");
  await capture(page, info, "project-overview-dark");
  await expect.poll(async () => {
    const saved = await notes(page);
    const parent = saved.find((n) => n.title === project);
    const child = saved.find((n) => n.title === task);
    const owner = saved.find((n) => n.title === person);
    const nested = saved.find(n => n.title === "Требования к свету");
    return !!parent && !!child && !!owner && child.content.attrs?.parentId === parent.id &&
      nested?.content.attrs?.parentId === parent.id &&
      child.content.attrs?.taskStatus === "todo" && child.content.attrs?.properties?.[0]?.value === owner.id &&
      owner.content.attrs?.properties?.[0]?.value === "Архитектор" &&
      parent.content.attrs?.properties?.[0]?.value === "Подготовка" && !parent.preview.includes("Подготовка");
  }, { timeout: 15000 }).toBe(true);
  await page.reload();
  await id("nav-notes").click();
  await page.getByRole("button", { name: person, exact: true }).first().click();
  await expect(command(page, "Открыть " + task)).toBeVisible();
  expect(errors).toEqual([]);
});

test("Typed properties stay outside text undo, survive theme changes and can be removed", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const frame = editorFrame(page);
  await start(page, "Подготовка выставки");
  const token = () => frame.locator("html").evaluate(() =>
    (window as Window & { __DOOMPILE_DOCUMENT_TOKEN__?: string }).__DOOMPILE_DOCUMENT_TOKEN__);
  const original = await token();
  expect(original).toBeTruthy();
  await add(page, "property");
  await id("property-name").fill("Смета");
  await id("property-kind-number").click();
  await id("property-value").fill("0,5");
  await id("property-save").click();
  await expect(frame.locator(".property-row")).toHaveCount(1);
  await command(page, "Добавить свойство").click();
  await id("property-name").fill("Проверено");
  await id("property-kind-checkbox").click();
  await id("property-save").click();
  const checkbox = frame.getByRole("checkbox", { name: "Проверено" });
  await checkbox.click();
  await expect(checkbox).toHaveAttribute("aria-checked", "true");
  await command(page, "Добавить свойство").click();
  await id("property-name").fill("Открытие");
  await id("property-kind-date").click();
  await id("property-tomorrow").click();
  await id("property-save").click();
  await expect(frame.locator(".property-row")).toHaveCount(3);
  await setAppTheme(page, "dark");
  if (info.project.name === "iphone") await page.setViewportSize({ width: 320, height: 665 });
  await capture(page, info, "typed-properties-dark");
  const heading = noteEditor(page).locator("h1");
  await heading.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("!");
  await expect(heading).toContainText("!");
  await editorHistory(page, "undo");
  await expect(heading).toHaveText("Подготовка выставки");
  await expect(checkbox).toHaveAttribute("aria-checked", "true");
  await command(page, "Изменить свойство Смета").click();
  const cost = "Стоимость подготовки выставки";
  await id("property-name").fill(cost);
  await id("property-value").fill("0");
  if (info.project.name === "iphone") {
    await page.setViewportSize({ width: 320, height: 405 });
    await expect(id("property-value")).toBeInViewport();
    await expect(id("property-save")).toBeInViewport();
    await capture(page, info, "edit-short-viewport");
  }
  await id("property-save").click();
  const amount = command(page, cost + " · 0");
  if (info.project.name === "iphone") {
    const name = command(page, "Изменить свойство " + cost);
    await expect.poll(async () => {
      const label = await name.boundingBox(), value = await amount.boundingBox();
      return !!label && !!value && label.y + label.height <= value.y + 1;
    }).toBe(true);
    await capture(page, info, "long-property");
  }
  await amount.click();
  await id("property-delete").click();
  await id("property-confirm-delete").click();
  await expect(frame.locator(".property-row")).toHaveCount(2);
  expect(await token()).toBe(original);
  await expect.poll(async () => (await notes(page)).find(n => n.title === "Подготовка выставки")?.content.attrs?.properties?.map(
    (p: { name: string }) => p.name), { timeout: 15000 }).toEqual(["Проверено", "Открытие"]);
});

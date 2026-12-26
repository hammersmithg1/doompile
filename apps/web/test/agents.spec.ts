import { randomUUID } from "node:crypto";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { isolated as test } from "./isolated";
import { editorFrame, noteEditor, selectText } from "./editor-helpers";

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, scale: "css", animations: "disabled" });
  await info.attach(name, { path, contentType: "image/png" });
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
test("private support ticket, MCP scope, history and activity list", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = (key: string) => page.getByTestId(key);
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("open-agents").click();
  await expect(id("agent-create")).toBeVisible({ timeout: 30000 });
  await capture(page, info, "agent-empty");
  await id("agent-complaint").click();
  await id("agent-message").fill("После смены темы пропала вкладка встречи");
  await capture(page, info, "agent-report");
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("В очереди исправлений", { timeout: 15000 });
  await capture(page, info, "agent-ticket");
  await id("agent-back").click();
  await expect(id("agent-panel")).toContainText("После смены темы");
  await id("agent-settings").click();
  await id("agent-global").click();
  await id("agent-instructions").fill("Пиши коротко");
  await id("agent-save-profile").click();
  await id("agent-global").click();
  await expect(id("agent-instructions")).toHaveValue("Пиши коротко");
  await button(page, "Версии").click();
  await expect(id("agent-panel")).toContainText("Версия 1");
  await id("agent-back").click();
  await id("agent-mcp").click();
  await expect(id("agent-panel")).toContainText("http://127.0.0.1:4191/mcp");
  await id("agent-new-mcp").click();
  await id("agent-profile-name").fill("Исследователь");
  await id("agent-add-branch").click();
  await id("agent-whole-library").click();
  await id("agent-panel")
    .getByRole("button", { name: /^Вся библиотека/ })
    .click();
  await button(page, "Вести свои").click();
  await capture(page, info, "agent-grants");
  await id("agent-save-profile").click();
  await id("agent-save-profile").click();
  await expect(id("agent-panel")).toContainText("Исследователь");
  await capture(page, info, "agent-settings");
  await id("agent-close").click();
  await page.reload();
  await id("open-agents").click();
  await expect(id("agent-panel")).toContainText("После смены темы");
  await capture(page, info, "agent-threads");
  expect(errors).toEqual([]);
});

test("annotate a meeting, review an exact replacement, approve a service and control this device", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const account = await page.request.post("/api/auth/development?agents=1&fixture=" + randomUUID());
  expect(account.ok()).toBe(true);
  expect((await (await page.request.get("/api/v2/notes")).json()).notes).toEqual([]);
  const noteId = randomUUID();
  const stamp = new Date().toISOString();
  const original = "Необходимо провести согласование макета";
  const note = {
    id: noteId,
    title: "Встреча со студией",
    updatedAt: stamp,
    createdAt: stamp,
    revision: 0,
    preview: "",
    deletedAt: null,
    content: {
      type: "doc",
      attrs: { editorVersion: 2 },
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Встреча со студией" }] },
        { type: "paragraph", content: [{ type: "text", text: original }] },
        { type: "paragraph", content: [{ type: "text", text: "Показ в пятницу" }] },
      ],
    },
  };
  expect((await page.request.put("/api/v2/notes/" + noteId, { data: { note, baseRevision: 0 } })).ok()).toBe(true);
  await page.goto("/notes/" + noteId);
  const id = (key: string) => page.getByTestId(key);
  const panel = id("agent-panel");
  await expect(noteEditor(page)).toContainText(original, { timeout: 45000 });
  await id("open-agents").click();
  await id("agent-settings").click();
  await id("agent-accounts").click({ timeout: 30000 });
  await id("agent-account-name").fill("Рабочий");
  await id("agent-connect").click();
  await expect(panel).toContainText("Подключён · сервисов 1", { timeout: 15000 });
  await id("agent-back").click();
  await id("agent-new-profile").click();
  await id("agent-profile-name").fill("Редактор");
  await panel.getByRole("button", { name: /^Рабочий/ }).click();
  await panel.getByRole("button", { name: /это устройство/ }).click();
  await button(page, "Тема · Авто").click();
  await panel.getByRole("button", { name: /^Тестовые задачи/ }).click();
  await button(page, "Тестовые задачи · Спросить").click();
  await id("agent-instructions").fill("Предлагай правки рядом с оригиналом");
  await id("agent-save-profile").click();
  await expect(panel).toContainText("Редактор");
  await id("agent-close").click();
  await selectText(page, original);
  const annotate = editorFrame(page).getByRole("button", { name: "Поручить агенту" });
  await expect(annotate).toBeVisible();
  await capture(page, info, "agent-annotation");
  await annotate.click();
  await expect(panel).toContainText(original);
  await button(page, "Перепиши короче").click();
  await expect(id("agent-send")).toBeEnabled();
  await capture(page, info, "agent-composer");
  await id("agent-send").click();
  await expect(id("agent-approve")).toBeVisible({ timeout: 15000 });
  await capture(page, info, "agent-suggestion");
  await id("agent-approve").click();
  await expect(panel).toContainText("Изменения подтверждены", { timeout: 15000 });
  await id("agent-message").fill("Делай");
  await id("agent-send").click();
  await expect(id("agent-approve")).toBeVisible({ timeout: 15000 });
  await expect(panel).toContainText("create_task");
  await capture(page, info, "agent-service");
  await id("agent-approve").click();
  await expect(panel).toContainText("Сервис ответил", { timeout: 15000 });
  await id("agent-message").fill("Тёмная тема");
  await id("agent-send").click();
  await expect(panel).toContainText("Получено подтверждение устройства", { timeout: 25000 });
  await capture(page, info, "agent-done-dark");
  await id("agent-close").click();
  await expect(noteEditor(page)).toContainText("Согласовать макет", { timeout: 15000 });
  await expect(noteEditor(page)).toContainText("Показ в пятницу");
  await expect(noteEditor(page)).not.toContainText(original);
  expect(errors).toEqual([]);
});

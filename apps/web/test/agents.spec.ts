import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { accessPresets, emptyProfile } from "../../../packages/app/src/agents";
import { isolated as test } from "./isolated";
import { editorFrame, noteEditor, selectText } from "./editor-helpers";

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path, scale: "css", animations: "disabled" });
  await info.attach(name, { path, contentType: "image/png" });
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("MCP consent shows the selected scope and requires an explicit profile", async ({ page, baseURL }, info) => {
  const { user } = await (await page.request.get("/api/session")).json();
  const headers = { origin: baseURL!, "X-Doompile-User-ID": user.id };
  const value = {
    ...emptyProfile("mcp"),
    name: "Подготовка материалов к встрече",
    rules: [{ root: "*", tree: true, actions: { ...accessPresets.author.actions, create: "ask" } }],
  };
  const saved = await page.request.post("/api/v2/agents", { headers, data: { action: "profile", value } });
  expect(saved.ok()).toBe(true);
  let profile = await saved.json();
  const state = randomUUID();
  const redirect = "https://chatgpt.com/connector_platform_oauth_redirect";
  const params = new URLSearchParams({
    client_id: "https://chatgpt.com/oauth/client.json",
    redirect_uri: redirect,
    resource: baseURL + "/mcp",
    response_type: "code",
    scope: "notes offline_access",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url"),
    state,
  });
  await page.goto("/api/mcp/authorize?" + params);
  const radio = page.getByRole("radio");
  await expect(radio).toHaveAccessibleName(/Подготовка материалов/);
  await expect(radio).not.toBeChecked();
  expect(await page.locator("form").evaluate((form: HTMLFormElement) => form.checkValidity())).toBe(false);
  await expect(page.locator("label")).toContainText("Создавать (с подтверждением)");
  await expect(page.locator("label")).toContainText("Daily недоступен");
  await radio.check();
  await expect(button(page, "Подключить")).toBeInViewport({ ratio: 1 });
  await capture(page, info, "agent-consent");
  if (info.project.name === "iphone") {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.emulateMedia({ colorScheme: "dark" });
    const renamed = await page.request.post("/api/v2/agents", {
      headers,
      data: { action: "profile", value: { ...profile, name: "ПодготовкаМатериалов".repeat(4).slice(0, 64) } },
    });
    expect(renamed.ok()).toBe(true);
    profile = await renamed.json();
    await page.reload();
    await expect(radio).not.toBeChecked();
    await expect(radio).toHaveValue(profile.id + "." + profile.version);
    await radio.check();
    await button(page, "Подключить").scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await capture(page, info, "agent-consent-narrow");
  }
  // Inspect the callback without sending the browser or a code to ChatGPT.
  const consent = await page.request.post(page.url(), {
    headers,
    maxRedirects: 0,
    form: {
      choice: "yes",
      profile: await radio.inputValue(),
      binding: await page.locator('input[name="binding"]').inputValue(),
    },
  });
  expect(consent.status()).toBe(303);
  const callback = new URL(consent.headers().location);
  expect(callback.origin + callback.pathname).toBe(redirect);
  expect(callback.searchParams.get("state")).toBe(state);
  expect(callback.searchParams.has("code")).toBe(true);
  const disabled = await page.request.post("/api/v2/agents", {
    headers,
    data: { action: "profile", value: { ...profile, enabled: false } },
  });
  expect(disabled.ok()).toBe(true);
});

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
  await expect(id("agent-panel")).toContainText("Браузер");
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
  await capture(page, info, "agent-mcp");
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

async function useAgentAccount(page: Page) {
  const account = await page.request.post("/api/auth/development?agents=1&fixture=" + randomUUID());
  expect(account.ok()).toBe(true);
  expect((await (await page.request.get("/api/v2/notes")).json()).notes).toEqual([]);
}
async function configureAgent(page: Page, shortcut = false) {
  const id = (key: string) => page.getByTestId(key);
  const panel = id("agent-panel");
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
  if (shortcut) await button(page, "Сочетания клавиш · Авто").click();
  await panel.getByRole("button", { name: /^Тестовые задачи/ }).click();
  await button(page, "Тестовые задачи · Спросить").click();
  await id("agent-instructions").fill("Предлагай правки рядом с оригиналом");
  await id("agent-save-profile").click();
  await expect(panel).toContainText("Редактор");
}

test("annotate a meeting, review an exact replacement, approve a service and control this device", async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await useAgentAccount(page);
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
  expect((await page.request.put("/api/v2/notes/" + noteId, { data: { note, baseRevision: 0 } })).ok()).toBe(
    true,
  );
  await page.goto("/notes/" + noteId);
  const id = (key: string) => page.getByTestId(key);
  const panel = id("agent-panel");
  await expect(noteEditor(page)).toContainText(original, { timeout: 45000 });
  await configureAgent(page);
  await id("agent-try").click();
  await expect(panel).toContainText("Проверка инструкций");
  await expect(panel).not.toContainText("Управлять устройством");
  await id("agent-message").fill("Делай");
  await id("agent-send").click();
  await expect(panel).toContainText("Ответ на пример без действий", { timeout: 15000 });
  await capture(page, info, "agent-preview");
  await id("agent-close").click();
  await selectText(page, original);
  const annotate = editorFrame(page).getByRole("button", { name: "Поручить агенту" });
  await expect(annotate).toBeVisible();
  await capture(page, info, "agent-annotation");
  await annotate.click();
  await expect(panel).toContainText(original);
  await button(page, "Без управления").click();
  await panel.getByRole("button", { name: /Браузер.*это устройство/ }).click();
  await button(page, "Перепиши короче").click();
  await expect(id("agent-send")).toBeEnabled();
  if (info.project.name === "desktop") {
    const originalSize = page.viewportSize()!;
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect(id("desktop-shell")).toHaveCSS("width", "666px");
    await capture(page, info, "agent-pinned");
    await page.setViewportSize({ width: 900, height: 670 });
    await expect(panel).toHaveCSS("width", "900px");
    await expect(id("agent-message")).toHaveValue("Перепиши короче");
    await capture(page, info, "agent-overlay");
    await page.setViewportSize(originalSize);
    await expect(panel).toContainText(original);
  }
  await capture(page, info, "agent-composer");
  await id("agent-send").click();
  await expect(id("agent-approve")).toBeVisible({ timeout: 15000 });
  await capture(page, info, "agent-suggestion");
  await id("agent-back").click();
  await button(page, "Решения").click();
  await id("agent-thread-search").fill("ВСТРЕЧА рабочий");
  const row = panel.getByRole("button", { name: /Встреча со студией.*Перепиши короче/ });
  await expect(row).toContainText("Правка выделения");
  await expect(row).toContainText("Редактор · Рабочий");
  await id("agent-thread-search").fill("Другой аккаунт");
  await expect(panel).toContainText("Нет диалогов по этому фильтру.");
  await id("agent-thread-search").fill("Встреча");
  await expect(row).toBeVisible();
  await capture(page, info, "agent-waiting");
  await row.click();
  await expect(id("agent-approve")).toBeVisible();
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

test("desktop shortcut persists across restart and can be undone after a theme change", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const id = (key: string) => page.getByTestId(key);
  const panel = id("agent-panel");
  await useAgentAccount(page);
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await configureAgent(page, true);
  await button(page, "Начать диалог").click();
  await id("agent-message").fill("Тёмная тема");
  await id("agent-send").click();
  await expect(panel).toContainText("Получено подтверждение устройства", { timeout: 25000 });
  await id("agent-message").fill("Сочетание");
  await id("agent-send").click();
  await expect(panel.getByText("Получено подтверждение устройства.")).toHaveCount(2, { timeout: 25000 });
  await id("agent-back").click();
  await id("agent-settings").click();
  await expect(panel).toContainText("Shift + L");
  await capture(page, info, "agent-shortcut");
  await id("agent-close").click();
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  const verifyCapture = async (keys: string) => {
    await page.keyboard.press("Control+k");
    await expect(id("desktop-search-input")).toBeFocused();
    await page.keyboard.press(keys);
    await expect(id("daily-composer")).toBeFocused();
  };
  await verifyCapture("Control+Shift+KeyL");
  await id("open-agents").click();
  await id("agent-settings").click();
  await expect(panel).toContainText("Shift + L");
  await id("agent-shortcut-undo").click();
  await expect(id("agent-global")).toBeVisible();
  await expect(panel).not.toContainText("Shift + L");

  await id("agent-close").click();
  await verifyCapture("Control+Shift+Enter");
  expect(errors).toEqual([]);
});

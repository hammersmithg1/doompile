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

test("MCP consent shows the selected scope and requires an explicit profile", async ({
  page,
  baseURL,
}, info) => {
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
  await expect(id("agent-message")).toBeEditable({ timeout: 30000 });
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
async function agentApi(page: Page, baseURL: string) {
  const { user } = await (await page.request.get("/api/session")).json();
  const headers = { origin: baseURL, "X-Doompile-User-ID": user.id };
  return async (action: string, value?: unknown) => {
    const response = await page.request.post("/api/v2/agents", { headers, data: { action, value } });
    expect(response.ok()).toBe(true);
    return response.json();
  };
}

test("a connected account starts immediately without adopting existing ChatGPT notebook grants", async ({
  page,
  baseURL,
}, info) => {
  await useAgentAccount(page);
  const api = await agentApi(page, baseURL!);
  const mcp = await api("profile", {
    ...emptyProfile("mcp"),
    rules: [{ root: "*", tree: true, actions: accessPresets.author.actions }],
  });
  const login = await api("connect", "Личный");
  await api("status", login.id);
  const id = (key: string) => page.getByTestId(key);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("open-agents").click();
  await id("agent-settings").click();
  await expect(id("agent-identity")).toBeVisible({ timeout: 30000 });
  await expect(id("agent-accounts")).toContainText("Личный");
  await expect(id("agent-panel")).not.toContainText(/MCP|Поддержка|Профили/);
  await expect(id("agent-profile-" + mcp.id)).toHaveCount(0);
  await capture(page, info, "agent-connected");
  await id("agent-mcp").click();
  await expect(id("agent-profile-" + mcp.id)).toContainText("Внешний доступ");
  await id("agent-profile-" + mcp.id).click();
  await expect(id("agent-profile-name")).toHaveValue("Внешний доступ");
  await id("agent-back").click();
  await expect(id("agent-new-mcp")).toBeVisible();
  await capture(page, info, "agent-external-rights");
  await id("agent-back").click();
  await id("agent-back").click();
  await expect(id("agent-setup")).toContainText("Только вложения");
  await id("agent-message").fill("Составь план встречи");
  await id("agent-setup").click();
  await button(page, "Настроить доступ").click();
  await expect(id("agent-profile-name")).toBeVisible();
  await id("agent-back").click();
  await expect(id("agent-message")).toHaveValue("Составь план встречи");
  expect((await api("snapshot")).profiles).toEqual([mcp]);
  await capture(page, info, "agent-first-message");
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("Готово", { timeout: 15000 });
  const { profiles, threads } = await api("snapshot");
  expect(profiles).toHaveLength(2);
  expect(profiles).toContainEqual(mcp);
  expect(profiles).toContainEqual({
    ...emptyProfile("agent"),
    id: threads[0].profile,
    version: 1,
    runtime: login.id,
  });
  expect(threads[0].runtime).toBe(login.id);
  await id("agent-back").click();
  await id("agent-plus").click();
  await id("agent-complaint").click();
  await id("agent-account").click();
  await id("agent-picker")
    .getByRole("button", { name: /^Без разбора/ })
    .click();
  await expect(id("agent-account")).toContainText("Без разбора");
  await id("agent-message").fill("Уточнить поведение панели");
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("В очереди исправлений", { timeout: 15000 });
  expect((await api("snapshot")).threads[0].runtime).toBeNull();
});

test("sign in from a draft, keep the text and choose explicitly between accounts", async ({
  page,
  baseURL,
}, info) => {
  await useAgentAccount(page);
  const api = await agentApi(page, baseURL!);
  const id = (key: string) => page.getByTestId(key);
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("open-agents").click();
  await expect(id("agent-onboard")).toBeVisible({ timeout: 30000 });
  await expect(id("agent-message")).toBeEditable();
  await capture(page, info, "agent-onboarding");
  await id("agent-create").click();
  await id("agent-message").fill("Составь повестку встречи");
  await expect(id("agent-send")).toBeDisabled();
  await id("agent-onboard").click();
  await id("agent-isolated").click();
  await expect(id("agent-connect")).toBeEnabled();
  await capture(page, info, "agent-signin");
  await id("agent-connect").click();
  await expect(id("agent-start")).toHaveText("Вернуться в чат", { timeout: 15000 });
  await expect(id("agent-device-code")).toHaveCount(0);
  await capture(page, info, "agent-just-connected");
  await id("agent-start").click();
  await expect(id("agent-message")).toHaveValue("Составь повестку встречи");
  await expect(id("agent-send")).toBeEnabled();
  expect((await api("snapshot")).threads).toHaveLength(0);
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("Готово", { timeout: 15000 });
  await id("agent-back").click();
  await id("agent-settings").click();
  await id("agent-accounts").click();
  await id("agent-add-account").click();
  await id("agent-account-name").fill("Рабочий");
  await id("agent-connect").click();
  await expect(id("agent-start")).toHaveText("Написать сообщение", { timeout: 15000 });
  await id("agent-start").click();
  await expect(id("agent-account")).toContainText("Рабочий");
  await id("agent-close").click();
  await page.reload();
  await id("open-agents").click();
  await id("agent-create").click({ timeout: 30000 });
  await id("agent-message").fill("Собери идеи для встречи");
  await expect(id("agent-account")).toContainText("Рабочий");
  const accounts = (await api("snapshot")).runtimes;
  await id("agent-account").click();
  await capture(page, info, "agent-pick-account");
  await id("agent-select-" + accounts[0].id).click();
  await expect(id("agent-account")).toContainText("Codex");
  await id("agent-account").click();
  await id("agent-select-" + accounts[1].id).click();
  await expect(id("agent-setup")).toContainText("Только вложения");
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("Готово", { timeout: 15000 });
  const { threads, runtimes } = await api("snapshot");
  expect(threads[0].runtime).toBe(runtimes[1].id);
  expect(threads[1].runtime).toBe(runtimes[0].id);
});

async function configureAgent(page: Page, shortcut = false) {
  const id = (key: string) => page.getByTestId(key);
  const panel = id("agent-panel");
  await id("open-agents").click();
  await id("agent-settings").click();
  await id("agent-accounts").click({ timeout: 30000 });
  await id("agent-account-name").fill("Рабочий");
  await id("agent-connect").click();
  await expect(panel).toContainText("Сервисов · 1", { timeout: 15000 });
  await id("agent-back").click();
  await id("agent-access").click();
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
  await id("agent-back").click();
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
  await id("agent-setup").click();
  await button(page, "Без управления устройством").click();
  await id("agent-setup").click();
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
  await id("agent-history").click();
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
  await id("agent-back").click();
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

test("Void keeps one name and avatar across subscriptions and remembers a draft through Claude login", async ({
  page,
  baseURL,
}, info) => {
  await useAgentAccount(page);
  const api = await agentApi(page, baseURL!);
  const id = (key: string) => page.getByTestId(key);
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("open-agents").click();
  const draft = "Проверь календарь встречи";
  await id("agent-message").fill(draft);
  await id("agent-settings").click();
  await id("agent-identity").click();
  await expect(id("agent-name")).toHaveValue("Void");
  await id("agent-avatar-2").click();
  await id("agent-name").fill("Шторм");
  await capture(page, info, "agent-identity");
  await id("agent-save-identity").click();
  await expect(id("agent-identity")).toContainText("Шторм", { timeout: 15000 });
  expect((await api("overview")).identity).toMatchObject({ name: "Шторм", avatar: "🪐" });
  await id("agent-identity").click();
  const chooser = page.waitForEvent("filechooser");
  await id("agent-photo").click();
  const photo = page.waitForResponse((response) => response.request().headers()["x-doompile-avatar"] === "1");
  await (
    await chooser
  ).setFiles({ name: "avatar.png", mimeType: "image/png", buffer: await id("agent-avatar-0").screenshot() });
  expect((await photo).ok()).toBe(true);
  await id("agent-save-identity").click();
  await expect(id("agent-identity")).toContainText("Шторм", { timeout: 15000 });
  expect((await api("overview")).identity.avatar).toMatch(/^data:image\/png;base64,/);
  await id("agent-back").click();
  await expect(id("agent-message")).toHaveValue(draft);
  await id("agent-onboard").click();
  await id("agent-provider-claude").click();
  await id("agent-isolated").click();
  await id("agent-account-name").fill("Студия");
  await id("agent-connect").click();
  await capture(page, info, "agent-claude-login");
  await id("agent-claude-code").fill("fixture-confirmation");
  await id("agent-authorize").click();
  await id("agent-start").click({ timeout: 15000 });
  await expect(id("agent-message")).toHaveValue(draft);
  await expect(id("agent-account")).toContainText("Студия");
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("Готово", { timeout: 15000 });
  await id("agent-back").click();
  await expect(id("agent-panel")).toContainText("Шторм");
  const { threads, runtimes } = await api("snapshot");
  expect(threads[0].runtime).toBe(runtimes[0].id);
  expect(runtimes[0]).toMatchObject({ provider: "claude", target: "isolated" });
  await id("agent-settings").click();
  await id("agent-identity").click();
  await button(page, "Вернуть Void").click();
  await id("agent-save-identity").click();
  await expect(id("agent-identity")).toContainText("Void", { timeout: 15000 });
  expect((await api("overview")).identity).toMatchObject({ name: "Void", avatar: "" });
});
test("Void opens in one tap, shows recent chats and quotas and accepts a development request", async ({
  page,
  baseURL,
}, info) => {
  await useAgentAccount(page);
  const api = await agentApi(page, baseURL!);
  const { id: runtime } = await api("connect", {
    target: "primary",
    provider: "codex",
    name: "Codex · сервер",
  });
  await api("quota", runtime);
  const profile = await api("profile", { ...emptyProfile("agent"), runtime });
  for (const text of [
    "Разобрать заметки за неделю",
    "Собрать вопросы к встрече",
    "Проверить задачи в проекте",
  ]) {
    const t = await api("send", {
      text,
      profile: profile.id,
      version: profile.version,
      runtime,
      requestId: randomUUID(),
    });
    await expect.poll(async () => (await api("snapshot", { selected: t.id })).threads[0].status).toBe("done");
  }
  const id = (key: string) => page.getByTestId(key);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  if (info.project.name === "iphone") {
    await expect(id("nav-agent")).toBeInViewport({ ratio: 1 });
    const box = (await id("nav-bar").boundingBox())!;
    const x = box.x + 26,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const [delta, state] of [
      [48, "partial"],
      [140, "full"],
    ] as const) {
      await page.mouse.move(x + delta, y, { steps: 10 });
      const icon = id("nav-daily-icon");
      await expect(icon).toBeInViewport({ ratio: 1 });
      await expect(icon).toHaveCSS("opacity", "1");
      await capture(page, info, "agent-pull-" + state);
      if (state === "partial") {
        // Keep the gesture down. Looking at just the two settled states
        // misses the moment the label crosses the selected tab's icon.
        for (let drag = delta; drag <= 100; drag += 4) {
          await page.mouse.move(x + drag, y);
          const gap = await icon.evaluate(async (el) => {
            await new Promise(requestAnimationFrame);
            const title = document.querySelector('[data-testid="nav-daily-label"]')!.parentElement!;
            if (Number(getComputedStyle(title).opacity) === 0) return null;
            return title.getBoundingClientRect().left - el.getBoundingClientRect().right;
          });
          if (gap !== null) expect(gap).toBeGreaterThanOrEqual(0);
        }
      }
    }
    await page.mouse.up();
    await expect(id("nav-profile")).toBeInViewport({ ratio: 1 });
    await expect(id("nav-daily-icon")).toBeInViewport({ ratio: 1 });
    await expect(id("nav-daily")).toHaveAttribute("aria-selected", "true");
    await id("nav-daily").click();
  } else {
    await expect(id("agent-quota")).toContainText("82%");
    await expect(id("agent-quota")).toContainText("57%");
  }
  await capture(page, info, "agent-sidebar");
  await id("open-agents").click();
  await expect(id("agent-message")).toBeEditable();
  await expect(id("agent-recents")).toContainText("Проверить задачи в проекте");
  await expect(id("agent-onboard")).toHaveCount(0);
  await capture(page, info, "agent-recents");
  await id("agent-message").fill("Сохрани этот черновик");
  await id("agent-create").click();
  await expect(id("agent-message")).toHaveValue("");
  await id("agent-back").click();
  await expect(id("agent-message")).toHaveValue("Сохрани этот черновик");
  await id("agent-plus").click();
  await id("agent-develop").click();
  await id("agent-message").fill("При выдвижении профиля покажи активную вкладку");
  await capture(page, info, "agent-develop");
  await id("agent-send").click();
  await expect(id("agent-panel")).toContainText("Патч подготовлен", { timeout: 15000 });
  const thread = (await api("snapshot")).threads[0];
  expect(thread).toMatchObject({ develop: true, runtime });
  expect(thread.ticket).toBeTruthy();
  await capture(page, info, "agent-proposal");
});
test("Void attaches the open note and @ links notes, people and files to just this message", async ({
  page,
  baseURL,
}, info) => {
  await useAgentAccount(page);
  const api = await agentApi(page, baseURL!);
  await api("connect", { target: "primary", provider: "codex", name: "Codex" });
  const id = (key: string) => page.getByTestId(key);
  const add = async (title: string, person = false) => {
    const key = randomUUID(),
      stamp = new Date().toISOString();
    const note = {
      id: key,
      title,
      createdAt: stamp,
      updatedAt: stamp,
      revision: 0,
      preview: "",
      deletedAt: null,
      content: {
        type: "doc",
        attrs: { editorVersion: 2, ...(person && { person: true }) },
        content: [
          { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
          { type: "paragraph", content: [{ type: "text", text: "Обсудить сроки" }] },
        ],
      },
    };
    expect((await page.request.put("/api/v2/notes/" + key, { data: { note, baseRevision: 0 } })).ok()).toBe(
      true,
    );
    return key;
  };
  const current = await add("Встреча со студией"),
    notes = await add("План запуска"),
    person = await add("Ирина", true),
    file = randomUUID();
  expect(
    (
      await page.request.put("/api/v2/files/" + file, {
        headers: { "X-Doompile-Filename": encodeURIComponent("Бриф.md") },
        data: Buffer.from("План на март"),
      })
    ).ok(),
  ).toBe(true);
  try {
    await page.goto("/notes/" + current);
    await expect(noteEditor(page)).toContainText("Обсудить сроки", { timeout: 45000 });
    await id("open-agents").click();
    await expect(id("agent-attachment-" + current)).toBeVisible();
    await id("agent-attachment-" + current).click();
    await expect(id("agent-attachment-" + current)).toHaveCount(0);
    const input = id("agent-message");
    await input.fill("Сверь сроки @");
    await expect(id("agent-mention-" + person)).toContainText("Человек");
    await expect(id("agent-mention-" + file)).toContainText("Файл");
    await expect(id("agent-mention-" + notes)).toContainText("Заметка");
    await capture(page, info, "agent-mentions");
    await id("agent-mention-" + notes).click();
    await expect(input).toHaveValue("Сверь сроки ");
    await input.pressSequentially("@");
    await id("agent-mention-" + person).click();
    await id("agent-plus").click();
    await id("agent-attach").click();
    await id("agent-mention-" + file).click();
    for (const key of [notes, person, file]) await expect(id("agent-attachment-" + key)).toBeVisible();
    await expect(id("agent-attachment-" + file)).toBeInViewport({ ratio: 0.99 });
    await capture(page, info, "agent-attachments");
    await id("agent-send").click();
    await expect(id("agent-panel")).toContainText("Готово", { timeout: 15000 });
    await expect(id("agent-attachment-" + current)).toBeVisible();
    const t = (await api("snapshot")).threads[0];
    const log = await api("snapshot", { selected: t.id });
    expect(log.events[0].references.map((r: { id: string }) => r.id)).toEqual([notes, person, file]);
    await id("agent-close").click();
    await selectText(page, "Обсудить сроки");
    await editorFrame(page).getByRole("button", { name: "Поручить агенту" }).click();
    await expect(id("agent-selection")).toBeVisible();
    await id("agent-detach-selection").click();
    await expect(id("agent-selection")).toHaveCount(0);
    await expect(id("agent-attachment-" + current)).toHaveCount(0);
  } finally {
    expect((await page.request.post("/api/v2/files", { data: { action: "trash", ids: [file] } })).ok()).toBe(
      true,
    );
  }
});

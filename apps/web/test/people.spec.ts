import { randomUUID } from "node:crypto";
import { devices, expect } from "@playwright/test";
import { isolated as test } from "./isolated";
import { editorFrame, editorHistory, enterParagraph, noteEditor } from "./editor-helpers";
import type { Note } from "../../../packages/app/src/model";

test("People share aliases across assignments, note fields and editable @mentions", async ({ page }, info) => {
  const name = "Елена Орлова";
  const alias = "orchid";
  const project = "Сценарий встречи";
  const task = "Подготовить описание";
  const id = (value: string) => page.getByTestId(value);
  const frame = editorFrame(page);
  const editor = noteEditor(page);
  const command = (name: string) => frame.getByRole("button", { name, exact: true });
  const result = page.getByTestId(/^person-select-/).filter({ hasText: name });
  const close = () => page.getByRole("dialog").getByRole("button", { name: "Закрыть", exact: true }).click();
  const notes = async (): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
  const capture = async (label: string) => {
    const path = info.outputPath(label + ".png");
    await page.screenshot({ path, scale: "css" });
    await info.attach(label, { path, contentType: "image/png" });
  };
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("nav-notes").click();
  await expect(id("people-button")).toHaveCount(0);
  if (info.project.name === "iphone") await id("nav-search").click({ delay: 650 });
  else await id("nav-profile").click();
  await id("people-button").click();
  await expect(id("contacts-toggle")).toHaveCount(0);
  await id("person-search").fill(name);
  await id("person-create").click();
  await expect(editor.locator("h1")).toHaveText(name);
  await editor.locator("p").first().click();
  await page.keyboard.insertText("Встречаемся в четверг");
  await id("note-more").click();
  await id("note-person").click();
  await id("person-add-alias").click();
  await id("person-alias-label").fill("Telegram");
  await id("person-alias-value").fill(alias);
  await capture("people-alias");
  await id("person-save-alias").click();
  await expect(id("person-add-alias")).toBeVisible();
  await close();
  await expect(command("Telegram · " + alias)).toBeVisible();
  await expect.poll(async () => (await notes()).filter(note => note.content.attrs?.person).length).toBe(1);
  const person = (await notes()).find(note => note.content.attrs?.person)!;

  if (info.project.name === "iphone") await id("back-to-notes").click();
  await id("nav-notes").click();
  await id("create-note").click();
  await editor.locator("h1").click();
  await page.keyboard.insertText(project);
  await enterParagraph(page);
  await page.keyboard.insertText("team@example.invalid ");
  const suggest = frame.locator("#mention-person");
  await expect(suggest).toBeHidden();
  await page.keyboard.type("@orc");
  await expect(suggest).toBeVisible();
  await capture("people-suggestion");
  await suggest.click();
  await expect(id("person-search")).toHaveValue("orc");
  await close();
  await expect(editor.locator("p").first()).toHaveText("team@example.invalid @orc");
  await expect(editor).toBeFocused();
  await page.keyboard.type("hid");
  await suggest.click();
  await expect(result).toHaveCount(1);
  await result.click();
  const link = editor.locator('a[title="Упоминание"]');
  await expect(link).toHaveText("@" + name);
  await expect(link).toHaveAttribute("href", new URL(page.url()).origin + "/notes/" + person.id);
  await editorHistory(page, "undo");
  await expect(link).toHaveCount(0);
  await expect(editor).toContainText("@" + alias);
  await editorHistory(page, "redo");
  await expect(link).toHaveText("@" + name);

  await id("note-add").click();
  await id("note-add-task").click();
  await id("task-title").fill(task);
  await id("task-assignee").click();
  await id("person-search").fill("Отменённая запись");
  await id("person-create").click();
  await close();
  await id("note-add").click();
  await id("note-add-task").click();
  await id("task-title").fill(task);
  await id("task-assignee").click();
  await id("person-search").fill(alias);
  await expect(result).toHaveCount(1);
  await capture("people-assignment");
  await result.click();
  await expect(id("task-title")).toHaveValue(task);
  await expect(id("task-assignee")).toContainText(name);
  await id("save-task").click();
  await expect(command("Открыть " + task)).toBeVisible();

  await id("note-add").click();
  await id("note-add-property").click();
  await id("property-name").fill("На связи");
  await id("property-kind-note").click();
  await id("property-search").fill(alias);
  await id("property-select-" + person.id).click();
  await id("property-save").click();
  await expect(command("Открыть " + name)).toBeVisible();
  await link.click();
  await expect(editor.locator("h1")).toHaveText(name);
  await expect(editor).toContainText("Встречаемся в четверг");
  await expect(frame.locator(".related-row").filter({ hasText: project }).filter({ hasText: "Упоминание" })).toHaveCount(1);
  await expect(frame.locator(".related-row").filter({ hasText: task })).toContainText("Исполнитель");
  await capture("people-backlinks");
  await expect.poll(async () => (await notes()).filter(note => note.title === task).length).toBe(1);
  const saved = await notes();
  expect(saved.filter(note => note.content.attrs?.person).map(note => note.id)).toEqual([person.id]);
  expect(saved.find(note => note.title === task)?.content.attrs?.properties[0].value).toBe(person.id);
  expect(saved.some(note => note.title === "Отменённая запись")).toBe(false);
});

test("Synced people stay out of the tree and merge into one note with working private links", async ({ page, browser }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const mobile = info.project.name === "iphone";
  const editor = noteEditor(page);
  const notes = async (): Promise<Note[]> => (await (await page.request.get("/api/v2/notes")).json()).notes;
  const capture = async (label: string) => {
    const path = info.outputPath(label + ".png");
    await page.screenshot({ path, scale: "css" });
    await info.attach(label, { path, contentType: "image/png" });
  };
  const seed = async (title: string, text: string, person = true) => {
    const key = randomUUID();
    const now = new Date().toISOString();
    const note = { id: key, title, createdAt: now, updatedAt: now, deletedAt: null, preview: text,
      content: { type: "doc", attrs: { editorVersion: 2, ...(person && { person: true, contactTitle: true }) },
        content: [
          { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: title }] },
          { type: "paragraph", content: [{ type: "text", text }] },
        ] } };
    expect((await page.request.put("/api/v2/notes/" + key, { data: { baseRevision: 0, note } })).ok()).toBe(true);
    return key;
  };
  const project = await seed("План поездки", "Билеты и документы", false);
  const first = await seed("Марина Алексеева", "Договорились о встрече в пятницу.");
  const second = await seed("Марина из студии", "Прислать программу выставки.");
  await page.goto("/doompile");
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await id("nav-notes").click();
  await expect(id("tree-all-" + project)).toBeVisible();
  for (const key of [first, second]) {
    await expect(id("tree-all-" + key)).toHaveCount(0);
    await expect(id("tree-recent-" + key)).toHaveCount(0);
    await expect(id("tree-favorites-" + key)).toHaveCount(0);
    await expect(id("result-" + key)).toHaveCount(0);
  }
  await capture("people-hidden");
  if (mobile) await id("nav-search").click();
  else await id("desktop-search-input").click();
  const panel = id("search-results");
  await expect(panel.getByTestId("scope-people")).toBeInViewport({ ratio: 0.99 });
  await panel.getByTestId("scope-people").click();
  await expect(panel.getByTestId(/^result-/).first()).toHaveAttribute("data-testid", "result-" + first);
  await expect(panel.getByTestId("result-" + second)).toBeVisible();
  await expect(panel.getByTestId("result-" + project)).toHaveCount(0);
  await capture("people-list");
  await panel.getByTestId("result-" + first).click();
  await expect(editor.locator("h1")).toHaveText("Марина Алексеева", { timeout: 30000 });
  if (mobile) {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ ...viewport, width: 320 });
    for (const key of ["back-to-notes", "person-card", "pin-document", "note-add", "note-more"])
      await expect(id(key)).toBeInViewport({ ratio: 1 });
    await capture("people-narrow");
    await page.setViewportSize(viewport);
  }
  await id("person-card").click();
  await id("person-add-alias").click();
  await id("person-alias-value").fill("Marina A.");
  await id("person-save-alias").click();
  await expect(page.getByRole("dialog")).toContainText("Marina A.");
  await capture("people-card");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => document.documentElement.dataset.noteUrl = value,
    } });
  });
  await id("person-copy-link").click();
  await expect(id("note-link-copied")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.dataset.noteUrl)).toBe(new URL("/notes/" + first, page.url()).href);
  await page.emulateMedia({ colorScheme: "dark" });
  await id("person-card").click();
  await id("person-merge").click();
  await expect(id("person-select-" + first)).toHaveCount(0);
  await expect(id("person-select-" + project)).toHaveCount(0);
  await id("person-search").fill("студии");
  await id("person-select-" + second).click();
  await expect(id("person-confirm-merge")).toBeVisible();
  await capture("people-merge-dark");
  await page.getByRole("dialog").getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(id("person-merge")).toBeVisible();
  expect((await notes()).filter(n => n.content.attrs?.person)).toHaveLength(2);
  await id("person-merge").click();
  await id("person-select-" + second).click();
  await id("person-confirm-merge").click();
  await expect(page.getByRole("dialog")).toContainText("Марина из студии");
  await page.getByRole("dialog").getByRole("button", { name: "Закрыть", exact: true }).click();
  await expect(editor).toContainText("Прислать программу выставки.");
  await expect.poll(async () => (await notes()).find(n => n.id === second)?.content.attrs?.personMergedInto,
    { timeout: 20000 }).toBe(first);
  const accepted = (await notes()).filter(n => n.content.attrs?.person && !n.deletedAt);
  expect(accepted.map(n => n.id)).toEqual([first]);
  expect(accepted[0].content.attrs?.properties.map((f: { value: string }) => f.value)).toEqual(["Marina A.", "Марина из студии"]);
  // A second client has the account session, but no cache or local contact IDs.
  const context = await browser.newContext({ ...(mobile ? devices["iPhone 13"] : { viewport: page.viewportSize() }), colorScheme: "dark" });
  try {
    await context.addCookies(await page.context().cookies());
    const fresh = await context.newPage();
    await fresh.goto(new URL("/notes/" + second, page.url()).href);
    await expect(noteEditor(fresh).locator("h1")).toHaveText("Марина Алексеева", { timeout: 45000 });
    await expect(noteEditor(fresh)).toContainText("Договорились о встрече в пятницу.");
    await expect(noteEditor(fresh)).toContainText("Прислать программу выставки.");
    const path = info.outputPath("people-redirect-dark.png");
    await fresh.screenshot({ path, scale: "css" });
    await info.attach("people-redirect-dark", { path, contentType: "image/png" });
  } finally { await context.close(); }
});

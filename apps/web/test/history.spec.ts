import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { noteAction, selectText } from "./editor-helpers";

test("offline devices merge lines, retain a late-arriving earlier conflict and restore history", async ({
  page,
  context,
  browser,
}, info) => {
  await page.request.post("/api/auth/development");
  const id = randomUUID(),
    title = `История ${info.project.name}`;
  const content = (...lines: string[]) => ({
    type: "doc",
    content: lines.map((text) => ({
      type: "paragraph",
      content: [{ type: "text", text }],
    })),
  });
  const initial = {
    id,
    title,
    content: content("Первая строка", "Вторая строка", "Третья строка"),
    updatedAt: new Date().toISOString(),
    deletedAt: null,
  };
  expect(
    (
      await page.request.put(`/api/v2/notes/${id}`, {
        data: { note: initial, baseRevision: 0 },
      })
    ).ok(),
  ).toBe(true);
  const other = await browser.newContext({
    storageState: await context.storageState(),
    viewport: page.viewportSize()!,
    baseURL: info.project.use.baseURL,
  });
  const second = await other.newPage();
  const capture = async (name: string) => {
    const path = info.outputPath(`${name}.png`);
    const action =
      name === "history-restored"
        ? page.getByTestId("note-more")
        : page.getByTestId("history-close");
    await expect(action).toBeInViewport();
    await page.screenshot({ path });
    await info.attach(name, { path, contentType: "image/png" });
  };
  const body = (target: typeof page) =>
    target
      .frameLocator('iframe[title="Редактор заметки"]:visible')
      .getByRole("textbox", { name: "Текст заметки" });
  const focus = (target: typeof page) =>
    target.evaluate(() => window.dispatchEvent(new Event("focus")));
  const synced = (target: typeof page) =>
    // The local Next dev server compiles the history route on the first write.
    // Keep the hosted production assertion on Playwright's standard timeout.
    expect(target.getByTestId("save-status").first()).toHaveAttribute(
      "aria-label",
      "Синхронизировано",
      process.env.CI ? {} : { timeout: 15_000 },
    );
  const editLine = async (target: typeof page, index: number, text: string) => {
    const paragraphs = body(target).locator("p");
    await expect(paragraphs).toHaveCount(3);
    const expected = await paragraphs.allTextContents();
    // Paragraphs inherit contenteditable. WebKit's fill() can re-focus the
    // parent and insert at a previous caret instead of the selected line.
    await body(target).focus();
    await selectText(target, expected[index]);
    await expect
      .poll(() =>
        paragraphs.nth(index).evaluate((paragraph) => {
          const selection = window.getSelection();
          return selection &&
            paragraph.contains(selection.anchorNode) &&
            paragraph.contains(selection.focusNode)
            ? selection.toString()
            : "";
        }),
      )
      .toBe(expected[index]);
    await target.keyboard.insertText(text);
    expected[index] = text;
    await expect(paragraphs).toHaveText(expected);
  };
  try {
    for (const target of [page, second]) {
      await target.goto(`/notes/${id}`);
      // A new browser storage and the sandboxed editor both start cold.
      await expect(body(target)).toBeEditable({timeout:45000});
      await expect(body(target).locator("p")).toHaveCount(3);
      await synced(target);
    }
    await context.setOffline(true);
    await noteAction(page, "note-history");
    await expect(page.getByTestId("history-retry")).toBeVisible();
    await expect(
      page.getByText(
        "Предыдущих версий пока нет. Здесь появятся сохранённые изменения.",
        { exact: true },
      ),
    ).toHaveCount(0);
    await capture("history-offline-uncached");
    await page.getByTestId("history-close").click();
    await context.setOffline(false);
    await focus(page);
    await synced(page);
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await noteAction(page, "note-history");
      await expect(
        page.getByText(
          "Предыдущих версий пока нет. Здесь появятся сохранённые изменения.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect
        .poll(
          async () =>
            (await page.getByTestId("history-current").boundingBox())?.width ??
            0,
        )
        .toBeGreaterThanOrEqual(200);
      await capture(`history-empty-${theme}`);
      await page.getByTestId("history-current").click();
      await expect(
        page
          .frameLocator('iframe[title="Версия заметки"]')
          .getByRole("textbox", { name: "Текст версии" }),
      ).toContainText("Первая строка");
      await capture(`history-current-${theme}`);
      await expect(page.getByTestId('history-preview').getByRole('heading', { name: title, exact: true })).toHaveCount(0);
      await expect(page.frameLocator('iframe[title="Версия заметки"]').locator('h1')).toHaveText(title);
      await page.getByTestId("history-close").click();
    }
    await page.emulateMedia({ colorScheme: "light" });
    await context.setOffline(true);
    await other.setOffline(true);
    await editLine(page, 0, "Правка первого устройства");
    await expect(
      page.getByTestId('save-status').first(),
    ).toHaveAttribute('aria-label', 'Сохранено на устройстве · ожидает отправки');
    await editLine(second, 1, "Правка второго устройства");
    await expect(
      second.getByTestId('save-status').first(),
    ).toHaveAttribute('aria-label', 'Сохранено на устройстве · ожидает отправки');
    await context.setOffline(false);
    await focus(page);
    await synced(page);
    await other.setOffline(false);
    await focus(second);
    await synced(second);
    await focus(page);
    await expect(body(page)).toContainText("Правка первого устройства");
    await expect(body(page)).toContainText("Правка второго устройства");
    await expect(body(second)).toContainText("Правка первого устройства");
    await context.setOffline(true);
    await other.setOffline(true);
    await editLine(page, 0, "Ранняя спорная правка");
    await expect(
      page.getByTestId('save-status').first(),
    ).toHaveAttribute('aria-label', 'Сохранено на устройстве · ожидает отправки');
    await editLine(second, 0, "Поздняя спорная правка");
    await expect(
      second.getByTestId('save-status').first(),
    ).toHaveAttribute('aria-label', 'Сохранено на устройстве · ожидает отправки');
    // Deliberately upload the later edit first. Arrival order must not win.
    await other.setOffline(false);
    await focus(second);
    await synced(second);
    await context.setOffline(false);
    await focus(page);
    await synced(page);
    await expect(body(page)).toContainText("Поздняя спорная правка");
    await expect(body(page)).not.toContainText("Ранняя спорная правка");
    const all = await (await page.request.get("/api/v2/notes")).json();
    expect(
      all.notes.filter((note: { id: string }) => note.id === id),
    ).toHaveLength(1);
    expect(
      all.notes.some(
        (note: { title: string }) => note.title === `${title} — копия`,
      ),
    ).toBe(false);
    const histories = await (
      await page.request.get(`/api/v2/notes/${id}/history`)
    ).json();
    const snapshots = await Promise.all(
      histories.versions.map(
        async (version: { id: string }) =>
          (
            await (
              await page.request.get(
                `/api/v2/notes/${id}/history/${version.id}`,
              )
            ).json()
          ).version,
      ),
    );
    const earlier = snapshots.find((version) =>
      JSON.stringify(version.note.content).includes("Ранняя спорная правка"),
    );
    expect(earlier).toBeTruthy();
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await noteAction(page, "note-history");
      await expect(page.getByTestId("note-history-panel")).toBeVisible();
      await expect(
        page.getByTestId(`history-version-${earlier.id}`),
      ).toBeVisible();
      await capture(`history-list-${theme}`);
      await page.getByTestId(`history-version-${earlier.id}`).click();
      const preview = page
        .frameLocator('iframe[title="Версия заметки"]')
        .getByRole("textbox", { name: "Текст версии" });
      await expect(preview).toContainText("Ранняя спорная правка");
      await expect(preview).toHaveAttribute("contenteditable", "false");
      await expect(preview.locator("p")).toHaveCount(3);
      await capture(`history-version-${theme}`);
      await page.getByTestId("history-diff").click();
      await expect(page.getByTestId("history-diff-lines")).toContainText(
        "Ранняя спорная правка",
      );
      await expect(page.getByTestId("history-diff-lines")).toContainText(
        "Поздняя спорная правка",
      );
      await capture(`history-diff-${theme}`);
      await page.getByTestId("history-close").click();
    }
    await noteAction(page, "note-history");
    await page.getByTestId(`history-version-${earlier.id}`).click();
    await expect(page.getByTestId("history-restore")).toBeVisible();
    await page.getByTestId("history-restore").click();
    await expect(body(page)).toContainText("Ранняя спорная правка");
    await synced(page);
    await capture("history-restored");
    const after = await (
      await page.request.get(`/api/v2/notes/${id}/history`)
    ).json();
    expect(after.versions.length).toBeGreaterThan(histories.versions.length);
    await noteAction(page, "note-history");
    await expect(page.getByTestId("history-current")).toBeVisible();
    await context.setOffline(true);
    await page.getByTestId("history-close").click();
    await noteAction(page, "note-history");
    await expect(page.getByTestId("history-retry")).toBeVisible();
    await capture("history-offline");
    await page.getByTestId(`history-version-${earlier.id}`).click();
    await expect(
      page
        .frameLocator('iframe[title="Версия заметки"]')
        .getByRole("textbox", { name: "Текст версии" }),
    ).toContainText("Ранняя спорная правка");
    await capture("history-offline-version");
    await page.getByTestId("history-close").click();
  } finally {
    await context.setOffline(false);
    await other.close();
    const response = await page.request.get(`/api/v2/notes/${id}`);
    if (response.ok()) {
      const { note } = await response.json();
      const deletedAt = new Date().toISOString();
      await page.request.put(`/api/v2/notes/${id}`, {
        data: {
          note: { ...note, deletedAt, updatedAt: deletedAt },
          baseRevision: note.revision,
        },
      });
    }
  }
});

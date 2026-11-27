import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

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
    await page.screenshot({ path, fullPage: true });
    await info.attach(name, { path, contentType: "image/png" });
  };
  const body = (target: typeof page) =>
    target
      .frameLocator('iframe[title="Редактор заметки"]')
      .getByRole("textbox", { name: "Текст заметки" });
  const focus = (target: typeof page) =>
    target.evaluate(() => window.dispatchEvent(new Event("focus")));
  const synced = (target: typeof page) =>
    expect(target.getByText("Синхронизировано", { exact: true })).toBeVisible();
  try {
    for (const target of [page, second]) {
      await target.goto(`/notes/${id}`);
      await expect(body(target).locator("p")).toHaveCount(3);
      await synced(target);
    }
    await context.setOffline(true);
    await other.setOffline(true);
    await body(page).locator("p").nth(0).fill("Правка первого устройства");
    await expect(
      page.getByText("Сохранено на устройстве · ожидает отправки", {
        exact: true,
      }),
    ).toBeVisible();
    await body(second).locator("p").nth(1).fill("Правка второго устройства");
    await expect(
      second.getByText("Сохранено на устройстве · ожидает отправки", {
        exact: true,
      }),
    ).toBeVisible();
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
    await body(page).locator("p").nth(0).fill("Ранняя спорная правка");
    await expect(
      page.getByText("Сохранено на устройстве · ожидает отправки", {
        exact: true,
      }),
    ).toBeVisible();
    await body(second).locator("p").nth(0).fill("Поздняя спорная правка");
    await expect(
      second.getByText("Сохранено на устройстве · ожидает отправки", {
        exact: true,
      }),
    ).toBeVisible();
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
      await page.getByTestId("note-history").click();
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
    await page.getByTestId("note-history").click();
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
    await page.getByTestId("note-history").click();
    await expect(page.getByTestId("history-current")).toBeVisible();
    await context.setOffline(true);
    await page.getByTestId("history-close").click();
    await page.getByTestId("note-history").click();
    await expect(page.getByTestId("history-retry")).toBeVisible();
    await capture("history-offline");
    await page.getByTestId("history-close").click();
  } finally {
    await context.setOffline(false);
    await other.close();
  }
});

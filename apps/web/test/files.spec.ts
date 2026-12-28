import { expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { isolated as test } from "./isolated";
import {
  editFirstLine,
  enterParagraph,
  expectSettledMobilePage,
  noteAction,
  noteEditor,
  selectText,
} from "./editor-helpers";
import type { DriveItem } from "../../../packages/app/src/sharing";

const capture = async (page: Page, info: TestInfo, name: string) => {
  const path = info.outputPath(name + ".png");
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: "image/png" });
};
async function items(page: Page): Promise<DriveItem[]> {
  const result = await page.request.get("/api/v2/files");
  expect(result.ok()).toBe(true);
  return (await result.json()).items;
}
async function dismiss(page: Page) {
  await page
    .getByRole("button", { name: "Закрыть", exact: true })
    .last()
    .click();
  await expect(page.getByTestId("link-slug")).toHaveCount(0);
}

test("Файлы — папки, перенос, загрузка, публичная ссылка и восстановление", async ({
  page,
  browser,
}, info) => {
  const mobile = info.project.name === "iphone";
  const id = (key: string) => page.getByTestId(key);
  const visitor = await browser.newContext();
  expect(await items(page)).toEqual([]);
  try {
    await page.goto("/doompile");
    await expect(id("daily-composer")).toBeEditable({
      timeout: info.timeout / 2,
    });
    if (mobile) await id("nav-notes").click();
    await id("nav-files").click();
    if (mobile) {
      // Reproduce WebKit revealing the focused button during the transition.
      // Neither the selector nor the final list may scroll out of the viewport.
      await id("nav-files").evaluate((element) =>
        element.scrollIntoView({ block: "nearest", inline: "start" }),
      );
      await capture(page, info, "files-motion");
      await expectSettledMobilePage(page, "files");
      await expect(id("library-notes")).toBeInViewport({ ratio: 1 });
      await expect(id("files-panel")).toBeInViewport({ ratio: 1 });
    }
    await expect(id("files-empty")).toBeVisible();
    await capture(page, info, "files-empty");
    await id("files-new-folder").click();
    await id("file-name").fill("В поездку");
    await id("file-name-save").click();
    await expect(
      id("files-panel").getByText("В поездку", { exact: true }),
    ).toBeVisible();
    const [folder] = await items(page);
    const choose = page.waitForEvent("filechooser");
    await id("files-upload").click();
    await (
      await choose
    ).setFiles([
      {
        name: "Маршрут.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Открытый маршрут"),
      },
      {
        name: "Билеты.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("Личные билеты"),
      },
    ]);
    await expect(
      id("files-panel").getByRole("button", { name: /^Билеты\.pdf/ }),
    ).toBeVisible({
      timeout: 20000,
    });
    const rows = await items(page);
    const route = rows.find((item) => item.name === "Маршрут.txt")!;
    const ticket = rows.find((item) => item.name === "Билеты.pdf")!;
    expect(route.parentId).toBe(null);
    await capture(page, info, "files-list");
    await id("file-menu-" + route.id).click();
    await id("file-select").click();
    await id("file-" + ticket.id).click();
    await expect(id("files-panel")).toContainText("Выбрано 2");
    await id("files-move").click();
    await id("destination-" + folder.id).click();
    await capture(page, info, "files-move");
    await id("files-move-confirm").click();
    await expect(id("file-" + route.id)).toHaveCount(0);
    await id("file-" + folder.id).click();
    await id("file-menu-" + ticket.id).click();
    await id("file-rename").click();
    await id("file-name").fill("Билеты на поезд.pdf");
    await id("file-name-save").click();
    await expect(id("file-" + ticket.id)).toContainText("Билеты на поезд.pdf");
    await id("file-" + route.id).click();
    await id("file-share").click();
    await expect(id("link-slug")).toHaveValue("маршрут.txt");
    await id("link-slug").fill("trip");
    await id("link-publish").click();
    await expect(id("link-active")).toBeVisible();
    const url = (await id("public-url").innerText()).trim();
    await capture(page, info, "file-share");
    const landing = await visitor.newPage();
    await landing.goto(url);
    await expect(landing.locator("body")).toContainText("Маршрут.txt");
    await expect(landing.locator("body")).not.toContainText("Билеты");
    await capture(landing, info, "file-public");
    const download = await visitor.request.get(url + "/download");
    expect(await download.text()).toBe("Открытый маршрут");
    expect(download.headers()["content-disposition"]).toMatch(/^attachment/);
    await dismiss(page);
    await page.emulateMedia({ colorScheme: "dark" });
    await capture(page, info, "files-dark");
    if (mobile) {
      await id("library-notes").click();
      await expectSettledMobilePage(page, "notes");
      await expect(id("library-notes")).toBeInViewport({ ratio: 1 });
      await expect(id("note-list")).toBeInViewport({ ratio: 1 });
      await id("nav-files").click();
      await expectSettledMobilePage(page, "files");
      await expect(id("file-" + route.id)).toBeInViewport({ ratio: 1 });
    }
    await id("files-up").click();
    await id("files-search").click();
    await id("files-query").fill("поезд.pdf");
    await expect(id("file-" + ticket.id)).toBeVisible();
    await expect(id("file-" + route.id)).toHaveCount(0);
    await id("files-search").click();
    await id("file-menu-" + folder.id).click();
    await id("file-trash").click();
    await id("files-trash-confirm").click();
    await expect(id("file-" + folder.id)).toHaveCount(0);
    expect((await visitor.request.get(url)).status()).toBe(404);
    await id("files-options").click();
    await id("files-toggle-trash").click();
    await id("file-menu-" + folder.id).click();
    await id("file-restore").click();
    await expect(id("files-empty")).toBeVisible();
    const restored = await items(page);
    expect(restored.find((i) => i.id === route.id)).toMatchObject({
      parentId: folder.id,
      shared: false,
      trashedAt: null,
    });
    expect((await visitor.request.get(url + "/download")).status()).toBe(404);
  } finally {
    await visitor.close();
    const ids = (await items(page))
      .filter((item) => !item.trashedAt && !item.parentId)
      .map((item) => item.id);
    if (ids.length)
      expect(
        (
          await page.request.post("/api/v2/files", {
            data: { action: "trash", ids },
          })
        ).ok(),
      ).toBe(true);
  }
});

test("Перетаскивание с компьютера и между папками", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Управление мышью");
  const id = (key: string) => page.getByTestId(key);
  expect(await items(page)).toEqual([]);
  const fileID = randomUUID();
  try {
    const response = await page.request.post("/api/v2/files", {
      data: { action: "folder", name: "Оригиналы", parentId: null },
    });
    expect(response.ok()).toBe(true);
    const folder = (await response.json()).item as DriveItem;
    const longName = "Распечатать-" + "вид-на-горы-".repeat(8) + ".txt";
    expect(
      (
        await page.request.put("/api/v2/files/" + fileID, {
          data: Buffer.from("Список фотографий"),
          headers: { "X-Doompile-Filename": encodeURIComponent(longName) },
        })
      ).ok(),
    ).toBe(true);
    await page.goto("/doompile");
    await expect(id("daily-composer")).toBeEditable({
      timeout: info.timeout / 2,
    });
    await id("nav-files").click();
    const destination = id("file-" + folder.id);
    const source = id("file-" + fileID);
    await expect(source).toBeVisible();
    const drop = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(
        new File(["Программа"], "Поездка.txt", { type: "text/plain" }),
      );
      return data;
    });
    try {
      await destination.dispatchEvent("dragover", { dataTransfer: drop });
      await capture(page, info, "files-external-drag");
      await destination.dispatchEvent("drop", { dataTransfer: drop });
    } finally {
      await drop.dispose();
    }
    await expect
      .poll(
        async () =>
          (await items(page)).find((item) => item.name === "Поездка.txt")
            ?.parentId,
      )
      .toBe(folder.id);
    await expect(source).toBeEnabled();
    const a = await source.boundingBox(),
      b = await destination.boundingBox();
    if (!a || !b) throw new Error("Missing file row");
    await page.mouse.move(a.x + 72, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 92, b.y + b.height / 2, { steps: 10 });
    await expect(id("drag-preview")).toContainText("Оригиналы");
    await capture(page, info, "files-drag-motion");
    await page.mouse.up();
    await expect(source).toHaveCount(0);
    await destination.click();
    await expect(source).toBeVisible();
    await expect(id("files-panel")).toContainText("Поездка.txt");
    await capture(page, info, "files-long-name");
    const wait = page.waitForEvent("download");
    await id("file-menu-" + fileID).click();
    await id("file-download").click();
    const download = await wait;
    expect(download.suggestedFilename()).toBe(longName);
    expect(await download.failure()).toBeNull();
    await download.delete();
  } finally {
    const roots = (await items(page))
      .filter((item) => !item.trashedAt && !item.parentId)
      .map((item) => item.id);
    if (roots.length)
      expect(
        (
          await page.request.post("/api/v2/files", {
            data: { action: "trash", ids: roots },
          })
        ).ok(),
      ).toBe(true);
  }
});

test("Первая публикация из редактора дожидается сохранения новой заметки", async ({
  page,
  browser,
}, info) => {
  const guest = await browser.newContext();
  const id = (key: string) => page.getByTestId(key);
  try {
    await page.goto("/doompile");
    await expect(id("daily-composer")).toBeEditable({
      timeout: info.timeout / 2,
    });
    if (info.project.name === "iphone") await id("nav-notes").click();
    await id("create-note").click();
    await editFirstLine(page, "Список покупок");
    await enterParagraph(page);
    await page.keyboard.insertText("Кофе и молоко");
    await id("note-more").click();
    await expect(id("copy-note-link")).toContainText("личную ссылку");
    await capture(page, info, "note-menu");
    await id("note-publish").click();
    await expect(id("link-slug")).toHaveValue("список-покупок");
    await id("link-publish").click();
    await expect(id("link-active")).toContainText("Эта версия опубликована");
    const url = (await id("public-url").innerText()).trim();
    const reader = await guest.newPage();
    await reader.goto(url);
    await expect(reader.locator("article h1")).toHaveText("Список покупок");
    await expect(reader.locator("article p").first()).toHaveText("Кофе и молоко");
    await capture(reader, info, "published-from-editor");
    await page.bringToFront();
    await id("link-revoke").click();
    await id("link-confirm-revoke").click();
    await expect(id("link-slug")).toHaveCount(0);
    expect((await guest.request.get(url)).status()).toBe(404);
  } finally {
    await guest.close();
  }
});

test("Публичная версия заметки остаётся выбранной после правок и смены адреса", async ({
  page,
  browser,
}, info) => {
  const mobile = info.project.name === "iphone";
  const id = (key: string) => page.getByTestId(key);
  const visitor = await browser.newContext();
  const noteID = randomUUID();
  const title = "Планы на выходные";
  const save = async (text: string, baseRevision: number) => {
    const note = {
      id: noteID,
      title,
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
    };
    const response = await page.request.put("/api/v2/notes/" + noteID, {
      data: { note, baseRevision },
    });
    expect(response.ok()).toBe(true);
  };
  try {
    await save("Увидимся в парке", 0);
    await page.goto("/doompile");
    await expect(id("daily-composer")).toBeEditable({
      timeout: info.timeout / 2,
    });
    if (mobile) await id("nav-search").click({ delay: 620 });
    else await id("nav-profile").click();
    await id("public-login").click();
    await expect(id("login-field")).toHaveValue(/^u-/);
    const login = "reader-" + randomUUID().slice(0, 8);
    await id("login-field").fill(login);
    await capture(page, info, "public-login");
    await id("login-save").click();
    await expect(id("public-login")).toContainText(login);
    if (mobile) await id("nav-notes").click();
    await id("note-" + noteID)
      .first()
      .click();
    await expect(noteEditor(page)).toContainText("Увидимся в парке", {
      timeout: 30000,
    });
    await id("note-more").click();
    await id("note-publish").click();
    await expect(id("link-slug")).toHaveValue("планы-на-выходные");
    await capture(page, info, "publish-note");
    await id("link-publish").click();
    await expect(id("link-active")).toContainText("Эта версия опубликована");
    const url = (await id("public-url").innerText()).trim();
    expect(url).toBe(
      info.project.use.baseURL + "/" + login + "/планы-на-выходные",
    );
    await dismiss(page);
    await expect(id("note-public-status")).toBeVisible();
    const guest = await visitor.newPage();
    await guest.goto(url);
    await expect(guest.locator("body")).toContainText("Увидимся в парке");
    await capture(guest, info, "published-note");
    await page.bringToFront();
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        response.url().endsWith("/api/v2/notes/" + noteID),
    );
    await selectText(page, "Увидимся в парке");
    await page.keyboard.insertText("Секретное место встречи");
    await expect(noteEditor(page)).toContainText("Секретное место встречи");
    expect((await saved).ok()).toBe(true);
    await expect(id("note-public-status")).toContainText("+1");
    if (mobile) {
      const viewport = page.viewportSize()!;
      await page.setViewportSize({ ...viewport, width: 320 });
      for (const key of ["back-to-notes", "note-public-status", "open-agents", "pin-document", "note-add", "note-more"])
        await expect(id(key)).toBeInViewport({ ratio: 1 });
      await capture(page, info, "published-note-narrow");
      await page.setViewportSize(viewport);
    }
    await noteAction(page, "note-history");
    await expect(id("history-public-badge")).toBeVisible();
    await expect(id("history-public")).toContainText(
      "Черновик на 1 версию впереди",
    );
    await capture(page, info, "history-public");
    await id("history-public").click();
    await expect(id("history-restore")).toBeVisible();
    await id("history-publish").click();
    await expect(id("link-active")).toContainText("Эта версия опубликована");
    await id("link-slug").fill("weekend");
    await id("link-rename").click();
    await expect(id("public-url")).toContainText("/weekend");
    const renamed = (await id("public-url").innerText()).trim();
    expect((await visitor.request.get(url)).status()).toBe(404);
    await guest.goto(renamed);
    await expect(guest.locator("body")).toContainText("Увидимся в парке");
    await expect(guest.locator("body")).not.toContainText(
      "Секретное место встречи",
    );
    await dismiss(page);
    if (mobile) await id("history-back").click();
    await id("history-current").click();
    await id("history-publish").click();
    await expect(id("link-active")).toContainText("Опубликована другая версия");
    await page.emulateMedia({ colorScheme: "dark" });
    await capture(page, info, "update-public-dark");
    await id("link-publish").click();
    await expect(id("link-active")).toContainText("Эта версия опубликована");
    await guest.reload();
    await expect(guest.locator("body")).toContainText(
      "Секретное место встречи",
    );
    await id("link-revoke").click();
    await id("link-confirm-revoke").click();
    await expect(id("link-active")).toHaveCount(0);
    expect((await visitor.request.get(renamed)).status()).toBe(404);
  } finally {
    await visitor.close();
  }
});

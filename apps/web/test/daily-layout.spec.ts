import { expect, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { meetingDocument, slotId } from "../../../packages/app/src/agenda";
import { dailyNoteId } from "../../../packages/app/src/daily";
import type { Note } from "../../../packages/app/src/model";
import { isolated as test } from "./isolated";
import { setBrowserDate } from "./browser-date";
import { editorFrame, noteEditor } from "./editor-helpers";

const day = "2030-05-15";
const time = day + "T11:00:00Z";
const notes = async (page: Page): Promise<Note[]> =>
  (await (await page.request.get("/api/v2/notes")).json()).notes.filter((note: Note) => !note.deletedAt);

async function open(page: Page, width: number, height: number) {
  await setBrowserDate(page, new Date(day + "T11:00:00"));
  await page.setViewportSize({ width, height });
  await page.goto("/doompile");
  await expect(page.getByTestId("daily-composer")).toBeEditable({ timeout: 45000 });
}
async function shot(page: Page, info: TestInfo, file: string) {
  await page.screenshot({ path: info.outputPath(file + ".png"), scale: "css", caret: "initial" });
}

test("A long daily note can unfold in place and keeps the editor when focus returns", async ({ page }, info) => {
  const id = dailyNoteId(day);
  const lines = Array.from({ length: 10 }, (_, n) => "Строка " + (n + 1) + " заметки дня");
  const note = {
    id, title: "", preview: "", createdAt: time, updatedAt: time, revision: 0, deletedAt: null,
    content: { type: "doc", attrs: { editorVersion: 2, dailyDate: day },
      content: lines.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })) },
  };
  expect((await page.request.put("/api/v2/notes/" + id, { data: { note, baseRevision: 0 } })).ok()).toBe(true);
  await open(page, info.project.name === "desktop" ? 1120 : 390, 844);
  const toggle = page.getByTestId("daily-body-toggle-" + day);
  const frame = page.frameLocator('iframe[title="Заметка дня"]');
  const stage = frame.locator(".editor-stage");
  const rows = frame.locator(".tiptap > p");
  await expect(rows).toHaveText(lines);
  // Layout crosses the editor frame and the native-style host observer.
  await expect(toggle).toHaveAttribute("aria-expanded", "false", { timeout: 15000 });
  await expect(stage).toHaveCSS("mask-image", /linear-gradient/);
  await expect.poll(async () => {
    const line = (await rows.nth(2).boundingBox())!;
    return line.y + line.height <= (await toggle.boundingBox())!.y;
  }).toBe(true);
  await shot(page, info, "long-day-collapsed");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(stage).toHaveCSS("mask-image", "none");
  await expect(rows.last()).toBeInViewport();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await rows.first().click();
  await expect(frame.locator(".tiptap")).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(stage).toHaveCSS("mask-image", "none");
  await expect(rows).toHaveText(lines);
  await shot(page, info, "long-day-editing");
});

test("A focused Inbox keeps its last line, selection and clear height across pane changes", async ({ page }, info) => {
  await open(page, 899, 580);
  const input = page.getByTestId("daily-composer");
  const shell = page.getByTestId("composer-shell");
  const draft = "Короткая строка\n".repeat(12) + "Последняя строка";
  await input.focus();
  await expect(shell).toHaveCSS("height", "48px");
  await page.keyboard.insertText(draft);
  for (const [width, height] of [[899, 580], [900, 560], [1440, 720], [900, 620], [899, 740], [768, 480], [320, 460]]) {
    await page.setViewportSize({ width, height });
    await expect(input).toHaveValue(draft);
    await expect(input).toBeFocused();
    await expect.poll(() => input.evaluate((node: HTMLTextAreaElement) => ({
      gap: Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop) <= 2,
      end: node.selectionEnd === node.value.length && node.selectionStart === node.value.length,
      grown: node.clientHeight > 44,
      fullLines: node.clientHeight % parseFloat(getComputedStyle(node).lineHeight) === 0 &&
        parseFloat(getComputedStyle(node).borderTopWidth) >= 8,
      bottom: node.getBoundingClientRect().bottom <= window.innerHeight,
    }))).toEqual({ gap: true, end: true, grown: true, fullLines: true, bottom: true });
    for (const id of ["expand-draft", "send-capture"]) await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
    await shot(page, info, "tail-" + width + "-" + height);
  }
  await page.keyboard.insertText(" Ж");
  await expect(input).toHaveValue(draft + " Ж");
  await expect.poll(() => input.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 12));
  for (const width of [900, 899]) {
    await page.setViewportSize({ width, height: 560 });
    await expect(input).toBeFocused();
    await expect.poll(() => input.evaluate((el: HTMLTextAreaElement) =>
      [el.selectionStart, el.selectionEnd])).toEqual([4, 12]);
  }
  await input.selectText();
  await page.keyboard.press("Backspace");
  await expect(input).toHaveValue("");
  await expect(shell).toHaveCSS("height", "48px");
  await expect(input).toHaveCSS("height", "44px");
  await shot(page, info, "cleared");
  expect(await notes(page)).toEqual([]);
});

test("A two-line Inbox keeps every photo and expand target outside the text column", async ({ page }, info) => {
  await open(page, 390, 610);
  const id = (value: string) => page.getByTestId(value);
  const field = id("daily-composer");
  const caption = "Список\nБилеты";
  await field.fill(caption);
  for (const withPhoto of [false, true]) {
    if (withPhoto) {
      await id("capture-options").click();
      const chooser = page.waitForEvent("filechooser");
      await id("pick-photo").click();
      await (await chooser).setFiles(resolve("apps/web/public/brand/app-192.png"));
      await expect(id("draft-photo")).toBeVisible();
    }
    await field.focus();
    for (const width of [320, 390, 429, 430, 768]) {
      await page.setViewportSize({ width, height: 610 });
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(caption);
      await expect.poll(() => field.evaluate((input, photo) => {
        const field = input.getBoundingClientRect();
        const box = (id: string) => document.querySelector('[data-testid="' + id + '"]')!.getBoundingClientRect();
        const left = box("capture-options"), right = box("send-capture");
        const expand = box("expand-draft"), thumb = photo ? box("discard-photo") : null;
        const targets = [left, right, expand, ...(thumb ? [thumb] : [])];
        const stacked = window.innerWidth < 430;
        return {
          left: Math.max(left.right, thumb?.right ?? 0) <= field.left,
          right: Math.min(right.left, expand.left) >= field.right,
          above: !stacked || (expand.x === right.x && expand.bottom <= right.y &&
            (!thumb || (thumb.x === left.x && thumb.bottom <= left.y))),
          full: targets.every(rect => rect.width >= 44 && rect.height >= 44 &&
            rect.left >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight),
        };
      }, withPhoto)).toEqual({ left: true, right: true, above: true, full: true });
      if (width === 320) {
        await field.blur();
        await expect(field).not.toBeFocused();
        const shell = (await id("composer-shell").boundingBox())!;
        const text = (await field.boundingBox())!;
        const x = text.x + text.width / 2, y = shell.y + 16;
        // The tall side columns leave space above a two-line field.
        // Tap that space without touching the actual text area.
        expect(y).toBeLessThan(text.y);
        const press = () => info.project.name === "iphone" ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
        await press();
        await expect(field).toBeFocused();
        await field.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(3, 5));
        await press();
        await expect(field).toBeFocused();
        expect(await field.evaluate((input: HTMLTextAreaElement) =>
          [input.selectionStart, input.selectionEnd])).toEqual([3, 5]);
        await field.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(input.value.length, input.value.length));
        await expect(field).toHaveValue(caption);
        expect((await field.boundingBox())!.y).toBe(text.y);
        await expect(id("draft-photo")).toHaveCount(withPhoto ? 1 : 0);
      }
      if (width === 320 || width === 430) await shot(page, info, "columns-" + width + (withPhoto ? "-photo" : ""));
    }
  }
  await page.setViewportSize({ width: 320, height: 610 });
  await id("discard-photo").click();
  await expect(id("draft-photo")).toBeHidden();
  await expect(field).toHaveValue(caption);
  await id("expand-draft").click();
  await expect(noteEditor(page)).toContainText("Билеты");
  await id("collapse-draft").click();
  await expect(field).toHaveValue(caption);
  expect(await notes(page)).toEqual([]);
});

test("Desktop capture and search shortcuts fold the local draft without sending it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop");
  await open(page, 1180, 780);
  const id = (value: string) => page.getByTestId(value);
  const value = "Местный черновик\nС подробностями";
  await id("daily-composer").fill(value);
  for (const key of ["Control+Shift+Enter", "Control+k"]) {
    await id("expand-draft").click();
    const editor = noteEditor(page);
    await expect(editor).toContainText("С подробностями");
    await editor.press(key);
    if (key === "Control+k") {
      await expect(id("desktop-search-input")).toBeFocused();
      await id("desktop-close-search").click();
    } else await expect(id("daily-composer")).toBeFocused();
    await expect(id("expanded-draft")).toHaveCount(0);
    await expect(id("daily-composer")).toHaveValue(value);
    expect(await notes(page)).toEqual([]);
  }
});

test("An expanded local draft and search on the active document survive both layout transitions", async ({ page }, info) => {
  await open(page, 900, 560);
  const id = (value: string) => page.getByTestId(value);
  const value = "Местный черновик\nС подробностями";
  await id("daily-composer").fill(value);
  await id("expand-draft").click();
  await expect(noteEditor(page)).toContainText("С подробностями");
  const draft = noteEditor(page);
  const resume = async () => {
    await expect(draft).toBeEditable();
    await expect(id("opening-text")).toBeHidden();
    const requested = await draft.evaluate(() =>
      (window as Window & { __DOOMPILE_AUTOFOCUS__?: boolean }).__DOOMPILE_AUTOFOCUS__);
    expect(requested).toBe(true);
    // Mobile WebKit defers focus until a trusted tap inside the frame.
    // Tap *below* the last paragraph so no hit testing can set the caret
    // on the expected word. The saved position must already be correct.
    if (info.project.name === "iphone" && await draft.evaluate(() => document.activeElement === document.body)) {
      const stage = (await editorFrame(page).locator(".editor-stage").boundingBox())!;
      const line = (await draft.locator("p").last().boundingBox())!;
      const y = stage.y + stage.height * .84;
      expect(y).toBeGreaterThan(line.y + line.height);
      await page.touchscreen.tap(stage.x + stage.width * .5, y);
    }
  };
  const checkCaret = async (block: number, line: string) => {
    await expect(draft).toBeFocused();
    await expect.poll(() => draft.evaluate(root => {
      const cursor = window.getSelection()!;
      const index = [...root.children].findIndex(node => node.contains(cursor.focusNode));
      if (index < 0) return null;
      const prefix = document.createRange();
      prefix.selectNodeContents(root.children[index]);
      prefix.setEnd(cursor.focusNode!, cursor.focusOffset);
      return [cursor.isCollapsed, index, root.children[index].textContent, prefix.toString()];
    })).toEqual([true, block, line, line]);
  };
  await resume();
  await checkCaret(1, "С подробностями");
  await page.keyboard.insertText("!");
  await checkCaret(1, "С подробностями!");
  for (const [width, height] of [[899, 560], [768, 1024], [390, 540], [900, 560], [1440, 800]]) {
    await page.setViewportSize({ width, height });
    await expect(id("expanded-draft")).toBeVisible();
    await expect(id("desktop-shell")).toHaveCount(0);
    await expect(id("nav-daily")).toBeHidden();
    await checkCaret(1, "С подробностями!");
    await expect(id("collapse-draft")).toBeInViewport({ ratio: 1 });
    await shot(page, info, "expanded-" + width);
  }
  await id("collapse-draft").click();
  await expect(id("daily-composer")).toHaveValue(value + "!");
  await id("expand-draft").click();
  await resume();
  await checkCaret(1, "С подробностями!");
  // The document includes a final empty paragraph. Explicit End-of-document
  // navigation targets it, unlike the initial resume position above.
  await draft.press("ControlOrMeta+End");
  await page.keyboard.insertText("Ещё строка");
  await checkCaret(2, "Ещё строка");
  await id("collapse-draft").click();
  await expect(id("daily-composer")).toHaveValue(value + "!\nЕщё строка");
  expect(await notes(page)).toEqual([]);
  await id("daily-open-note-" + day).click();
  await expect(noteEditor(page)).toBeVisible();
  await noteEditor(page).focus();
  await page.keyboard.insertText("Страница встречи");
  const query = "Страница";
  await id("desktop-search-input").fill(query);
  await expect(id("desktop-search-panel")).toBeVisible();
  for (const width of [768, 900, 899]) {
    await page.setViewportSize({ width, height: 740 });
    const wide = width >= 900;
    await expect(id(wide ? "desktop-search-panel" : "search-page")).toBeVisible();
    await expect(id(wide ? "desktop-search-input" : "search-input")).toHaveValue(query);
    await expect(page.locator('iframe[title="Редактор заметки"]:visible')).toHaveAttribute("aria-hidden", "true");
    await shot(page, info, "search-" + width);
  }
  await id("search-close").click();
  await expect(noteEditor(page)).toBeEditable();
  await expect(noteEditor(page)).toContainText("Страница встречи");
  await expect(page.locator('iframe[title="Редактор заметки"]:visible')).not.toHaveAttribute("aria-hidden", "true");
  await noteEditor(page).press("ControlOrMeta+End");
  await page.keyboard.insertText("!");
  await expect(noteEditor(page)).toContainText("Страница встречи!");
  await id("back-to-notes").click();
  await expect(id("daily-composer")).toHaveValue(value + "!\nЕщё строка");
});


test("The desktop date follows the calendar column and keeps its complete accessible name", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  const title = id("calendar-toggle");
  const full = "21 декабря, понедельник";
  const accessible = full + ". Развернуть календарь";
  const fits = () => title.evaluate(el => {
    const text = el.firstElementChild!;
    return text.scrollWidth <= text.clientWidth + 1 &&
      el.lastElementChild!.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1;
  });
  await setBrowserDate(page, new Date("2026-12-21T11:00:00"));
  await page.setViewportSize({ width: 900, height: 640 });
  await page.goto("/doompile");
  const draft = id("daily-composer");
  await expect(draft).toBeEditable({ timeout: 45000 });
  await draft.fill("Планы");
  const divider = id("desktop-sidebar-resizer");
  await divider.press("End");
  await expect(divider).toHaveAttribute("aria-valuenow", "360");
  await expect(title).toHaveAccessibleName(accessible);
  await expect(title).toHaveText("21 декабря");
  await expect.poll(fits).toBe(true);
  await shot(page, info, "calendar-sidebar");
  await title.click();
  await expect(title).toHaveAccessibleName(full + ". Свернуть календарь");
  await expect(id("date-2026-12-21")).toHaveAttribute("aria-pressed", "true");
  await title.click();
  await id("calendar-next-day").click();
  await expect(title).toHaveAccessibleName("22 декабря, вторник. Развернуть календарь");
  await id("calendar-previous-day").click();
  await expect(title).toHaveAccessibleName(accessible);
  await expect(draft).toHaveValue("Планы");
  await id("desktop-toggle-sidebar").click();
  await expect(title).toHaveText(full);
  await expect.poll(fits).toBe(true);
  await id("desktop-toggle-sidebar").click();
  await expect(title).toHaveText("21 декабря");
  await page.setViewportSize({ width: 1440, height: 800 });
  await expect(divider).toBeVisible();
  await expect(title).toHaveText(full);
  await expect(title).toHaveAccessibleName(accessible);
  await expect.poll(fits).toBe(true);
  await shot(page, info, "calendar-sidebar-wide");
});

test("A compact calendar names the selected month while the Inbox and embedded editor share a short visual viewport", async ({ page }, info) => {
  const selected = "2030-12-31";
  const id = (value: string) => page.getByTestId(value);
  const input = id("daily-composer");
  const shell = id("composer-shell");
  await setBrowserDate(page, new Date(selected + "T11:00:00"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/doompile");
  await expect(input).toBeEditable({ timeout: 45000 });
  await id("date-" + selected).focus();
  await page.keyboard.press("ArrowRight");
  await expect(id("date-2031-01-01")).toBeFocused();
  await expect(id("calendar-month")).toHaveText(/январь 2031/i);
  await expect(id("date-" + selected)).toHaveAttribute("aria-pressed", "true");
  await input.fill("Билет");
  const viewport = async (height: number, offsetTop = 0) => {
    await page.evaluate(({ height, offsetTop }) => {
      const area = window.visualViewport!;
      Object.defineProperties(area, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: offsetTop },
        scale: { configurable: true, value: 1 },
      });
      area.dispatchEvent(new Event("resize"));
    }, { height, offsetTop });
  };
  await viewport(440, 16);
  await expect(id("calendar-week")).toBeHidden();
  await expect(id("calendar-month")).toHaveText(/декабрь 2030/i);
  await expect(input).toHaveValue("Билет");
  await expect(shell).toHaveCSS("height", "48px");
  await expect.poll(() => shell.evaluate(el => 456 - el.getBoundingClientRect().bottom)).toBe(8);
  await shot(page, info, "compact-keyboard");
  const frame = page.frameLocator('iframe[title="Заметка дня"]');
  const body = frame.locator(".tiptap");
  await body.click();
  await expect(id("focus-composer")).toBeVisible();
  await expect(shell).toBeHidden();
  await page.keyboard.insertText("/");
  const menu = frame.locator("#block-menu");
  await expect(menu).toBeVisible();
  await expect.poll(async () => {
    const { y, height } = (await menu.boundingBox())!;
    return y > 16 && y + height <= 456 && height >= 120;
  }).toBe(true);
  await shot(page, info, "compact-slash");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText("Вечер");
  await expect(body).toHaveText("Вечер");
  await id("focus-composer").click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("Билет");
  await expect(id("calendar-month")).toHaveText(/декабрь 2030/i);
  await viewport(844);
  await expect(id("calendar-week")).toBeVisible();
  await expect(id("calendar-month")).toHaveText(/январь 2031/i);
  await expect(id("date-" + selected)).toHaveAttribute("aria-pressed", "true");
  await id("send-capture").click();
  await expect.poll(async () => (await notes(page)).filter(n => JSON.stringify(n.content).includes("Билет") &&
    JSON.stringify(n.content).includes("Вечер")).map(n => n.content.attrs?.dailyDate)).toEqual([selected]);
});

test("A completed task leaves room for inline commands and the wrapped caret above a short keyboard viewport", async ({ page }, info) => {
  const id = (name: string) => page.getByTestId(name);
  // Start wide to exercise Daily's layout observation across the desktop boundary.
  await open(page, info.project.use.hasTouch ? 402 : 1090, 874);
  await page.setViewportSize({ width: 402, height: 874 });
  const feed = id("daily-scroll");
  const task = "Собрать идеи для интерфейса";
  await id("add-task-" + day).click();
  await id("daily-task-input").fill(task);
  await id("save-daily-task").click();
  const check = feed.getByRole("checkbox", { name: task, exact: true });
  await check.click();
  await expect(check).toBeChecked();
  const draft = id("daily-composer");
  await draft.fill("Сохранить черновик");
  const frame = page.locator('iframe[title="Заметка дня"]');
  const body = frame.contentFrame().locator(".tiptap");
  const menu = frame.contentFrame().locator("#block-menu");
  await body.click();
  await expect(body).toBeFocused();
  await page.mouse.move(8, 8);
  await page.setViewportSize({ width: 402, height: 410 });
  await expect(id("calendar-week")).toBeHidden();
  await expect(id("composer-shell")).toBeHidden();
  await page.keyboard.insertText("/");
  await expect(menu).toBeVisible();
  await expect.poll(async () => {
    const list = (await menu.locator("#block-options").boundingBox())!;
    const clip = (await feed.boundingBox())!;
    const row = (await body.locator("p").first().boundingBox())!;
    const fourth = (await menu.getByRole("menuitem").nth(3).boundingBox())!;
    return row.y >= clip.y - 1 && row.y + row.height <= list.y + 1 &&
      list.y + list.height <= clip.y + clip.height + 1 && fourth.y + fourth.height <= list.y + list.height + 1;
  }).toBe(true);
  await shot(page, info, "completed-task-commands");
  await menu.getByRole("menuitem", { name: "Текст", exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(body).toBeFocused();
  const lines = Array.from({ length: 8 }, (_, i) => "Строка " + (i + 1) + " заметки дня");
  for (const line of lines) {
    await page.keyboard.insertText(line);
    await page.keyboard.press("Enter");
    await expect.poll(() => body.evaluate(el => {
      const last = el.lastElementChild;
      return last?.textContent === "" && last.contains(getSelection()?.focusNode ?? null);
    })).toBe(true);
  }
  const last = "Сегодня довести одну хорошую идею до конца.";
  await page.keyboard.insertText("Сегодня довести одну");
  await expect(body.locator("p").last()).toHaveText("Сегодня довести одну");
  await page.keyboard.insertText(" хорошую идею до конца.");
  await expect(body.locator("p")).toHaveText([...lines, last]);
  const caretVisible = async () => {
    const clip = (await feed.boundingBox())!, host = (await frame.boundingBox())!;
    const caret = await body.evaluate(el => {
      const selection = getSelection()!, p = el.lastElementChild!;
      const range = document.createRange();
      range.selectNodeContents(p);
      const rows = [...range.getClientRects()];
      const point = selection.getRangeAt(0).getBoundingClientRect();
      return { wrapped: rows.length > 1, bottom: rows.at(-1)!.bottom,
        atEnd: selection.isCollapsed && selection.focusOffset === p.textContent!.length &&
          p.contains(selection.focusNode) && point.height > 0 && Math.abs(rows.at(-1)!.bottom - point.bottom) < 2 };
    });
    return caret.wrapped && caret.atEnd && caret.bottom <= host.height &&
      host.y + caret.bottom <= clip.y + clip.height - 2 && host.y + caret.bottom > clip.y;
  };
  await expect.poll(caretVisible).toBe(true);
  await shot(page, info, "completed-task-wrap");
  const top = () => feed.evaluate(el => el.scrollTop);
  expect(await top()).toBeGreaterThan(50);
  if (info.project.use.hasTouch) {
    // Mobile WebKit cannot send a mouse wheel through Playwright.
    await feed.evaluate(el => {
      el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -300 }));
      el.scrollTop = 0;
    });
  } else {
    await page.mouse.move(8, 210);
    await page.mouse.wheel(0, -300);
  }
  await expect.poll(top).toBe(0);
  for (const height of [382, 410]) {
    const old = (await feed.boundingBox())!.height;
    await page.setViewportSize({ width: 402, height });
    await expect.poll(async () => (await feed.boundingBox())!.height).not.toBe(old);
    await expect(feed.getByRole("button", { name: "Открыть задачу " + task, exact: true })).toBeInViewport({ ratio: 1 });
    expect(await top()).toBe(0);
  }
  await expect(body).toBeFocused();
  await page.keyboard.insertText("!");
  await expect(body.locator("p").last()).toHaveText(last + "!");
  await expect.poll(caretVisible).toBe(true);
  await id("focus-composer").click();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Сохранить черновик");
  await expect(check).toBeChecked();
});

test("The inline day note stays centred and keeps its caret when the feed gains or loses a second column", async ({ page }, info) => {
  const id = (value: string) => page.getByTestId(value);
  await open(page, 1090, 800);
  const feed = id("daily-scroll");
  const columns = id("daily-columns");
  const chrome = 1090 - Math.round((await columns.boundingBox())!.width);
  const split = chrome + 680;
  expect(split).toBeGreaterThanOrEqual(900);
  await page.setViewportSize({ width: split - 1, height: 800 });
  await expect.poll(async () => Math.round((await feed.boundingBox())!.width)).toBe(679);
  const frame = page.locator('iframe[title="Заметка дня"]');
  const body = frame.contentFrame().locator(".tiptap");
  const first = body.locator(":scope > p").first();
  const task = "Проверить перрон";
  const centre = async () => {
    const delta = await frame.evaluate(frame => {
      const section = frame.parentElement!.parentElement!.getBoundingClientRect();
      return section.y + section.height / 2;
    });
    const text = (await first.boundingBox())!;
    return Math.abs(delta - (text.y + text.height / 2));
  };
  await id("add-task-" + day).click();
  await id("daily-task-input").fill(task);
  await id("save-daily-task").click();
  const check = columns.getByRole("checkbox", { name: task, exact: true });
  await expect(check).toBeVisible();
  await expect(first).toBeVisible();
  await expect.poll(centre).toBeLessThanOrEqual(2);
  await shot(page, info, "inline-empty");
  const top = (await first.boundingBox())!.y;
  await body.click();
  await page.keyboard.insertText("Маршрут");
  await expect(body).toBeFocused();
  await expect.poll(async () => Math.abs((await first.boundingBox())!.y - top)).toBeLessThanOrEqual(1);
  await expect.poll(centre).toBeLessThanOrEqual(2);
  await page.keyboard.press("ArrowLeft");
  for (const width of [split, split - 1, 900, 899, 768, 320, 900, split + 200]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(body).toBeFocused();
    await expect(body).toHaveText("Маршрут");
    await expect.poll(() => body.evaluate(() => getSelection()?.focusOffset)).toBe(6);
    await expect(check).toBeVisible();
    if (width >= 900) {
      await expect(id("focus-composer")).toHaveCount(0);
      await expect(id("composer-shell")).toBeInViewport({ ratio: 1 });
    } else {
      await expect(id("focus-composer")).toBeVisible();
      await expect(id("composer-shell")).toBeHidden();
    }
    if (width < split) {
      await expect.poll(centre).toBeLessThanOrEqual(2);
      await expect.poll(async () => (await first.boundingBox())!.y > (await check.boundingBox())!.y).toBe(true);
    } else {
      await expect(id("daily-plan-scroll")).toBeInViewport();
      await expect.poll(async () => {
        const stream = (await feed.boundingBox())!;
        return stream.x + stream.width <= (await check.boundingBox())!.x;
      }).toBe(true);
      const openNote = id("daily-open-note-" + day);
      await expect(openNote).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => {
        const area = (await id("daily-day-" + day).boundingBox())!;
        const pane = (await frame.boundingBox())!;
        const button = (await openNote.boundingBox())!;
        const right = area.x + area.width;
        return Math.max(Math.abs(pane.x + pane.width - right), Math.abs(button.x + button.width - right));
      }).toBeLessThanOrEqual(1);
    }
    await shot(page, info, "inline-" + width);
  }
  await page.keyboard.insertText("!");
  await expect(body).toHaveText("Маршру!т");
  await id("daily-composer").click();
  await expect(id("daily-composer")).toBeFocused();
  await expect(id("focus-composer")).toBeHidden();
});


test("A meeting action changes only an explicit occurrence and protects the series in Week and Daily", async ({ page }, info) => {
  const root = randomUUID();
  const first = "2030-05-08";
  const title = "Распределение смен";
  const note = { id: root, title, preview: "", revision: 0, createdAt: time, updatedAt: time, deletedAt: null,
    content: meetingDocument(root, { title, date: first, time: "09:30", minutes: 45, repeat: "weekly" }) };
  expect((await page.request.put("/api/v2/notes/" + root, { data: { baseRevision: 0, note } })).ok()).toBe(true);
  const mobile = info.project.name === "iphone";
  await open(page, mobile ? 390 : 1440, 780);
  const id = (value: string) => page.getByTestId(value);
  const action = (date: string) => "actions-event-" + root + "-" + date;
  const event = id("event-" + root + "-" + day);
  await expect(event).toContainText("09:30");
  const original = (await notes(page))[0]!;
  if (mobile) {
    await expect(id(action(day))).toHaveCount(0);
    await event.press("Shift+F10");
  } else await id(action(day)).press("Enter");
  await expect(id("meeting-title")).toHaveValue(title);
  await expect(id("edit-series")).toHaveCount(0);
  await id("meeting-time").fill("11:30");
  await page.keyboard.press("Escape");
  await expect(id("meeting-title")).toHaveCount(0);
  if (mobile) await event.press("Shift+F10");
  else await id(action(day)).click();
  await expect(id("meeting-time")).toHaveValue("09:30");
  await id("meeting-save").click();
  await expect(id("meeting-title")).toHaveCount(0);
  expect(await notes(page)).toEqual([original]);
  if (mobile) await id("calendar-toggle").click();
  await id("open-week").click();
  const week = page.getByRole("dialog");
  await expect(id("week-day-" + day)).toBeVisible();
  await id("week-back").click();
  if (mobile) await week.getByTestId("week-event-" + root + "-" + first).press("Shift+F10");
  else await week.getByTestId(action(first)).click();
  await expect(id("edit-series")).toBeVisible();
  await expect(id("meeting-title")).toHaveCount(0);
  await shot(page, info, "first-occurrence");
  await id("edit-series").click();
  await expect(id("meeting-time")).toHaveValue("09:30");
  await expect(id("meeting-save")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(id("meeting-title")).toHaveCount(0);
  await expect(id("week-day-" + first)).toBeVisible();
  await id("week-forward").click();
  if (mobile) await week.getByTestId("week-event-" + root + "-" + day).press("Shift+F10");
  else await week.getByTestId(action(day)).click();
  await expect(id("meeting-title")).toHaveValue(title);
  await id("meeting-time").fill("11:30");
  await shot(page, info, "one-occurrence");
  await id("meeting-save").click();
  await expect(id("meeting-title")).toHaveCount(0);
  await expect(id("week-event-" + root + "-" + day)).toContainText("11:30");
  await page.keyboard.press("Escape");
  await expect(week).toBeHidden();
  await expect(event).toContainText("11:30");
  await expect.poll(async () => (await notes(page)).length).toBe(2);
  const result = await notes(page);
  expect(result.find(n => n.id === root)).toEqual(original);
  expect(result.find(n => n.id === slotId(root, day))?.content.attrs).toMatchObject({
    repeat: "none", seriesId: root, occurrence: day, eventDate: day, eventTime: "11:30", eventMinutes: 45,
  });
  await page.reload();
  await expect(id("daily-composer")).toBeEditable({ timeout: 45000 });
  await expect(event).toHaveCount(1);
  await expect(event).toContainText("11:30");
});

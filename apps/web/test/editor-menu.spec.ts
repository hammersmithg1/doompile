import { test, expect, type Page } from '@playwright/test';
import { editorDocument } from '../../../packages/editor/src/document';

async function slashMenu(page: Page, dark = false, embedded = true) {
  await page.setContent(editorDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, dark, false, false, { embedded, trackCaret: embedded }));
  const editor = page.getByRole('textbox', { name: 'Текст заметки' });
  const menu = page.getByRole('menu', { name: 'Команды блока' });
  await editor.click();
  await editor.pressSequentially('/');
  await expect(menu).toBeVisible();
  return { editor, menu };
}

async function settleFocus(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

test('a filed message is in view before the first editor frame and later links still scroll', async ({ page }) => {
  const initialReveal = { key: 'filed', path: [44] };
  const doc = { type: 'doc', content: Array.from({ length: 45 }, (_, i) =>
    ({ type: 'paragraph', content: [{ type: 'text', text: i === 44 ? 'Взять билеты' : 'День ' + i }] })) };
  const html = editorDocument(doc, false, false, false, { initialReveal });
  // A reused Mac tab can get its new document before the native activity
  // and media messages. Capture the position synchronously at bridge startup.
  const probe = `<script>
    window.__DOOMPILE_ACTIVE__ = false;
    window.ReactNativeWebView = { postMessage(value) {
      if (JSON.parse(value).type !== 'ready') return;
      const view = document.querySelector('.editor-scroll').getBoundingClientRect();
      const last = document.querySelector('.tiptap').lastElementChild.getBoundingClientRect();
      document.body.dataset.filedVisible = String(last.top >= view.top && last.bottom <= view.bottom);
    }};
  </script>`;
  await page.setContent(html.replace('<head>', '<head>' + probe));
  await expect(page.locator('body')).toHaveAttribute('data-filed-visible', 'true');
  await expect(page.getByText('Взять билеты')).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => {
    Object.assign(window, { __DOOMPILE_ACTIVE__: true });
    window.dispatchEvent(new Event('doompile-active'));
    document.querySelector('.editor-scroll')!.scrollTop = 0;
  });
  const reveal = (key: string) => page.evaluate((key) => {
    Object.assign(window, { __DOOMPILE_MEDIA_STATE__: { reveal: { key, path: [44] } } });
    window.dispatchEvent(new Event('doompile-media-state'));
  }, key);
  await reveal(initialReveal.key);
  await settleFocus(page);
  await expect(page.getByText('День 0', { exact: true })).toBeInViewport();
  await reveal('open-again');
  await expect(page.getByText('Взять билеты')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.tiptap')).not.toBeFocused();
});

test('a photo stays on its opening layer until the local image is ready, without blocking input or downloads', async ({ page }) => {
  const id = 'fd1cde22-cd99-4c08-8a58-2bc84fd8a436';
  const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADElEQVQImWO4ZMsGAAL6ARaU8b5mAAAAAElFTkSuQmCC';
  const html = editorDocument({ type: 'doc', content: [
    { type: 'photo', attrs: { photoId: id } }, { type: 'paragraph' },
  ] }, true, false, false, { openingPhoto: true });
  const scroll = page.locator('.editor-scroll');
  const deliver = (photo: string | null | undefined) => page.evaluate(({ id, photo }) => {
    Object.assign(window, { __DOOMPILE_MEDIA_STATE__: { photos: { [id]: photo } } });
    window.dispatchEvent(new Event('doompile-media-state'));
  }, { id, photo });

  await page.setContent(html);
  await settleFocus(page);
  await expect(scroll).toHaveCSS('opacity', '0');
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const image = page.locator('.photo-block img');
  // A load event can precede WebKit's first decoded frame. Hold just
  // this image, with the original decode still in the path.
  await image.evaluate((img: HTMLImageElement) => {
    const decode = img.decode.bind(img);
    const held = new Promise<void>(resolve => img.addEventListener('release', () => resolve(), { once: true }));
    img.decode = async () => { await decode(); img.dataset.decoded = 'true'; await held; };
  });
  await deliver(picture);
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  await expect(image).toHaveJSProperty('complete', true);
  await expect(image).toHaveAttribute('data-decoded', 'true');
  await settleFocus(page);
  await expect(scroll).toHaveCSS('opacity', '0');
  await image.dispatchEvent('release');
  await expect(scroll).toHaveCSS('opacity', '1');
  await expect(page.getByText('Загружаем фото…')).toBeHidden();

  for (const [value, status] of [[undefined, 'Загружаем фото…'], [null, 'Фотография пока недоступна']] as const) {
    await page.setContent(html);
    await deliver(value);
    await expect(scroll).toHaveCSS('opacity', '1');
    await expect(page.getByText(status)).toBeVisible();
  }
  await page.setContent(html);
  await deliver('data:image/png;base64,AAAA');
  await expect(scroll).toHaveCSS('opacity', '1');
  await page.setContent(html);
  const caption = page.getByRole('textbox', { name: 'Подпись к фото' });
  await caption.click();
  await page.keyboard.insertText('Карта');
  await expect(scroll).toHaveCSS('opacity', '1');
  await deliver(picture);
  await expect(caption).toHaveValue('Карта');
  await expect(caption).toBeFocused();
});

test('the writing hint follows the new line without moving the caret into an Inbox message', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const message = {
    type: 'paragraph',
    attrs: { captureId: '37c81691-5399-4bb8-975f-33cdce804007', capturedAt: '2026-03-16T12:00:00.000Z' },
    content: [{ type: 'text', text: 'Встреча' }],
  };
  const blank = { type: 'paragraph' };
  const editor = page.locator('.tiptap');
  const lines = editor.locator(':scope > p');
  const hints = editor.locator('[data-placeholder]');
  for (const embedded of [false, true]) {
    const content = embedded ? [blank] : [blank, blank, message];
    await page.setContent(editorDocument({ type: 'doc', attrs: { dailyDate: '2026-03-16' }, content },
      false, false, false, { embedded }));
    await expect(hints).toHaveCount(1);
    await expect(lines.nth(embedded ? 0 : 1)).toHaveAttribute('data-placeholder', 'Текст или / для команд');
    await lines.last().click();
    await page.keyboard.press('End');
    if (embedded) await page.keyboard.insertText('Встреча');
    // Chromium can send both keys in the frame that focused the editor.
    // Wait for selectionchange and verify the actual starting position.
    await settleFocus(page);
    await expect.poll(() => lines.last().evaluate(el => {
      const selection = getSelection();
      if (!selection?.isCollapsed || !el.contains(selection.focusNode)) return null;
      // WebKit can place the caret after the text node, on the paragraph.
      const prefix = selection.getRangeAt(0).cloneRange();
      prefix.setStart(el, 0);
      return prefix.toString();
    })).toBe('Встреча');
    for (let i = 1; i <= 2; i++) {
      await page.keyboard.press('Enter');
      await expect(lines).toHaveCount(content.length + i);
      await expect(hints).toHaveCount(1);
      await expect(lines.last()).toHaveAttribute('data-placeholder', 'Текст или / для команд');
      await expect.poll(() => lines.last().evaluate(el => el.contains(getSelection()?.focusNode ?? null))).toBe(true);
    }
    await page.keyboard.insertText('Я');
    await expect(lines.last()).toHaveText('Я');
    await expect(hints).toHaveCount(0);
    await page.keyboard.press('Backspace');
    await expect(hints).toHaveCount(1);
    await page.keyboard.press('Backspace');
    await expect(lines).toHaveCount(content.length + 1);
    await expect(lines.last()).toHaveAttribute('data-placeholder', 'Текст или / для команд');
    await expect(embedded ? lines.first() : editor.locator('.inbox-message')).toHaveText('Встреча');
  }
  expect(errors).toEqual([]);
});

test('an editor loaded inactive restores its placeholder without a document edit', async ({ page }, info) => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const html = editorDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, dark, false, false, { embedded: true, placeholder: 'Продолжить мысль…' });
    const capture = '<script>window.__DOOMPILE_ACTIVE__=false;window.__editorMessages=[];window.ReactNativeWebView={postMessage:value=>window.__editorMessages.push(JSON.parse(value))};</script>';
    await page.setContent(html.replace('<head>', `<head>${capture}`));
    const editor = page.locator('.tiptap');
    await expect(editor).toHaveAttribute('contenteditable', 'false');
    await page.evaluate(() => {
      Object.assign(window, { __DOOMPILE_ACTIVE__: true });
      window.dispatchEvent(new Event('doompile-active'));
    });
    await expect(editor).toHaveAttribute('contenteditable', 'true');
    await expect(editor.locator('.is-empty')).toHaveAttribute('data-placeholder', 'Продолжить мысль…');
    await expect(editor).toHaveText('');
    await page.screenshot({ path: info.outputPath(`reactivated-placeholder-${theme}.png`) });
    expect(await page.evaluate(() => (window as unknown as { __editorMessages: Array<{type: string}> }).__editorMessages.filter(message => message.type === 'change'))).toEqual([]);

    await page.setContent(editorDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, dark, false, true));
    await expect(page.locator('.tiptap')).toHaveAttribute('contenteditable', 'false');
    await expect(page.locator('.tiptap .is-empty')).toHaveCount(0);
  }
});

test('slash menu preserves focus activation, pointer and editor keyboard commands', async ({ page }, info) => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    for (const activation of ['focus', 'pointer', 'keyboard']) {
      await test.step(`${theme}: ${activation}`, async () => {
        const { editor, menu } = await slashMenu(page, dark);
        const paragraph = menu.getByRole('menuitem', { name: 'Текст', exact: true });
        if (activation === 'focus') {
          // Keyboard and assistive activation can focus the item without a
          // pointerdown. Let the editor's blur update finish before activation.
          await paragraph.focus();
          await settleFocus(page);
          await expect(paragraph).toBeFocused();
          await expect(menu).toBeVisible();
          await page.screenshot({ path: info.outputPath(`menu-focused-${theme}.png`) });
          await paragraph.press('Enter');
        } else if (activation === 'pointer') {
          await paragraph.click();
        } else {
          await editor.press('Enter');
        }
        await expect(menu).toBeHidden();
        await expect(editor).toHaveText('');
        await page.keyboard.insertText('Мысль без команды');
        await expect(editor).toHaveText('Мысль без команды');
        if (activation === 'focus') await page.screenshot({ path: info.outputPath(`menu-applied-${theme}.png`) });
      });
    }
  }
});

test('a stale slash command cannot change the document after its context is gone', async ({ page }) => {
  const { editor, menu } = await slashMenu(page);
  const heading = await menu.getByRole('menuitem', { name: 'Заголовок 2', exact: true }).elementHandle();
  expect(heading).not.toBeNull();
  await menu.getByRole('menuitem', { name: 'Текст', exact: true }).focus();
  await settleFocus(page);
  await expect(menu).toBeVisible();
  await page.evaluate(() => {
    const outside = document.createElement('button');
    outside.textContent = 'Другой элемент';
    document.body.append(outside);
    outside.focus();
  });
  await expect(menu).toBeHidden();
  await heading!.evaluate(element => {
    if (!(element instanceof HTMLButtonElement)) throw new Error('Expected a block command button');
    element.click();
  });
  await expect(editor.locator('p')).toHaveText('/');
  await expect(editor.locator('h2')).toHaveCount(0);
  await editor.press('Backspace');
  await page.keyboard.insertText('Сохранить эту строку');
  await expect(menu).toBeHidden();
  // A queued accessibility activation must not format an unrelated selection.
  await heading!.evaluate(element => {
    if (!(element instanceof HTMLButtonElement)) throw new Error('Expected a block command button');
    element.click();
  });
  await expect(editor.locator('p')).toHaveText('Сохранить эту строку');
  await expect(editor.locator('h2')).toHaveCount(0);
});

test('embedded command menus fit the host visible viewport without changing full editor bounds', async ({ page }, info) => {
  for (const dark of [false, true]) {
    const { editor, menu } = await slashMenu(page, dark);
    const setViewport = async (visible: { top: number; height: number } | null) => {
      await page.evaluate(value => {
        Object.assign(window, { __DOOMPILE_VISIBLE_VIEWPORT__: value });
        window.dispatchEvent(new Event('doompile-viewport'));
      }, visible);
    };
    await setViewport({ top: 80, height: 200 });
    await expect.poll(async () => {
      const box = await menu.boundingBox();
      return Boolean(box && box.y >= 88 && box.y + box.height <= 272);
    }).toBe(true);
    await page.screenshot({ path: info.outputPath(`menu-host-viewport-${dark ? 'dark' : 'light'}.png`) });
    for (const height of [140, 120, 90, 60]) {
      await setViewport({ top: 130, height });
      await expect(menu).toHaveAttribute('data-compact', 'true');
      await expect.poll(async () => {
        const box = await menu.boundingBox();
        const row = await menu.getByRole('menuitem', { name: 'Текст', exact: true }).boundingBox();
        return Boolean(box && row && box.y >= 138 && box.y + box.height <= 130 + height - 8
          && row.height >= 44 && row.y >= 138 && row.y + row.height <= 130 + height - 8);
      }).toBe(true);
    }
    await page.screenshot({ path: info.outputPath(`menu-compact-60-${dark ? 'dark' : 'light'}.png`) });
    await menu.getByRole('menuitem', { name: 'Текст', exact: true }).click();
    await expect(menu).toBeHidden();
    await expect(editor).toHaveText('');
    await setViewport(null);
    await editor.pressSequentially('/');
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute('data-compact', 'false');
    await expect.poll(async () => (await menu.boundingBox())?.height ?? 0).toBeGreaterThan(200);

    const full = await slashMenu(page, dark, false);
    await setViewport({ top: 80, height: 200 });
    await expect.poll(async () => (await full.menu.boundingBox())?.height ?? 0).toBeGreaterThan(200);
  }
});

test('native caret reports distinguish editing from a host viewport echo', async ({ page }) => {
  const html = editorDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, false, false, false, { embedded: true, trackCaret: true });
  const capture = '<script>window.__editorMessages=[];window.ReactNativeWebView={postMessage:value=>window.__editorMessages.push(JSON.parse(value))};</script>';
  await page.setContent(html.replace('<head>', `<head>${capture}`));
  const editor = page.getByRole('textbox', { name: 'Текст заметки' });
  const caretReports = () => page.evaluate(() => {
    const messages = (window as unknown as { __editorMessages: Array<{ type: string; focused: boolean; top: number; bottom: number; menuTop?: number; menuBottom?: number; reveal: boolean }> }).__editorMessages;
    return messages.filter(message => message.type === 'caret');
  });
  await editor.click();
  await editor.pressSequentially('/');
  await expect(page.getByRole('menu')).toBeVisible();
  await expect.poll(async () => (await caretReports()).some(report => report.focused && report.reveal && Number.isFinite(report.menuTop))).toBe(true);
  const report = (await caretReports()).find(report => report.focused && report.reveal && Number.isFinite(report.menuTop));
  expect(Number.isFinite(report?.top) && Number.isFinite(report?.bottom)).toBe(true);
  expect(report!.bottom).toBeGreaterThan(report!.top);
  expect(Number.isFinite(report?.menuTop) && Number.isFinite(report?.menuBottom)).toBe(true);
  expect(report!.menuBottom!).toBeGreaterThan(report!.menuTop!);
  await settleFocus(page);
  await page.evaluate(() => {
    (window as unknown as { __editorMessages: unknown[] }).__editorMessages.length = 0;
    Object.assign(window, { __DOOMPILE_VISIBLE_VIEWPORT__: { top: 80, height: 180 } });
    window.dispatchEvent(new Event('doompile-viewport'));
  });
  await expect.poll(async () => (await caretReports()).some(report => report.focused && report.reveal === false)).toBe(true);
  expect((await caretReports()).some(report => report.reveal)).toBe(false);
  await page.evaluate(() => { (window as unknown as { __editorMessages: unknown[] }).__editorMessages.length = 0; });
  await page.keyboard.insertText('з');
  await expect.poll(async () => (await caretReports()).some(report => report.focused && report.reveal)).toBe(true);
});

test('command taps commit once, cancel safely and leave a caret inside the meeting', async ({ page }, info) => {
  const activate = async (target: ReturnType<Page['locator']>) =>
    info.project.name === 'iphone' ? target.tap() : target.click();
  for (const [i, query] of ['вст', 'голос', 'vo'].entries()) {
    const { editor, menu } = await slashMenu(page, i === 1, false);
    await page.keyboard.insertText(query);
    const command = menu.getByRole('menuitem', { name: 'Встреча', exact: true });
    await expect(menu.getByRole('menuitem')).toHaveCount(1);
    await expect(command).toBeVisible();
    if (i === 0) {
      await page.screenshot({ path: info.outputPath('command-ru.png'), scale: 'css' });
      const { x, y } = (await command.boundingBox())!;
      await page.mouse.move(x + 24, y + 22);
      await page.mouse.down();
      await page.mouse.move(x + 72, y + 22, { steps: 4 });
      await page.mouse.up();
      await expect(editor).toHaveText('/вст');
      await expect(page.locator('.meeting-card')).toHaveCount(0);
    }
    if (i === 2) await editor.press('Enter');
    else await activate(command.locator(i === 0 ? '.command-icon' : '.command-copy > span'));
    await expect(menu).toBeHidden();
    const card = editor.locator('.meeting-card');
    await expect(card).toHaveCount(1);
    await expect(editor).not.toContainText('/' + query);
    await page.keyboard.insertText('Вопросы к обсуждению');
    await expect(card).toContainText('Вопросы к обсуждению');
    await expect(card).not.toHaveAttribute('data-recording', 'true');
    const box = (await card.boundingBox())!;
    if (info.project.name === 'iphone') expect(Math.abs(2 * box.x + box.width - page.viewportSize()!.width)).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath('meeting-' + i + '.png'), scale: 'css' });
  }
  await page.setContent(editorDocument({ type: 'doc', content: [{ type: 'paragraph' }] }, false));
  const tools = page.locator('#editor-toolbar');
  const keyboard = tools.locator('[data-editor-action=keyboard]');
  await page.locator('.tiptap').click();
  const bounds = await keyboard.boundingBox();
  await activate(tools.locator('[data-editor-action=meeting]'));
  await expect(page.locator('.meeting-card')).toHaveCount(1);
  await page.keyboard.insertText('Быстрый ввод');
  await expect(page.locator('.meeting-card')).toContainText('Быстрый ввод');
  if (info.project.name === 'iphone') {
    const actions = tools.locator('.toolbar-actions');
    const before = await actions.evaluate(el => el.scrollLeft);
    await actions.evaluate(el => el.scrollTo(el.scrollWidth, 0));
    await expect.poll(() => actions.evaluate(el => el.scrollLeft)).toBeGreaterThan(before);
    expect(await keyboard.boundingBox()).toEqual(bounds);
    await page.screenshot({ path: info.outputPath('toolbar-end.png'), scale: 'css' });
    await actions.evaluate(el => el.scrollTo(0, 0));
    await expect.poll(() => actions.evaluate(el => el.scrollLeft)).toBe(0);
  }
  await expect.poll(() => keyboard.boundingBox()).toEqual(bounds);
  await activate(keyboard);
  await expect(page.locator('.tiptap')).not.toBeFocused();
  if (info.project.name === 'iphone') {
    const rail = tools.locator('.toolbar-actions');
    for (const width of [320, 350, 355, 360, 375, 390, 402, 430]) {
      await page.setViewportSize({ width, height: 760 });
      for (const end of [false, true]) {
        const visible = await rail.evaluate(async (row, end) => {
          row.scrollLeft = end ? row.scrollWidth : 0;
          await new Promise(requestAnimationFrame);
          const box = row.getBoundingClientRect();
          return [...row.querySelectorAll('button')].map(button => {
            const rect = button.firstElementChild!.getBoundingClientRect();
            return Math.max(0, Math.min(box.right, rect.right) - Math.max(box.left, rect.left)) / rect.width;
          });
        }, end);
        expect(visible.filter(ratio => ratio > .99).length).toBeGreaterThanOrEqual(width < 355 ? 5 : 6);
        expect(visible.every(ratio => ratio <= .01 || ratio >= .99), 'whole icons at ' + width).toBe(true);
      }
      if (width === 320 || width === 402) {
        await rail.evaluate(row => row.scrollTo(0, 0));
        await page.screenshot({ path: info.outputPath('toolbar-' + width + '.png'), scale: 'css' });
      }
    }
  }
});

test('one vertical drag moves siblings with descendants and is undone as one change', async ({ page }, info) => {
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const task = (text: string) => ({ type: 'taskItem', content: [paragraph(text)] });
  const list = (text: string) => ({ type: 'taskList', content: [task(text)] });
  await page.setContent(editorDocument({ type: 'doc', content: [
    paragraph('Дорога'), paragraph('Монтаж'),
    { type: 'taskList', content: [{ ...task('Основное'), content: [paragraph('Основное'), list('Подзадача')] }, task('Следующее')] },
    ...Array.from({ length: 60 }, (_, i) => paragraph('Пункт ' + i)),
  ] }, false));
  const editor = page.locator('.tiptap');
  const start = async (text: string) => {
    const handle = page.getByRole('button', { name: 'Блок: ' + text, exact: true });
    await expect(handle).toBeVisible();
    const b = (await handle.boundingBox())!;
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    const center = await editor.getByText(text, { exact: true }).evaluate(el => {
      const r = document.createRange();
      r.selectNodeContents(el);
      const first = r.getClientRects()[0];
      return (first.top + first.bottom) / 2;
    });
    expect(Math.abs(center - y)).toBeLessThanOrEqual(1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    return { x, y };
  };
  const drag = async (text: string, to: string) => {
    const { x } = await start(text);
    const end = (await editor.getByText(to, { exact: true }).boundingBox())!;
    await page.mouse.move(x, end.y + end.height - 2, { steps: 8 });
    await expect(page.locator('.block-drop')).toBeVisible();
    await page.screenshot({ path: info.outputPath('moving-' + text + '.png'), scale: 'css' });
    await page.mouse.up();
  };
  const direct = editor.locator(':scope > p').first();
  await drag('Дорога', 'Монтаж');
  await expect(direct).toHaveText('Монтаж');
  await editor.press('ControlOrMeta+z');
  await expect(direct).toHaveText('Дорога');
  await drag('Основное', 'Следующее');
  await expect(editor.locator('li p')).toHaveText(['Следующее', 'Основное', 'Подзадача']);
  await expect(editor.locator('li li p')).toHaveText('Подзадача');
  await editor.press('ControlOrMeta+z');
  await expect(editor.locator('li p')).toHaveText(['Основное', 'Подзадача', 'Следующее']);
  const { x } = await start('Дорога');
  const scroll = page.locator('.editor-scroll');
  const bottom = (await scroll.boundingBox())!;
  await page.mouse.move(x, bottom.y + bottom.height - 15, { steps: 6 });
  await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await page.mouse.up();
  await expect(direct).toHaveText('Монтаж');
  await editor.press('ControlOrMeta+z');
  await expect(direct).toHaveText('Дорога');
});

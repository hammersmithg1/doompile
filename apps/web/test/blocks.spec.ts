import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { isolated } from './isolated';
import { noteAction, openNotes, editFirstLine, editorFrame, noteEditor, selectText, enterParagraph } from './editor-helpers';

isolated('tapping below a reopened note continues at the last block without changing the title', async ({ page }, info) => {
  const id = randomUUID(), title = 'С чистого листа', body = 'Одна заметка. И немного важного.';
  const content = {
    type: 'doc', attrs: { editorVersion: 2 },
    content: [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: title }] },
      { type: 'paragraph', content: [
        { type: 'text', text: 'Одна ' }, { type: 'text', marks: [{ type: 'bold' }], text: 'мысль' },
        { type: 'text', text: '. ' + body },
      ] },
      { type: 'paragraph' },
    ],
  };
  expect((await page.request.put('/api/v2/notes/' + id, { data: {
    note: { id, title, content, updatedAt: new Date().toISOString(), deletedAt: null }, baseRevision: 0,
  } })).ok()).toBe(true);
  const editor = noteEditor(page), stage = editorFrame(page).locator('.editor-stage');
  const press = async (x: number, y: number) => {
    if (info.project.use.hasTouch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
  };
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto('/notes/' + id);
    await expect(editor).toBeEditable({ timeout: 45000 });
    await expect(editorFrame(page).locator('html')).toHaveAttribute('data-theme', theme);
    const box = (await editor.boundingBox())!, area = (await stage.boundingBox())!;
    const target = theme === 'light' ? box : area;
    await press(target.x + target.width * .95, target.y + target.height * .95);
    await expect(editor).toBeFocused();
    await expect.poll(() => editor.evaluate(root => {
      const sel = getSelection();
      return sel?.isCollapsed && root.lastElementChild?.contains(sel.focusNode);
    })).toBe(true);
    await expect(editor.locator('p')).toHaveCount(2);
    await page.screenshot({path: info.outputPath('editor-bottom-' + theme + '.png')});
    await page.keyboard.press('Backspace');
    await expect(editor.locator('p')).toHaveCount(1);
    // Click a real line to move away, then resume beyond the final glyph.
    const heading = (await editor.locator('h1').boundingBox())!;
    await press(heading.x + 8, heading.y + heading.height / 2);
    await expect.poll(() => editor.evaluate(root => root.firstElementChild?.contains(getSelection()?.focusNode ?? null))).toBe(true);
    const end = (await editor.boundingBox())!;
    await press(end.x + end.width / 2, end.y + end.height - 16);
    await page.keyboard.insertText(' Далее.');
    await expect(editor.locator('p')).toHaveText('Одна мысль. ' + body + (theme === 'dark' ? ' Далее. Далее.' : ' Далее.'));
    await expect(editor.locator('strong')).toHaveText('мысль');
    await expect(editor.locator('h1')).toHaveText(title);
    if (theme === 'light') {
      await enterParagraph(page);
      await expect(editor.locator('p')).toHaveCount(2);
      await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано', { timeout: 30000 });
    }
  }
});

test('slash blocks, Markdown, removable H1, swipe indentation and undo retain one document', async ({ page }, info) => {
  await page.request.post('/api/auth/development'); await page.goto('/doompile'); await openNotes(page);
  await page.getByTestId('create-note').click();
  const editor = noteEditor(page), frame = editorFrame(page);
  const menu = frame.getByRole('menu', { name: 'Команды блока' });
  const capture = async (name: string) => { const path = info.outputPath(`${name}.png`); await page.screenshot({ path }); await info.attach(name, { path, contentType: 'image/png' }); };
  await editFirstLine(page, 'Документ из блоков');
  await editor.press('End'); await editor.press('Enter');
  await editor.pressSequentially('/h2');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveCount(1);
  await capture('slash-filter-h2-light');
  await editor.press('Enter'); await expect(editor.locator('h2')).toHaveText(''); await page.keyboard.insertText('Планы на неделю');
  await expect(editor.locator('h2')).toHaveText('Планы на неделю');
  await enterParagraph(page); await editor.pressSequentially('/');
  await expect(menu).toBeVisible();
  await capture('slash-all-light');
  await editor.press('Escape');
  await expect(menu).toBeHidden();
  await expect(editor.locator('p').filter({ hasText: /^\/$/ })).toHaveCount(1);
  await editor.press('Backspace'); await editor.pressSequentially('/задачи');
  await menu.getByRole('menuitem', { name: 'Чек-лист', exact: true }).click();
  await page.keyboard.insertText('Собрать идеи'); await enterParagraph(page); await page.keyboard.insertText('Выбрать главное');
  await expect(editor.locator('ul[data-type="taskList"] li')).toHaveCount(2);
  await expect(editor.locator('ul[data-type="taskList"] > li > div > p')).toHaveText(['Собрать идеи', 'Выбрать главное']);
  const taskItem = editor.locator('ul[data-type="taskList"] > li').nth(1);
  const taskOrigin = (await taskItem.boundingBox())!.x;
  const taskHandle = frame.getByRole('button', { name: 'Блок: Выбрать главное', exact: true });
  const taskGrip = (await taskHandle.boundingBox())!;
  await page.mouse.move(taskGrip.x + taskGrip.width / 2, taskGrip.y + taskGrip.height / 2); await page.mouse.down();
  await page.mouse.move(taskGrip.x + taskGrip.width / 2 + 24, taskGrip.y + taskGrip.height / 2, { steps: 5 });
  await expect.poll(async () => (await taskItem.boundingBox())!.x).toBeGreaterThan(taskOrigin + 8);
  expect((await taskHandle.boundingBox())!.x + taskGrip.width).toBeLessThanOrEqual((await taskItem.locator('input').boundingBox())!.x);
  await capture('task-swipe-intermediate');
  await page.mouse.move(taskGrip.x + taskGrip.width / 2 + 64, taskGrip.y + taskGrip.height / 2, { steps: 5 }); await page.mouse.up();
  await expect(editor.locator('ul[data-type="taskList"] ul[data-type="taskList"]')).toHaveCount(1);
  await editor.press('Shift+Tab');
  await editor.press('Tab');
  await expect(editor.locator('ul[data-type="taskList"] ul[data-type="taskList"]')).toHaveCount(1);
  await editor.press('Shift+Tab');
  await expect(editor.locator('ul[data-type="taskList"] ul[data-type="taskList"]')).toHaveCount(0);
  await editor.locator('input[type="checkbox"]').first().check();
  await expect(editor.locator('li[data-checked="true"]')).toHaveCount(1);
  await editor.focus(); await editor.press('ControlOrMeta+End');
  await editor.press('Enter'); await editor.press('Enter');
  await editor.pressSequentially('## '); await page.keyboard.insertText('Из Markdown');
  await expect(editor.locator('h2').last()).toHaveText('Из Markdown');
  await enterParagraph(page); await page.keyboard.insertText('Строка с отступом');
  const paragraph = editor.locator('p').filter({ hasText: 'Строка с отступом' });
  const handle = frame.getByRole('button', { name: 'Блок: Строка с отступом', exact: true });
  await expect(handle).toBeVisible();
  const original = await editor.innerText();
  const textBounds = (await paragraph.boundingBox())!;
  const bounds = (await handle.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width / 2 + 24, bounds.y + bounds.height / 2, { steps: 5 });
  await expect.poll(async () => (await paragraph.boundingBox())!.x).toBeGreaterThan(textBounds.x + 8);
  expect((await handle.boundingBox())!.x + bounds.width).toBeLessThanOrEqual((await paragraph.boundingBox())!.x);
  await capture('swipe-right-intermediate');
  await page.mouse.move(bounds.x + bounds.width / 2 + 60, bounds.y + bounds.height / 2, { steps: 5 });
  await capture('swipe-right-ready'); await page.mouse.up();
  await expect(paragraph).toHaveAttribute('data-indent', '1');
  expect(await editor.innerText()).toBe(original);
  await capture('swipe-right-committed');
  await editor.press('ControlOrMeta+z'); await expect(paragraph).not.toHaveAttribute('data-indent');
  await editor.press('ControlOrMeta+Shift+z'); await expect(paragraph).toHaveAttribute('data-indent', '1');
  const moved = (await handle.boundingBox())!;
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2); await page.mouse.down();
  await page.mouse.move(moved.x + moved.width / 2 - 38, moved.y + moved.height / 2, { steps: 5 });
  await capture('swipe-left-intermediate'); await page.mouse.up();
  await expect(paragraph).not.toHaveAttribute('data-indent');
  await handle.click(); await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Цитата', exact: true }).click();
  await expect(editor.locator('blockquote')).toHaveText('Строка с отступом');
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(frame.locator('html')).toHaveAttribute('data-theme', theme);
    await editor.focus(); await editor.press('ControlOrMeta+End'); await editor.press('ArrowRight');
    await capture(`blocks-${theme}`);
    await frame.getByRole('button', { name: 'Блок: Планы на неделю', exact: true }).click();
    await capture(`block-type-menu-${theme}`);
    await editor.press('Escape');
  }
  // H1 is a regular block: Backspace at its start converts it into a paragraph.
  await selectText(page, 'Документ из блоков'); await editor.press('ArrowLeft'); await editor.press('Backspace');
  await expect(editor.locator('h1')).toHaveCount(0);
  await expect(editor.locator('p').first()).toHaveText('Документ из блоков');
  await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
  await page.reload(); await openNotes(page); await page.getByRole('button', { name: /^Документ из блоков/ }).first().click();
  await expect(editor.locator('h1')).toHaveCount(0);
  await expect(editor.locator('li[data-checked="true"]')).toHaveCount(1);
  await expect(editor.locator('blockquote')).toHaveText('Строка с отступом');
  await noteAction(page, 'delete-note');
});

test('selection links edit the selected fragment and preserve the rest of the block', async ({ page }, info) => {
  await page.request.post('/api/auth/development'); await page.goto('/doompile'); await openNotes(page); await page.getByTestId('create-note').click();
  const editor = noteEditor(page), frame = editorFrame(page);
  await editFirstLine(page, 'Ссылки и фрагменты'); await editor.press('End'); await editor.press('Enter');
  await page.keyboard.insertText('До ссылки и после.'); await selectText(page, 'ссылки');
  await frame.getByRole('button', { name: 'Ссылка', exact: true }).click();
  await frame.getByRole('textbox', { name: 'Адрес ссылки' }).fill('javascript:alert(1)');
  await frame.getByRole('button', { name: 'Применить ссылку' }).click();
  await expect(frame.getByRole('alert')).toBeVisible();
  await frame.getByRole('textbox', { name: 'Адрес ссылки' }).fill('https://example.com/');
  const path = info.outputPath('selection-link-input.png'); await page.screenshot({ path }); await info.attach('selection-link-input', { path, contentType: 'image/png' });
  await frame.getByRole('button', { name: 'Применить ссылку' }).click();
  await expect(editor.locator('a')).toHaveText('ссылки'); await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com/');
  await expect(editor.locator('p').first()).toHaveText('До ссылки и после.');
  await noteAction(page, 'delete-note');
});

import { test, expect, type Page } from '@playwright/test';
import designTokens from '../../../packages/design/tokens.json';
import { noteAction, openNotes, expectSettledMobilePage, editFirstLine, editorFrame, noteEditor, selectText, requestNoteDeletion, restoreFromTrash } from './editor-helpers';
import { isolated } from './isolated';

async function setTheme(page: Page, theme: 'light' | 'dark', selectedEditor = false) {
  await page.emulateMedia({ colorScheme: theme });
  const hex = designTokens.colors.background[theme === 'dark' ? 1 : 0].slice(1);
  const rgb = `rgb(${[0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`;
  await expect(page.getByTestId('doompile-app')).toHaveCSS('background-color', rgb);
  if (selectedEditor) await expect(editorFrame(page).locator('html')).toHaveAttribute('data-theme', theme);
}

isolated('one document: selection formatting, persistence, long first line, confirmed deletion and recovery from Trash', async ({ page }, info) => {
  const title = `Мысли ${info.project.name}`;
  const originalViewport = page.viewportSize()!;
  await page.goto('/doompile'); await openNotes(page);
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  const capture = async (name: string) => { const path = info.outputPath(`${name}.png`); await page.screenshot({ path, fullPage: true }); await info.attach(name, { path, contentType: 'image/png' }); };
  if (info.project.name === 'iphone') await expectSettledMobilePage(page, 'notes');
  await capture('list-light');
  await page.getByTestId('create-note').click();
  const createdNoteId = await page.locator('iframe[title="Редактор заметки"]:visible').getAttribute('data-note-id');
  expect(createdNoteId).toMatch(/^[0-9a-f-]{36}$/);
  try {
    const frame = editorFrame(page), editor = noteEditor(page);
    const toolbar = frame.getByRole('toolbar', { name: 'Форматирование выделения' });
    await expect(page.getByTestId('note-title')).toHaveCount(0);
    await expect(editor.locator('h1')).toHaveCount(1);
    await expect(toolbar).toBeHidden();
    await capture('empty-document-light');
    await editFirstLine(page, title);
    await editor.press('End');
    await editor.press('Enter');
    await page.keyboard.insertText('Одна мысль. Важная мысль.');
    await expect(editor.locator('p').first()).toHaveText('Одна мысль. Важная мысль.');
    await selectText(page, 'Важная мысль.');
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole('button', { name: 'Жирный', exact: true }).click();
    await expect(editor.locator('strong')).toHaveText('Важная мысль.');
    await capture('selection-formatting-light');
    await editor.press('ArrowRight');
    await expect(toolbar).toBeHidden();
    await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
    await capture('editor-light');
    await page.reload(); await openNotes(page);
    await page.getByRole('button', { name: new RegExp(`^${title}`) }).first().click();
    await expect(editor.locator('h1').first()).toHaveText(title);
    await expect(editor.locator('strong')).toHaveText('Важная мысль.');
    await setTheme(page, 'dark', true);
    await capture('editor-dark');
    await selectText(page, 'Важная мысль.');
    await expect(toolbar).toBeVisible();
    await capture('selection-formatting-dark');
    await editor.press('ArrowRight');
    if (info.project.name === 'iphone') {
      await page.getByTestId('back-to-notes').click();
      await capture('list-dark');
      await page.getByRole('button', { name: new RegExp(`^${title}`) }).first().click();
    }
    const longTitle = 'Длинная первая строка. '.repeat(20) + 'Последние слова.';
    await editFirstLine(page, longTitle);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 400 });
      for (const theme of ['light', 'dark'] as const) {
        await setTheme(page, theme, true);
        await expect(editor.locator('h1').first()).toHaveText(longTitle);
        await editor.focus();
        // This checks editing/layout, so establish the actual caret independently
        // of the runner OS's document-end keyboard shortcut on emulated iPhone.
        await editor.evaluate(root => {
          let end: Node = root;
          while (end.lastChild) end = end.lastChild;
          const range = document.createRange();
          range.setStart(end, end.textContent!.length); range.collapse(true);
          const selection = window.getSelection()!;
          selection.removeAllRanges(); selection.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
        });
        await expect.poll(() => editor.evaluate(root => {
          let end: Node = root;
          while (end.lastChild) end = end.lastChild;
          const selection = window.getSelection();
          return Boolean(selection?.isCollapsed && selection.focusNode === end && selection.focusOffset === end.textContent!.length);
        })).toBe(true);
        const previousParagraph = await editor.locator('p').last().innerText();
        const addition = ` Проверка ${width} ${theme}.`;
        await page.keyboard.insertText(addition);
        await expect(editor.locator('p').last()).toHaveText(previousParagraph + addition);
        await expect(editor.locator('h1').first()).toHaveText(longTitle);
        await expect.poll(() => editor.evaluate(root => document.documentElement.scrollWidth <= document.documentElement.clientWidth && root.scrollWidth <= root.clientWidth)).toBe(true);
        await selectText(page, addition.trim());
        await expect(toolbar).toBeVisible();
        const layout = await toolbar.evaluate(root => [...root.querySelectorAll('button')].map(button => {
          const rect = button.getBoundingClientRect(); return { width: rect.width, height: rect.height, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, viewport: innerWidth, viewportHeight: innerHeight };
        }));
        for (const button of layout) {
          expect(button.width).toBeGreaterThanOrEqual(44);
          expect(button.height).toBeGreaterThanOrEqual(44);
          expect(button.left).toBeGreaterThanOrEqual(0);
          expect(button.right).toBeLessThanOrEqual(button.viewport);
          expect(button.top).toBeGreaterThanOrEqual(0);
          expect(button.bottom).toBeLessThanOrEqual(button.viewportHeight);
        }
        await capture(`compact-${width}x400-selection-${theme}`);
        await editor.press('ArrowRight');
        await expect(toolbar).toBeHidden();
      }
    }
    await page.setViewportSize(originalViewport);
    await editFirstLine(page, title);
    await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
    await requestNoteDeletion(page);
    await expect(page.getByRole('dialog', { name: 'Удалить заметку?' })).toContainText(title);
    for (const theme of ['light', 'dark'] as const) { await setTheme(page, theme); await capture(`delete-confirm-${theme}`); }
    await page.getByTestId('cancel-delete-note').click();
    await expect(editor.locator('h1').first()).toHaveText(title);
    await noteAction(page, 'delete-note');
    await expect(page.getByTestId(`note-${createdNoteId}`)).toHaveCount(0);
    await restoreFromTrash(page, title);
    await openNotes(page);
    const desktop = info.project.name === 'desktop';
    const restored = page.getByTestId(desktop ? 'notes-overview' : 'note-list')
      .getByTestId(`${desktop ? 'result' : 'note'}-${createdNoteId}`);
    await expect(restored).toHaveAccessibleName(title);
    if (desktop) await expect(page.getByTestId('desktop-note-tree')
      .getByTestId(`note-${createdNoteId}`)).toHaveAccessibleName(title);
    await restored.click();
    await expect(page.locator('iframe[title="Редактор заметки"]:visible')).toHaveAttribute('data-note-id', createdNoteId!);
    await expect(editor.locator('h1').first()).toHaveText(title);
    await expect(editor.locator('strong')).toHaveText('Важная мысль.');
    await noteAction(page, 'delete-note');
  } catch (error) {
    await capture('document-failure-before-cleanup').catch(() => undefined);
    throw error;
  } finally {
    // A failed layout assertion must not leave data for later scenarios.
    await page.goto('about:blank');
    const response = await page.request.get(`/api/v2/notes/${createdNoteId}`);
    if (response.status() !== 404) {
      expect(response.ok()).toBe(true);
      const current = (await response.json()).note;
      const now = new Date().toISOString();
      expect((await page.request.put(`/api/v2/notes/${createdNoteId}`, { data: {
        baseRevision: current.revision, note: { ...current, deletedAt: now, updatedAt: now },
      } })).ok()).toBe(true);
    }
  }
});

test('sign-in uses the same brand and no previous product UI', async ({ page }, info) => {
  await page.goto('/doompile');
  await expect(page.getByTestId('auth-screen')).toBeVisible();
  await expect(page.getByText('Просто место для заметок.')).toBeVisible();
  const path = info.outputPath('sign-in.png'); await page.screenshot({ path }); await info.attach('sign-in', { path, contentType: 'image/png' });
});

isolated('an authenticated tab reloads and edits its document offline', async ({ page, context }, info) => {
  await page.goto('/doompile'); await openNotes(page);
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  await page.getByTestId('create-note').click();
  const title = `Офлайн ${info.project.name} ${Date.now()}`;
  await editFirstLine(page, title);
  const editor = noteEditor(page);
  await editor.press('End'); await editor.press('Enter');
  await page.keyboard.insertText('Этот текст остаётся на устройстве.');
  await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
  await expect.poll(() => page.evaluate(async () => {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return false;
    const cache = await caches.open('doompile-v2.2-notebook-shell');
    const assets = performance.getEntriesByType('resource').map(entry => entry.name).filter(url => new URL(url).pathname.startsWith('/_next/static/'));
    return Boolean(await cache.match('/doompile')) && assets.length > 0 && (await Promise.all(assets.map(url => cache.match(url)))).every(Boolean);
  }), { timeout: 30000 }).toBe(true);
  expect(await page.evaluate(async () => (await caches.open('doompile-v2.2-notebook-shell')).keys().then(keys => keys.map(key => new URL(key.url).pathname).filter(path => path.startsWith('/api/') || path === '/connect' || path === '/admin')))).toEqual([]);
  try {
    await context.setOffline(true); await page.reload(); await openNotes(page);
    await expect(page.getByTestId('doompile-app')).toBeVisible();
    await page.getByRole('button', { name: new RegExp(`^${title}`) }).first().click();
    await expect(editor).toContainText('Этот текст остаётся на устройстве.');
    await editFirstLine(page, `${title} без сети`);
    await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Сохранено на устройстве · ожидает отправки');
    const capture = info.outputPath('offline-editor.png'); await page.screenshot({ path: capture }); await info.attach('offline-editor', { path: capture, contentType: 'image/png' });
    await page.reload(); await openNotes(page);
    await expect(page.getByTestId('doompile-app')).toBeVisible();
    if (await page.getByTestId('nav-bar').count()) {
      await expect(page.getByText('Сохранено на устройстве · ожидает отправки', { exact: true })).toBeVisible();
    } else {
      await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Сохранено на устройстве · ожидает отправки');
    }
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      const path = info.outputPath(`offline-list-${theme}.png`); await page.screenshot({ path }); await info.attach(`offline-list-${theme}`, { path, contentType: 'image/png' });
    }
    await page.getByRole('button', { name: new RegExp(`^${title} без сети`) }).first().click();
    await expect(editor.locator('h1').first()).toHaveText(`${title} без сети`);
  } finally { await context.setOffline(false); }
  await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
  await noteAction(page, 'delete-note');
});

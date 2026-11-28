import { test, expect } from '@playwright/test';
import { noteAction, openNotes, editFirstLine, noteEditor } from './editor-helpers';

test('loading disables creation; document focus and selection survive save acknowledgements', async ({ page, context }, info) => {
  await context.addInitScript(() => {
    if (window.parent !== window) return;
    const originalOpen = indexedDB.open.bind(indexedDB);
    const pending: (() => void)[] = [];
    indexedDB.open = (name, version) => {
      const request = originalOpen(name, version);
      let success: typeof request.onsuccess;
      Object.defineProperty(request, 'onsuccess', { get: () => success, set: value => { success = value; } });
      request.addEventListener('success', event => pending.push(() => success?.call(request, event)));
      return request;
    };
    Object.assign(window, {
      deferredStorageReads: () => pending.length,
      releaseStorageReads: () => { indexedDB.open = originalOpen; for (const callback of pending.splice(0)) callback(); },
    });
  });
  await page.request.post('/api/auth/development');
  await page.goto('/doompile'); await openNotes(page);
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { deferredStorageReads: () => number }).deferredStorageReads())).toBeGreaterThan(0);
  await expect(page.getByText('Загружаем заметки…', { exact: true })).toBeVisible();
  await expect(page.getByTestId('create-note')).toBeDisabled();
  const capture = async (name: string) => { const path = info.outputPath(`${name}.png`); await page.screenshot({ path }); await info.attach(name, { path, contentType: 'image/png' }); };
  for (const theme of ['light', 'dark'] as const) { await page.emulateMedia({ colorScheme: theme }); await capture(`loading-${theme}`); }
  await page.evaluate(() => (window as unknown as { releaseStorageReads: () => void }).releaseStorageReads());
  await expect(page.getByTestId('create-note')).toBeEnabled();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByTestId('create-note').click();
  const editor = noteEditor(page);
  const title = `Выбранная строка ${info.project.name}`;
  await editFirstLine(page, title);
  await editor.press('End'); await editor.press('Enter');
  await page.keyboard.insertText('Строка без потери фокуса');
  await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
  await expect(editor).toBeFocused();
  await editor.press('ArrowLeft'); await editor.press('ArrowLeft');
  await page.keyboard.insertText('!');
  await expect(editor.locator('p').first()).toHaveText('Строка без потери фоку!са');
  await expect(editor.locator('h1').first()).toHaveText(title);
  await capture('document-selection-after-save');
  await noteAction(page, 'delete-note');
});

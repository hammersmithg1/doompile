import { test, expect, type Page } from '@playwright/test';
import designTokens from '../../../packages/design/tokens.json';

async function setTheme(page: Page, theme: 'light' | 'dark', selectedEditor = false) {
  await page.emulateMedia({ colorScheme: theme });
  const hex = designTokens.colors.background[theme === 'dark' ? 1 : 0].slice(1);
  const rgb = `rgb(${[0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`;
  await expect(page.getByTestId('doompile-app')).toHaveCSS('background-color', rgb);
  if (selectedEditor) await expect(page.frameLocator('iframe[title="Редактор заметки"]').locator('html')).toHaveAttribute('data-theme', theme);
}

test('shared notebook: rich text, persistence, deletion and undo', async ({ page }, info) => {
  const title = `Мысли ${info.project.name}`;
  const originalViewport = page.viewportSize()!;
  await page.request.post('/api/auth/development');
  await page.goto('/doompile');
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  const capture = async (name: string) => { const path = info.outputPath(`${name}.png`); await page.screenshot({ path, fullPage: true }); await info.attach(name, { path, contentType: 'image/png' }); };
  await capture('list-light');
  await page.getByTestId('create-note').click();
  await page.getByTestId('note-title').fill(title);
  const frame = page.frameLocator('iframe[title="Редактор заметки"]');
  const editor = frame.getByRole('textbox', { name: 'Текст заметки' });
  await editor.fill('Одна мысль. Одна заметка.');
  await editor.press('End');
  await frame.getByRole('button', { name: 'Жирный', exact: true }).click();
  await editor.pressSequentially(' Важная мысль.', { delay: 15 });
  await expect(editor.locator('strong')).toHaveText(' Важная мысль.');
  await expect(page.getByText('Синхронизировано', { exact: true })).toBeVisible();
  await capture('editor-light');
  await page.reload();
  await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  await expect(page.getByTestId('note-title')).toHaveValue(title);
  await expect(editor).toContainText('Важная мысль.');
  const all = await (await page.request.get('/api/v2/notes')).json();
  const remote = all.notes.find((note: { title: string }) => note.title === title);
  const content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Важная мысль. Пришло с другого устройства.' }] }] };
  const changed = await page.request.put(`/api/v2/notes/${remote.id}`, { data: { note: { ...remote, content, updatedAt: new Date().toISOString() }, baseRevision: remote.revision } });
  expect(changed.ok()).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(editor).toContainText('Пришло с другого устройства.');
  await setTheme(page, 'dark', true);
  await expect(editor).toBeVisible();
  await capture('editor-dark');
  if (info.project.name === 'iphone') {
    await page.getByTestId('back-to-notes').click();
    await expect(page.getByTestId('notes-list')).toBeVisible();
    await capture('list-dark');
    await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  }
  const titleField = page.getByTestId('note-title');
  const longTitle = 'Длинный заголовок. '.repeat(13) + 'Последние слова заголовка.';
  await titleField.fill(longTitle);
  await expect(titleField).toHaveValue(longTitle);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 400 });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme, true);
      await expect(editor).toBeVisible();
      const toolbar = frame.getByRole('toolbar', { name: 'Форматирование текста' });
      await expect(toolbar.getByRole('button')).toHaveCount(8);
      await expect(async () => {
        const layout = await toolbar.evaluate(element => ({
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          frameWidth: document.documentElement.clientWidth,
          documentWidth: document.documentElement.scrollWidth,
          frameHeight: window.innerHeight,
          buttons: [...element.querySelectorAll('button')].map(button => {
            const rect = button.getBoundingClientRect();
            return { name: button.getAttribute('aria-label'), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
          }),
        }));
        expect(layout.scrollWidth, 'Toolbar has no horizontal overflow').toBeLessThanOrEqual(layout.clientWidth);
        expect(layout.documentWidth, 'Editor document has no horizontal overflow').toBeLessThanOrEqual(layout.frameWidth);
        for (const button of layout.buttons) {
          expect(button.width, `${button.name}: target width`).toBeGreaterThanOrEqual(44);
          expect(button.height, `${button.name}: target height`).toBeGreaterThanOrEqual(44);
          expect(button.left, `${button.name}: left edge`).toBeGreaterThanOrEqual(0);
          expect(button.right, `${button.name}: right edge`).toBeLessThanOrEqual(layout.frameWidth);
          expect(button.top, `${button.name}: top edge`).toBeGreaterThanOrEqual(0);
          expect(button.bottom, `${button.name}: bottom edge`).toBeLessThanOrEqual(layout.frameHeight);
        }
        const body = await frame.locator('.editor-scroll').boundingBox();
        expect(body).not.toBeNull();
        const visibleHeight = Math.min(400, body!.y + body!.height) - Math.max(0, body!.y);
        expect(visibleHeight, 'Long title leaves a usable body line in the short viewport').toBeGreaterThanOrEqual(52);
      }).toPass({ timeout: 10000 });
      await titleField.press('ControlOrMeta+End');
      await titleField.press('ArrowLeft');
      await titleField.press('ArrowRight');
      await expect.poll(() => titleField.evaluate(element => {
        const input = element as HTMLTextAreaElement;
        return input.scrollHeight > input.clientHeight && input.scrollTop > 0 && input.selectionEnd === input.value.length;
      })).toBe(true);
      await expect(titleField).toHaveValue(longTitle);
      await editor.click({ position: { x: 12, y: 12 } });
      await expect(editor).toBeFocused();
      await editor.press('ControlOrMeta+End');
      const addition = ` Проверка ${width} ${theme}.`;
      await page.keyboard.insertText(addition);
      await expect(editor).toContainText(addition);
      await expect(titleField).toHaveValue(longTitle);
      await expect(async () => {
        const caret = await editor.evaluate(element => {
          const selection = window.getSelection();
          if (!selection?.rangeCount || !selection.focusNode || !element.contains(selection.focusNode)) return null;
          const range = selection.getRangeAt(0).cloneRange();
          // Measure the just-typed character: collapsed caret ranges can have
          // an empty rectangle in WebKit even when the caret is visible.
          if (range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE && range.startOffset > 0) range.setStart(range.startContainer, range.startOffset - 1);
          const rect = range.getBoundingClientRect();
          const scroll = element.closest('.editor-scroll')!.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, height: rect.height, scrollTop: scroll.top, scrollBottom: scroll.bottom };
        });
        expect(caret).not.toBeNull();
        expect(caret!.height, 'The typed character has a visible line box').toBeGreaterThan(0);
        expect(caret!.top).toBeGreaterThanOrEqual(caret!.scrollTop);
        expect(caret!.bottom).toBeLessThanOrEqual(caret!.scrollBottom);
        const iframe = await page.locator('iframe[title="Редактор заметки"]').boundingBox();
        expect(iframe).not.toBeNull();
        expect(iframe!.y + caret!.top).toBeGreaterThanOrEqual(0);
        expect(iframe!.y + caret!.bottom, 'Typing stays visible in the actual short viewport').toBeLessThanOrEqual(400);
      }).toPass({ timeout: 10000 });
      await capture(`compact-${width}x400-long-title-${theme}`);
    }
  }
  await expect(page.getByText('Синхронизировано', { exact: true })).toBeVisible();
  const compactSaved = await (await page.request.get('/api/v2/notes')).json();
  expect(compactSaved.notes.find((note: { id: string }) => note.id === remote.id)?.title).toBe(longTitle);
  await titleField.fill(title);
  await page.setViewportSize(originalViewport);
  await setTheme(page, 'dark', true);
  await expect(titleField).toHaveValue(title);
  await expect(editor).toContainText('Важная мысль.');
  await page.getByTestId('delete-note').click();
  await expect(page.getByTestId('undo-delete')).toBeVisible();
  await capture('delete-undo');
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(page, theme);
    await expect(page.getByTestId('undo-delete')).toBeVisible();
    await capture(`delete-undo-${theme}`);
  }
  await page.getByTestId('undo-delete').click();
  await expect(page.getByTestId('note-title')).toHaveValue(title);
  await expect(editor).toContainText('Важная мысль.');
  await page.getByTestId('delete-note').click();
});

test('sign-in uses the same brand and no previous product UI', async ({ page }, info) => {
  await page.goto('/doompile');
  await expect(page.getByTestId('auth-screen')).toBeVisible();
  await expect(page.getByText('Просто место для заметок.')).toBeVisible();
  const path = info.outputPath('sign-in.png'); await page.screenshot({ path }); await info.attach('sign-in', { path, contentType: 'image/png' });
});

test('an authenticated tab reloads and edits its notebook offline', async ({ page, context }, info) => {
  await page.request.post('/api/auth/development');
  await page.goto('/doompile');
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  await page.getByTestId('create-note').click();
  const title = `Офлайн ${info.project.name} ${Date.now()}`;
  await page.getByTestId('note-title').fill(title);
  const editor = page.frameLocator('iframe[title="Редактор заметки"]').getByRole('textbox', { name: 'Текст заметки' });
  await editor.fill('Этот текст остаётся на устройстве.');
  await expect(page.getByText('Синхронизировано', { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return false;
    const cache = await caches.open('doompile-v2.2-notebook-shell');
    const assets = performance.getEntriesByType('resource').map(entry => entry.name).filter(url => new URL(url).pathname.startsWith('/_next/static/'));
    return Boolean(await cache.match('/doompile')) && assets.length > 0 && (await Promise.all(assets.map(url => cache.match(url)))).every(Boolean);
  }), { timeout: 30000 }).toBe(true);
  expect(await page.evaluate(async () => (await caches.open('doompile-v2.2-notebook-shell')).keys().then(keys => keys.map(key => new URL(key.url).pathname).filter(path => path.startsWith('/api/') || path === '/connect' || path === '/admin')))).toEqual([]);
  try {
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('doompile-app')).toBeVisible();
    await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
    await expect(editor).toContainText('Этот текст остаётся на устройстве.');
    await page.getByTestId('note-title').fill(`${title} без сети`);
    await expect(page.getByText('Сохранено на устройстве · ожидает отправки', { exact: true })).toBeVisible();
    const capture = info.outputPath('offline-editor.png'); await page.screenshot({ path: capture }); await info.attach('offline-editor', { path: capture, contentType: 'image/png' });
    await page.reload();
    await expect(page.getByTestId('doompile-app')).toBeVisible();
    await expect(page.getByText('Ожидает синхронизации', { exact: true })).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      const path = info.outputPath(`offline-list-${theme}.png`);
      await page.screenshot({ path, fullPage: true });
      await info.attach(`offline-list-${theme}`, { path, contentType: 'image/png' });
    }
    await page.getByRole('button', { name: new RegExp(`^${title} без сети`) }).click();
    await expect(page.getByTestId('note-title')).toHaveValue(`${title} без сети`);
  } finally {
    await context.setOffline(false);
  }
  await expect(page.getByText('Синхронизировано', { exact: true })).toBeVisible();
  await page.getByTestId('delete-note').click();
});

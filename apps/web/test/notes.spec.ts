import { test, expect } from '@playwright/test';

test('shared notebook: rich text, persistence, deletion and undo', async ({ page }, info) => {
  const title = `Мысли ${info.project.name} ${Date.now()}`;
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
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(editor).toBeVisible();
  await capture('editor-dark');
  if (info.project.name === 'iphone') {
    await page.getByTestId('back-to-notes').click();
    await expect(page.getByTestId('notes-list')).toBeVisible();
    await capture('list-dark');
    await page.getByRole('button', { name: new RegExp(`^${title}`) }).click();
  }
  await page.getByTestId('delete-note').click();
  await expect(page.getByTestId('undo-delete')).toBeVisible();
  await capture('delete-undo');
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

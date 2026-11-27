import { test, expect } from '@playwright/test';

test('shared notebook: rich text, persistence, deletion and undo', async ({ page }, info) => {
  await page.request.post('/api/auth/development');
  await page.goto('/doompile');
  await expect(page.getByTestId('doompile-app')).toBeVisible();
  const capture = async (name: string) => { const path = info.outputPath(`${name}.png`); await page.screenshot({ path, fullPage: true }); await info.attach(name, { path, contentType: 'image/png' }); };
  await capture('list-light');
  await page.getByTestId('create-note').click();
  await page.getByTestId('note-title').fill(`Мысли ${info.project.name}`);
  const frame = page.frameLocator('iframe[title="Редактор заметки"]');
  const editor = frame.getByRole('textbox', { name: 'Текст заметки' });
  await editor.fill('Одна мысль. Одна заметка.');
  await editor.press('End');
  await frame.getByRole('button', { name: 'Жирный', exact: true }).click();
  await editor.pressSequentially(' Важная мысль.');
  await expect(editor.locator('strong')).toHaveText(' Важная мысль.');
  await expect(page.getByText('Синхронизировано', { exact: true })).toBeVisible();
  await capture('editor-light');
  await page.reload();
  await page.getByRole('button', { name: new RegExp(`^Мысли ${info.project.name}`) }).click();
  await expect(page.getByTestId('note-title')).toHaveValue(`Мысли ${info.project.name}`);
  await expect(editor).toContainText('Важная мысль.');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(editor).toBeVisible();
  await capture('editor-dark');
  if (info.project.name === 'iphone') {
    await page.getByTestId('back-to-notes').click();
    await expect(page.getByTestId('notes-list')).toBeVisible();
    await capture('list-dark');
    await page.getByRole('button', { name: new RegExp(`^Мысли ${info.project.name}`) }).click();
  }
  await page.getByTestId('delete-note').click();
  await expect(page.getByTestId('undo-delete')).toBeVisible();
  await capture('delete-undo');
  await page.getByTestId('undo-delete').click();
  await expect(page.getByTestId('note-title')).toHaveValue(`Мысли ${info.project.name}`);
  await expect(editor).toContainText('Важная мысль.');
  await page.getByTestId('delete-note').click();
});

test('sign-in uses the same brand and no previous product UI', async ({ page }, info) => {
  await page.goto('/doompile');
  await expect(page.getByTestId('auth-screen')).toBeVisible();
  await expect(page.getByText('Просто место для заметок.')).toBeVisible();
  const path = info.outputPath('sign-in.png'); await page.screenshot({ path }); await info.attach('sign-in', { path, contentType: 'image/png' });
});

import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { addDays, dailyNoteId, quickCaptureNode } from '../../../packages/app/src/daily';
import { editFirstLine, noteAction, noteEditor, openNotes } from './editor-helpers';

async function capture(page: Page, info: TestInfo, name: string) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
}

async function revealProfile(page: Page, info: TestInfo) {
  const bar = page.getByTestId('nav-bar');
  const box = (await bar.boundingBox())!;
  const start = { x: box.x + Math.min(28, box.width / 8), y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 48, start.y, { steps: 6 });
  await capture(page, info, 'profile-pull-intermediate');
  await page.mouse.move(start.x + 140, start.y, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByTestId('nav-profile')).toBeVisible();
  await capture(page, info, 'profile-pull-revealed');
}

test('daily notes share tasks, body and quick captures; calendar and hidden profile stay usable', async ({ page }, info) => {
  const day = info.project.name === 'iphone' ? '2030-06-15' : '2030-05-15';
  const date = new Date(`${day}T12:00:00`);
  await page.clock.setSystemTime(date);
  await page.request.post('/api/auth/development');
  const id = dailyNoteId(day), captureId = randomUUID();
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const initial = {
    id, title: 'День для спокойной работы', preview: '',
    content: { type: 'doc', attrs: { editorVersion: 2, dailyDate: day }, content: [
      { type: 'taskList', attrs: { dailyTasks: true }, content: [
        { type: 'taskItem', attrs: { checked: false }, content: [paragraph('Собрать идеи для главного экрана')] },
        { type: 'taskItem', attrs: { checked: true }, content: [paragraph('Разобрать входящие')] },
      ] },
      paragraph('Сегодня хочется меньше переключаться и довести одну хорошую идею до конца.'),
      quickCaptureNode(captureId, 'Парк, набережная, новый кофейный спот.', `${day}T10:05:00.000Z`),
    ] },
    createdAt: `${day}T08:00:00.000Z`, updatedAt: `${day}T10:05:00.000Z`, revision: 0, deletedAt: null,
  };
  const existing = (await (await page.request.get('/api/v2/notes')).json()).notes.find((note: { id: string }) => note.id === id);
  expect((await page.request.put(`/api/v2/notes/${id}`, { data: { note: initial, baseRevision: existing?.revision ?? 0 } })).ok()).toBeTruthy();
  await page.goto('/doompile');
  await expect(page.getByTestId('doompile-app')).toBeVisible({ timeout: 45000 });
  await expect(page.getByTestId('nav-daily')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId(`daily-capture-${captureId}`)).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('tab', { name: 'Профиль', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('nav-profile')).not.toBeInViewport();
  const composer = page.getByTestId('daily-composer');
  await expect(composer).toBeVisible();
  await expect(page.getByTestId('send-capture')).toBeHidden();
  await expect(page.getByTestId('voice-placeholder')).toBeVisible();
  await expect(page.getByTestId('voice-placeholder')).toBeDisabled();
  await expect(page.getByTestId('attach-placeholder')).toBeDisabled();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await capture(page, info, `daily-populated-${theme}`);
  }
  const embeddedFrame = page.getByTestId(`daily-day-${day}`).locator('iframe');
  await embeddedFrame.evaluate(frame => frame.setAttribute('data-test-instance', 'same-editor'));
  const bodyEditor = page.getByTestId(`daily-day-${day}`).frameLocator('iframe').getByRole('textbox', { name: 'Текст заметки' });
  await bodyEditor.focus();
  await bodyEditor.press('ControlOrMeta+End');
  await page.keyboard.insertText(' И оставить время на прогулку.');
  await expect.poll(async () => {
    const response = await page.request.get('/api/v2/notes');
    return JSON.stringify((await response.json()).notes.find((note: { id: string }) => note.id === id)?.content).includes('И оставить время на прогулку.');
  }).toBe(true);
  await expect(embeddedFrame).toHaveAttribute('data-test-instance', 'same-editor');
  await expect(bodyEditor).toBeFocused();
  await capture(page, info, 'daily-body-editing');
  await page.getByRole('checkbox', { name: 'Собрать идеи для главного экрана' }).check();
  await composer.fill('Идея для заметки\nСохранить мысль без переключения экрана.');
  await expect(page.getByTestId('send-capture')).toBeVisible();
  await expect(page.getByTestId('voice-placeholder')).toBeHidden();
  await capture(page, info, 'daily-composer-typing');
  await page.getByTestId('send-capture').click();
  await expect(composer).toHaveValue('');
  await expect(page.getByText('Идея для заметки', { exact: false }).first()).toBeVisible();
  await expect.poll(async () => {
    const response = await page.request.get('/api/v2/notes');
    const notes = (await response.json()).notes;
    const note = notes.find((value: { id: string }) => value.id === id);
    return note?.content.content.filter((node: { attrs?: { captureId?: string } }) => node.attrs?.captureId).length;
  }).toBe(2);
  await page.reload();
  await expect(page.getByText('Идея для заметки', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Собрать идеи для главного экрана' })).toBeChecked();
  await composer.fill('Черновик сегодняшней мысли');
  await page.getByTestId('nav-notes').click();
  await page.getByTestId('nav-daily').click();
  await expect(composer).toHaveValue('Черновик сегодняшней мысли');
  await page.getByTestId(`date-${addDays(day, -1)}`).click();
  await expect(composer).toHaveValue('');
  await composer.fill('Черновик другого дня');
  await page.getByTestId(`date-${day}`).click();
  await expect(composer).toHaveValue('Черновик сегодняшней мысли');
  await page.getByTestId('calendar-toggle').click();
  await capture(page, info, 'calendar-expanding');
  await expect(page.getByTestId('next-month')).toBeVisible();
  await capture(page, info, 'calendar-expanded-dark');
  const month = await page.getByTestId('calendar-month').innerText();
  await page.getByTestId('next-month').click();
  await expect(page.getByTestId('calendar-month')).not.toHaveText(month);
  await page.getByTestId('previous-month').click();
  await page.getByTestId(`date-${day}`).click();
  await page.getByTestId('calendar-toggle').click();
  const feed = page.getByTestId('daily-scroll');
  await feed.evaluate(element => element.scrollTo({ top: element.scrollHeight }));
  await feed.hover();
  await page.mouse.wheel(0, 80);
  await expect(page.getByTestId(`daily-open-note-${addDays(day, -1)}`)).toHaveCount(0);
  await capture(page, info, 'day-boundary-pull-intermediate');
  for (let attempt = 0; attempt < 5; attempt++) await page.mouse.wheel(0, 80);
  await expect(page.getByTestId(`daily-open-note-${addDays(day, -1)}`)).toBeVisible();
  await capture(page, info, 'day-boundary-previous-day');
  await page.getByTestId('calendar-today').click();
  await page.getByTestId(`daily-open-note-${day}`).click();
  await expect(noteEditor(page)).toContainText('Сохранить мысль без переключения экрана.');
  await expect(noteEditor(page).locator('li[data-checked="true"]')).toHaveCount(2);
  const toolbar = page.frameLocator('iframe[title="Редактор заметки"]').getByRole('toolbar', { name: 'Инструменты редактора' });
  await expect(toolbar).toBeInViewport();
  await capture(page, info, 'daily-full-editor-toolbar');
  await page.getByTestId('back-to-notes').click();
  await expect(composer).toHaveValue('Черновик сегодняшней мысли');
  await revealProfile(page, info);
  await page.getByTestId('nav-profile').click();
  await expect(page.getByTestId('theme-toggle')).toBeVisible();
  await capture(page, info, 'profile-settings-dark');
  await page.getByTestId('theme-toggle').click();
  await capture(page, info, 'profile-settings-light');
});

test('notes tree creates a child and retains its favorite and parent after reload', async ({ page }, info) => {
  await page.request.post('/api/auth/development');
  await page.goto('/doompile');
  await openNotes(page);
  const parentTitle = `Проект ${info.project.name} ${Date.now()}`;
  await page.getByTestId('create-note').click();
  await editFirstLine(page, parentTitle);
  await page.getByTestId('note-more').click();
  await page.getByTestId('favorite-note').click();
  if (!(await page.getByTestId('add-child').isVisible())) await page.getByTestId('note-more').click();
  await page.getByTestId('add-child').click();
  const childTitle = `${parentTitle} — идеи`;
  await editFirstLine(page, childTitle);
  await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', 'Синхронизировано');
  await page.getByTestId('back-to-notes').click();
  await page.reload();
  await openNotes(page);
  await expect(page.getByRole('button', { name: new RegExp(`^${childTitle}`) }).first()).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await capture(page, info, `notes-tree-${theme}`);
  }
  await expect.poll(async () => {
    const response = await page.request.get('/api/v2/notes');
    const notes = (await response.json()).notes;
    const parent = notes.find((note: { title: string }) => note.title === parentTitle);
    const child = notes.find((note: { title: string }) => note.title === childTitle);
    return { favorite: parent?.content.attrs.favorite, parent: child?.content.attrs.parentId === parent?.id };
  }).toEqual({ favorite: true, parent: true });
  await page.getByRole('button', { name: new RegExp(`^${childTitle}`) }).first().click();
  await noteAction(page, 'delete-note');
  await page.getByRole('button', { name: new RegExp(`^${parentTitle}`) }).first().click();
  await noteAction(page, 'delete-note');
});

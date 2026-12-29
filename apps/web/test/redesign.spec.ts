import { expect, type Page, type TestInfo } from '@playwright/test';
import { isolated as base } from './isolated';
import { randomUUID } from 'node:crypto';
import { addDays, dailyNoteId, quickCaptureNode } from '../../../packages/app/src/daily';
import { editFirstLine, noteAction, noteEditor, openNotes, expectSettledMobilePage, setAppTheme, expectAppTheme } from './editor-helpers';
import { setBrowserDate } from './browser-date';

const test = base.extend<{ navigationNote: { id: string; title: string } }>({
  navigationNote: async ({ page }, use, info) => {
    const note = { id: randomUUID(), title: `Навигация ${info.project.name} ${randomUUID().slice(0, 6)}` };
    const now = new Date().toISOString();
    expect((await page.request.put(`/api/v2/notes/${note.id}`, { data: {
      baseRevision: 0,
      note: {
        ...note, preview: '', createdAt: now, updatedAt: now, revision: 0, deletedAt: null,
        content: { type: 'doc', attrs: { editorVersion: 2 }, content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: note.title }] },
          { type: 'paragraph' },
        ] },
      },
    } })).ok()).toBe(true);
    await use(note);
  },
});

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
  await expect(page.getByTestId('nav-profile')).toBeInViewport({ ratio: 1 });
  await capture(page, info, 'profile-pull-revealed');
}

test('daily notes share tasks, body and quick captures; calendar and hidden profile stay usable', async ({ page }, info) => {
  const day = info.project.name === 'iphone' ? '2030-06-15' : '2030-05-15';
  const date = new Date(`${day}T12:00:00`);
  await setBrowserDate(page, date);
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
  const mobile = await page.getByTestId('nav-bar').count() > 0;
  if (mobile) {
    await expect(page.getByRole('tab', { name: 'Профиль', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('nav-profile')).not.toBeInViewport();
    // Hidden controls must not intercept keyboard navigation.
    await page.getByTestId('nav-search').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('nav-profile')).not.toBeFocused();
  }
  if (mobile) {
    const lastVisible = addDays(day, 3);
    await page.getByTestId(`date-${lastVisible}`).focus();
    // Phone rows use hold or Shift+F10. No extra tab stops between them.
    await expect(page.getByTestId(/^actions-task-/)).toHaveCount(0);
    // Check every stop from the last visible date to the document link.
    for (const target of [
      page.getByTestId(`add-task-${day}`),
      page.getByTestId(`add-meeting-${day}`),
      page.getByRole('checkbox', { name: 'Собрать идеи для главного экрана', exact: true }),
      page.getByTestId(`daily-task-${id}/0.0`),
      page.getByRole('checkbox', { name: 'Разобрать входящие', exact: true }),
      page.getByTestId(`daily-task-${id}/0.1`),
      page.getByTestId(`daily-open-note-${day}`),
    ]) {
      await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
      expect(await target.evaluate(el => !!el.closest('[aria-hidden="true"]'))).toBe(false);
    }
  } else {
    await page.getByTestId('calendar-toggle').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('previous-month')).not.toBeFocused();
    await expect(page.getByTestId('next-month')).not.toBeFocused();
  }
  const composer = page.getByTestId('daily-composer');
  await expect(composer).toBeVisible();
  await expect(page.getByTestId('send-capture')).toBeHidden();
  await expect(page.getByTestId('record-microphone')).toBeVisible();
  await expect(page.getByTestId('capture-options')).toBeEnabled();
  const embeddedFrame = page.getByTestId(`daily-day-${day}`).locator('iframe');
  const bodyEditor = page.getByTestId(`daily-day-${day}`).frameLocator('iframe').getByRole('textbox', { name: 'Текст заметки' });
  await expect(bodyEditor).toContainText('Сегодня хочется меньше переключаться');
  for (const theme of ['light', 'dark'] as const) {
    await setAppTheme(page, theme);
    await capture(page, info, `daily-populated-${theme}`);
  }
  await embeddedFrame.evaluate(frame => frame.setAttribute('data-test-instance', 'same-editor'));
  await bodyEditor.focus();
  await bodyEditor.press('ControlOrMeta+End');
  await page.keyboard.insertText(' И оставить время на прогулку.');
  await expect.poll(async () => {
    const response = await page.request.get('/api/v2/notes');
    return JSON.stringify((await response.json()).notes.find((note: { id: string }) => note.id === id)?.content).includes('И оставить время на прогулку.');
  }, { timeout: 30000 }).toBe(true);
  await expect(embeddedFrame).toHaveAttribute('data-test-instance', 'same-editor');
  await expect(bodyEditor).toBeFocused();
  if (mobile) await expect(composer).toBeHidden();
  else await expect(composer).toBeInViewport({ ratio: 1 });
  await capture(page, info, 'daily-body-editing');
  await (mobile ? page.getByTestId('focus-composer') : composer).click();
  await expect(composer).toBeFocused();
  await page.getByRole('checkbox', { name: 'Собрать идеи для главного экрана' }).check();
  const multilineDraft = Array.from({ length: 8 }, (_, index) => `Строка ${index + 1}: сохранить мысль`).join('\n');
  await composer.fill(multilineDraft);
  await expect.poll(async () => (await composer.boundingBox())!.height).toBeGreaterThan(170);
  const expandedHeight = (await composer.boundingBox())!.height;
  expect(expandedHeight).toBeLessThanOrEqual(mobile ? 242 : 180);
  const box = await composer.boundingBox();
  const expand = await page.getByTestId('expand-draft').boundingBox();
  expect(expand!.x).toBeGreaterThanOrEqual(box!.x + box!.width - 1);
  expect(expand!.y + expand!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
  await capture(page, info, 'daily-composer-multiline');
  await composer.fill('Короткая мысль');
  await expect(composer).toHaveCSS('height', '44px');
  await composer.fill(multilineDraft);
  await expect.poll(async () => (await composer.boundingBox())!.height).toBe(expandedHeight);
  await composer.fill('');
  await expect(composer).toHaveCSS('height', '44px');
  await expect(page.getByTestId('record-microphone')).toBeVisible();
  await capture(page, info, 'daily-composer-cleared');
  await composer.fill('Идея для заметки\nСохранить мысль без переключения экрана.');
  await expect(page.getByTestId('send-capture')).toBeVisible();
  await expect(page.getByTestId('record-microphone')).toBeHidden();
  await capture(page, info, 'daily-composer-typing');
  await page.getByTestId('send-capture').click();
  await expect(composer).toHaveValue('');
  await expect(page.getByText('Идея для заметки', { exact: false }).first()).toBeVisible();
  await expect.poll(async () => {
    const response = await page.request.get('/api/v2/notes');
    const notes = (await response.json()).notes;
    const note = notes.find((value: { id: string }) => value.id === id);
    return note?.content.content.filter((node: { attrs?: { captureId?: string } }) => node.attrs?.captureId).length;
  }, { timeout: 30000 }).toBe(2);
  await page.reload();
  await expect(composer).toBeEditable({ timeout: 45000 });
  await expect(page.getByText('Идея для заметки', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Собрать идеи для главного экрана' })).toBeChecked();
  await composer.fill('Черновик сегодняшней мысли');
  await page.getByTestId('nav-notes').click();
  await page.getByTestId('nav-daily').click();
  await expect(composer).toHaveValue('Черновик сегодняшней мысли');
  await page.getByTestId(mobile ? `date-${addDays(day, -1)}` : 'calendar-previous-day').click();
  await expect(composer).toHaveValue('');
  await composer.fill('Черновик другого дня');
  await page.getByTestId(mobile ? `date-${day}` : 'calendar-today').click();
  await expect(composer).toHaveValue('Черновик сегодняшней мысли');
  await page.getByTestId('calendar-toggle').click();
  await capture(page, info, 'calendar-expanding');
  await expect(page.getByTestId('calendar-panel')).toHaveCSS('height', mobile ? '317px' : '342px');
  await capture(page, info, 'calendar-expanded-dark');
  const month = await page.getByTestId('calendar-month').innerText();
  await page.getByTestId('next-month').click();
  await expect(page.getByTestId('calendar-month')).not.toHaveText(month);
  await page.getByTestId('calendar-today').click();
  await expect(page.getByTestId('calendar-month')).toHaveText(month);
  if (!mobile) {
    await expect(page.getByTestId('calendar-panel')).toHaveCSS('height', '0px');
    await expect(composer).toHaveValue('Черновик сегодняшней мысли');
    await page.getByTestId('calendar-toggle').click();
    await expect(page.getByTestId('calendar-panel')).toHaveCSS('height', '342px');
  }
  await page.getByTestId(`date-${day}`).click();
  if (mobile) await page.getByTestId('calendar-toggle').click();
  await expect(page.getByTestId('calendar-panel')).toHaveCSS('height', mobile ? '48px' : '0px');
  const feed = page.getByTestId('daily-scroll');
  const boundary = page.getByTestId('previous-day');
  // RN Web's host replaces scrollTo with the native {x,y} API. Scroll the
  // actual boundary into view, then verify the real scroll container position.
  await boundary.scrollIntoViewIfNeeded();
  await feed.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(boundary).toBeInViewport();
  await expect.poll(() => feed.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 8)).toBe(true);
  if (info.project.name === 'iphone') {
    // Mobile WebKit has no wheel automation. Exercise the same footer drag
    // handled by touch, including a cancelled pull below the commit threshold.
    const pull = async (distance: number, captureName?: string) => {
      const box = (await boundary.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y); await page.mouse.down();
      await page.mouse.move(x, y - distance, { steps: 12 });
      if (captureName) await capture(page, info, captureName);
      await page.mouse.up();
    };
    await pull(40, 'day-boundary-pull-intermediate');
    await expect(page.getByTestId(`daily-open-note-${addDays(day, -1)}`)).toHaveCount(0);
    await pull(145, 'day-boundary-pull-ready');
  } else {
    // The accessible action continues this data/persistence scenario. Actual
    // wheel input and its cadence are verified in an isolated clock context.
    await capture(page, info, 'day-boundary-accessible-control');
    await boundary.click();
  }
  await expect(page.getByTestId(`daily-open-note-${addDays(day, -1)}`)).toBeInViewport();
  if (mobile) await expect(page.getByTestId(`date-${addDays(day, -1)}`)).toHaveAttribute('aria-pressed', 'true');
  await expect(composer).toHaveValue('Черновик другого дня');
  await expect.poll(() => page.getByTestId(`daily-day-${addDays(day, -1)}`).evaluate(element =>
    Math.abs(element.getBoundingClientRect().top - element.closest('[data-testid="daily-scroll"]')!.getBoundingClientRect().top)
  )).toBeLessThan(20);
  await expect(composer).toHaveValue('Черновик другого дня');
  await capture(page, info, 'day-boundary-previous-day');
  await page.getByTestId('calendar-today').click();
  await page.getByTestId(`daily-open-note-${day}`).click();
  await expect(noteEditor(page)).toContainText('Сохранить мысль без переключения экрана.');
  await expect(noteEditor(page).locator('li[data-checked="true"]')).toHaveCount(2);
  const toolbar = page.frameLocator('iframe[title="Редактор заметки"]:visible').getByRole('toolbar', { name: 'Инструменты редактора' });
  if (mobile) await expect(toolbar).toBeInViewport();
  else await expect(toolbar).toBeHidden();
  await capture(page, info, mobile ? 'daily-full-editor-toolbar' : 'daily-full-editor');
  await page.getByTestId(mobile ? 'back-to-notes' : 'nav-daily').click();
  await expect(composer).toHaveValue('Черновик сегодняшней мысли');
  if (mobile) await revealProfile(page, info);
  await page.getByTestId('nav-profile').click();
  if (mobile) await expectSettledMobilePage(page, 'profile');
  await expect(page.getByTestId('settings-appearance')).toBeInViewport();
  await capture(page, info, 'profile-settings-dark');
  await page.getByTestId('settings-appearance').click();
  await page.getByTestId('light-theme').click();
  await page.getByTestId('settings-back').click();
  await expectAppTheme(page, 'light');
  await capture(page, info, 'profile-settings-light');
});

test('desktop wheel bridge requires continuous effort before adding the previous day', async ({ page, browserName }, info) => {
  test.skip(browserName !== 'chromium' || info.project.name === 'iphone', 'Desktop Chromium supplies real wheel input; phone drag is covered separately.');
  const day = '2034-02-14';
  const previous = addDays(day, -1);
  const id = dailyNoteId(day);
  const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const existing = (await (await page.request.get('/api/v2/notes')).json()).notes.find((note: { id: string }) => note.id === id);
  expect((await page.request.put(`/api/v2/notes/${id}`, { data: {
    note: {
      id, title: 'Проверка дневной прокрутки', preview: '',
      content: { type: 'doc', attrs: { editorVersion: 2, dailyDate: day }, content:
        Array.from({ length: 12 }, (_, index) => paragraph(`${index + 1}. Сохранить мысль и продолжить работу с дневной заметкой.`)),
      },
      createdAt: `${day}T08:00:00.000Z`, updatedAt: `${day}T10:00:00.000Z`, revision: 0, deletedAt: null,
    },
    baseRevision: existing?.revision ?? 0,
  } })).ok()).toBeTruthy();
  // This test has its own fresh browser context. No navigation/motion test
  // inherits these mocked timers or mixes them with the Date-only helper.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install({ time: new Date(`${day}T12:00:00`) });
  await page.clock.resume();
  await page.goto('/doompile');
  await expect(page.getByTestId('daily-composer')).toBeVisible({ timeout: 45000 });
  const frame = page.getByTestId(`daily-day-${day}`).locator('iframe');
  // The host mounts the read-only, empty editor before local and remote hydration.
  const body = frame.contentFrame().getByRole('textbox', { name: 'Текст заметки' });
  await expect(body).toBeEditable({ timeout: 45000 });
  await expect(body).toContainText('12. Сохранить мысль', { timeout: 15000 });
  const feed = page.getByTestId('daily-scroll');
  const boundary = page.getByTestId('previous-day');
  await boundary.scrollIntoViewIfNeeded();
  await feed.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => feed.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 8)).toBe(true);
  const editorBox = (await frame.boundingBox())!;
  const feedBox = (await feed.boundingBox())!;
  const top = Math.max(editorBox.y, feedBox.y), bottom = Math.min(editorBox.y + editorBox.height, feedBox.y + feedBox.height);
  expect(bottom - top).toBeGreaterThan(1);
  await page.mouse.move(editorBox.x + editorBox.width / 2, (top + bottom) / 2);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.mouse.wheel(0, 40);
  await page.clock.runFor(100);
  await expect(page.getByTestId(`daily-open-note-${previous}`)).toHaveCount(0);
  await capture(page, info, 'wheel-gentle-no-day-change');
  await page.clock.runFor(400);
  for (let attempt = 0; attempt < 7; attempt++) {
    await page.mouse.wheel(0, 80);
    await page.clock.runFor(60);
  }
  await page.clock.runFor(400);
  await expect(page.getByTestId(`daily-open-note-${previous}`)).toBeInViewport();
  await expect(page.locator('[data-testid^="daily-day-"]')).toHaveCount(2);
  await capture(page, info, 'wheel-previous-day');
});

test('mobile navigation settles slides, retains drafts and restores pages after search', async ({ page, navigationNote }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await setBrowserDate(page, new Date(info.project.name === 'iphone' ? '2032-04-15T12:00:00' : '2032-03-15T12:00:00'));
  await page.goto('/doompile');
  await expect(page.getByTestId('daily-composer')).toBeVisible({ timeout: 45000 });
  await expectSettledMobilePage(page, 'daily');
  const composer = page.getByTestId('daily-composer');
  await expect(composer).toBeEditable();
  const dailyFrame = page.getByTestId('mobile-page-daily').locator('iframe[title="Заметка дня"]');
  await expect(dailyFrame.contentFrame().locator('.tiptap')).toHaveAttribute('contenteditable', 'true');
  await dailyFrame.evaluate(element => element.setAttribute('data-test-instance', 'retained-daily-editor'));
  await dailyFrame.contentFrame().locator('html').evaluate(element => element.setAttribute('data-test-instance', 'retained-daily-document'));
  const draft = 'Черновик перед поиском и переключением вкладок';
  await composer.fill(draft);
  await page.getByTestId('nav-notes').click();
  await capture(page, info, 'mobile-slide-to-notes');
  await expectSettledMobilePage(page, 'notes');
  await expect(dailyFrame).toHaveAttribute('aria-hidden', 'true');
  await expect(dailyFrame.contentFrame().locator('.tiptap')).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByRole('button', { name: navigationNote.title, exact: true }).first()).toBeVisible();
  const myNotes = page.getByRole('button', { name: 'Мои заметки', exact: true });
  if (await myNotes.getAttribute('aria-expanded') !== 'false') await myNotes.click();
  await expect(myNotes).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('mobile-page-notes').evaluate(element => element.setAttribute('data-test-instance', 'retained-search-page'));
  await page.getByTestId('nav-search').click();
  const input = page.getByTestId('search-input');
  await expect(input).toBeFocused();
  await input.fill('Идея');
  await expect(page.getByTestId('mobile-page-notes')).toHaveAttribute('inert', '');
  await expect.poll(async () => {
    const bar = (await page.getByTestId('nav-bar').boundingBox())!;
    const field = (await input.locator('..').locator('..').boundingBox())!;
    return Math.max(Math.abs(field.x - bar.x - 16), Math.abs(field.width - (bar.width - 32)));
  }).toBeLessThan(1);
  await capture(page, info, 'mobile-search-full-width');
  await page.getByTestId('search-close').click();
  await expectSettledMobilePage(page, 'notes');
  await expect(page.getByTestId('mobile-page-notes')).toHaveAttribute('data-test-instance', 'retained-search-page');
  await expect(myNotes).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('nav-daily').click();
  await expectSettledMobilePage(page, 'daily');
  await expect(composer).toHaveValue(draft);
  await expect(dailyFrame).toHaveAttribute('data-test-instance', 'retained-daily-editor');
  await expect(dailyFrame.contentFrame().locator('html')).toHaveAttribute('data-test-instance', 'retained-daily-document');
  await expect(dailyFrame.contentFrame().locator('.tiptap')).toHaveAttribute('contenteditable', 'true');

  // Aim at the stable outer edges of the two pills. During a resize their
  // centers move, so a forced click can actually hit an adjacent control.
  const notesPill = (await page.getByTestId('nav-notes').boundingBox())!;
  const tasksPill = (await page.getByTestId('nav-tasks').boundingBox())!;
  await page.evaluate(() => {
    const targets: string[] = [];
    const record = (event: PointerEvent) => {
      targets.push((event.target as Element).closest('[role=tab]')?.getAttribute('data-testid') ?? '');
      if (targets.length >= 3) document.removeEventListener('pointerdown', record, true);
    };
    document.addEventListener('pointerdown', record, true);
    (window as Window & { tabPresses?: string[] }).tabPresses = targets;
  });
  const y = notesPill.y + notesPill.height / 2;
  await page.mouse.click(notesPill.x + 20, y);
  await page.mouse.click(tasksPill.x + tasksPill.width - 20, y);
  await page.mouse.click(notesPill.x + 20, y);
  expect(await page.evaluate(() => (window as Window & { tabPresses?: string[] }).tabPresses)).toEqual(['nav-notes', 'nav-tasks', 'nav-notes']);
  await expectSettledMobilePage(page, 'notes');
  await page.getByTestId('nav-daily').click();
  await expectSettledMobilePage(page, 'daily');
  await expect(composer).toHaveValue(draft);
  await revealProfile(page, info);
  await page.getByTestId('nav-daily').click();
  await expect(page.getByTestId('nav-profile')).toBeDisabled();
  await expect(page.getByTestId('nav-profile')).not.toBeInViewport();
  await expect(composer).toHaveValue(draft);
  await revealProfile(page, info);
  await page.getByTestId('nav-profile').click();
  await expectSettledMobilePage(page, 'profile');
  await expect(page.getByTestId('settings-appearance')).toBeVisible();
  await page.getByTestId('nav-notes').click();
  await expectSettledMobilePage(page, 'notes');
  await expect(page.getByTestId('nav-profile')).not.toBeInViewport();
  await expect(myNotes).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('nav-daily').click();
  await expectSettledMobilePage(page, 'daily');
  await expect(composer).toHaveValue(draft);
  await page.setViewportSize({ width: 320, height: 740 });
  await expectSettledMobilePage(page, 'daily');
  for (const theme of ['dark', 'light'] as const) {
    await setAppTheme(page, theme);
    await capture(page, info, `mobile-narrow-${theme}`);
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByTestId('nav-search').click();
  await expect(input).toBeFocused();
  await capture(page, info, 'mobile-narrow-search-reduced-motion');
  await page.keyboard.press('Escape');
  await expectSettledMobilePage(page, 'daily');
  await expect(composer).toHaveValue(draft);
});

test('notes tree creates a child and retains its favorite and parent after reload', async ({ page }, info) => {
  await page.goto('/doompile');
  await openNotes(page);
  const mobile = await page.getByTestId('nav-bar').count() > 0;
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
  await page.getByTestId(mobile ? 'back-to-notes' : 'nav-notes').click();
  await page.reload();
  await openNotes(page);
  await expect(page.getByRole('button', { name: new RegExp(`^${childTitle}`) }).first()).toBeVisible();
  for (const theme of ['light', 'dark'] as const) {
    await setAppTheme(page, theme);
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

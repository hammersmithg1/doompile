import { test as base, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { editorFrame, noteAction, noteEditor, restoreFromTrash } from './editor-helpers';

type DocumentFixture = { id: string; title: string; body: string };
const test = base.extend<{ documents: DocumentFixture[]; documentCount: number }>({
  documentCount: [2, { option: true }],
  documents: async ({ page, documentCount }, use, info) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', error => runtimeErrors.push(error.message));
    await page.request.post('/api/auth/development?fixture=' + randomUUID());
    expect((await (await page.request.get('/api/v2/notes')).json()).notes).toEqual([]);
    const documents = Array.from({ length: documentCount }, (_, index) => ({
      id: randomUUID(),
      title: `Вкладка ${index + 1} ${info.project.name} ${randomUUID().slice(0, 6)}`,
      body: `Исходный текст документа ${index + 1}`,
    }));
    const now = new Date().toISOString();
    for (const document of documents) {
      const response = await page.request.put(`/api/v2/notes/${document.id}`, {
        data: {
          baseRevision: 0,
          note: {
            ...document, preview: '', createdAt: now, updatedAt: now, revision: 0, deletedAt: null,
            content: { type: 'doc', attrs: { editorVersion: 2 }, content: [
              { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: document.title }] },
              { type: 'paragraph', content: [{ type: 'text', text: document.body }] },
            ] },
          },
        },
      });
      expect(response.ok()).toBe(true);
    }
    try {
      await use(documents);
      expect(runtimeErrors).toEqual([]);
    } finally {
      if (info.status !== info.expectedStatus) {
        await page.screenshot({ path: info.outputPath('before-cleanup-failure.png') }).catch(() => {});
      }
      // Remove only this test's synthetic documents after stopping its client.
      await page.goto('about:blank');
      for (const document of documents) {
        const response = await page.request.get(`/api/v2/notes/${document.id}`);
        if (response.status() === 404) continue;
        expect(response.ok()).toBe(true);
        const { note } = await response.json();
        const deleted = await page.request.put(`/api/v2/notes/${document.id}`, {
          data: { baseRevision: note.revision, note: { ...note, deletedAt: new Date().toISOString() } },
        });
        expect(deleted.ok()).toBe(true);
      }
    }
  },
});

test.skip(({ isMobile }) => isMobile, 'The desktop shell has a separate mobile navigation.');

async function openDocument(page: Page, document: DocumentFixture) {
  await page.getByTestId(`note-${document.id}`).click();
  await expect(page.getByTestId(`desktop-tab-${document.id}`)).toHaveAttribute('aria-selected', 'true');
  await expect(noteEditor(page).locator('h1')).toHaveText(document.title);
}

test.describe('many desktop documents', () => {
  test.use({ documentCount: 6 });

  test('the section, current document and create stay reachable when tabs overflow', async ({ page, documents }, info) => {
    await page.setViewportSize({ width: 1024, height: 720 });
    await page.goto('/doompile');
    for (const document of documents) await openDocument(page, document);
    const allTabs = page.getByTestId('desktop-all-tabs');
    const active = page.locator('[data-testid^="desktop-tab-"][aria-selected="true"]');
    const first = documents[0];
    const last = documents.at(-1)!;
    const expectStrip = async (id: string) => {
      await expect(active).toHaveAttribute('data-testid', `desktop-tab-${id}`);
      for (const control of ['desktop-section-tab', `desktop-tab-${id}`, `desktop-close-tab-${id}`, 'desktop-new-tab']) {
        await expect(page.getByTestId(control)).toBeInViewport({ ratio: 1 });
      }
    };
    await expectStrip(last.id);
    await expect(allTabs).toBeVisible();
    await allTabs.click();
    await expect(page.locator('[data-testid^="desktop-switch-"]')).toHaveCount(documents.length);
    const button = (await allTabs.boundingBox())!;
    const menu = page.getByRole('dialog', { name: /Все вкладки/ });
    await expect(menu.locator('..')).toHaveCSS('opacity', '1');
    // The trigger can sit on a half-pixel while the popover snaps to the CSS pixel grid.
    await expect.poll(async () => Math.abs((await menu.boundingBox())!.y - button.y - button.height - 4))
      .toBeLessThanOrEqual(1);
    await expect.poll(async () => {
      const box = (await menu.boundingBox())!;
      return Math.abs(box.x + box.width - button.x - button.width);
    }).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath('desktop-all-tabs.png') });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(`desktop-switch-${first.id}`)).toBeHidden();
    await expectStrip(last.id);
    await allTabs.click();
    await page.getByTestId(`desktop-switch-${first.id}`).click();
    await expectStrip(first.id);
    await expect(noteEditor(page).locator('p').first()).toHaveText(first.body);
    await page.setViewportSize({ width: 900, height: 660 });
    await expectStrip(first.id);
    await page.getByTestId(`desktop-close-tab-${first.id}`).click();
    await expectStrip(documents[1].id);
    await page.setViewportSize({ width: 1560, height: 900 });
    await expect(allTabs).toBeHidden();
    await expect(page.locator('[data-testid^="desktop-tab-"]')).toHaveCount(documents.length - 1);
    await expectStrip(documents[1].id);
    await page.getByTestId('desktop-section-tab').click();
    await expect(page.getByTestId('daily-composer')).toBeVisible();
  });
});

async function replaceBody(page: Page, text: string) {
  const editor = noteEditor(page);
  await editor.focus();
  await editor.locator('p').first().evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await page.keyboard.insertText(text);
  await expect(editor.locator('p').first()).toHaveText(text);
}

async function savedBody(page: Page, document: DocumentFixture, text: string) {
  // A current sync may still be archiving the other tab before the next
  // background pass sends this note. Keep the exact server-content assertion.
  await expect.poll(async () => {
    const response = await page.request.get(`/api/v2/notes/${document.id}`);
    if (!response.ok()) return '';
    const { note } = await response.json();
    return note.content.content.find((node: { type: string }) => node.type === 'paragraph')?.content?.map((node: { text?: string }) => node.text ?? '').join('') ?? '';
  }, { timeout: 20000 }).toBe(text);
}

test('desktop tabs keep independent documents, undo and durable content when closed and reopened', async ({ page, documents }, info) => {
  await page.goto('/doompile');
  await expect(page.getByTestId('desktop-shell')).toBeVisible();
  await openDocument(page, documents[0]);
  const firstFrame = page.locator(`iframe[data-note-id="${documents[0].id}"]`);
  const originalHTML = await firstFrame.getAttribute('srcdoc');
  await replaceBody(page, 'Первое независимое изменение');
  await savedBody(page, documents[0], 'Первое независимое изменение');
  await openDocument(page, documents[1]);
  await replaceBody(page, 'Второе независимое изменение');
  await savedBody(page, documents[1], 'Второе независимое изменение');
  await expect(firstFrame).toHaveAttribute('aria-hidden', 'true');
  await expect(firstFrame.contentFrame().locator('html')).toHaveAttribute('data-active', 'false');

  await page.getByTestId(`desktop-tab-${documents[0].id}`).click();
  await expect(noteEditor(page).locator('p').first()).toHaveText('Первое независимое изменение');
  await expect(firstFrame).toHaveAttribute('srcdoc', originalHTML!);
  await expect(noteEditor(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(noteEditor(page).locator('p').first()).toHaveText(documents[0].body);
  await savedBody(page, documents[0], documents[0].body);
  await page.getByTestId(`desktop-tab-${documents[1].id}`).click();
  await expect(noteEditor(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(noteEditor(page).locator('p').first()).toHaveText(documents[1].body);
  await savedBody(page, documents[1], documents[1].body);
  await page.screenshot({ path: info.outputPath('desktop-independent-tabs.png') });

  await page.getByTestId(`desktop-close-tab-${documents[1].id}`).click();
  await expect(page.getByTestId(`desktop-tab-${documents[1].id}`)).toHaveCount(0);
  await expect(page.getByTestId(`desktop-tab-${documents[0].id}`)).toHaveAttribute('aria-selected', 'true');
  await openDocument(page, documents[1]);
  await expect(noteEditor(page).locator('p').first()).toHaveText(documents[1].body);
  await expect(page.locator('iframe[title="Редактор заметки"]:visible')).toHaveCount(1);
  await page.reload();
  await openDocument(page, documents[0]);
  await expect(noteEditor(page).locator('p').first()).toHaveText(documents[0].body);
  await openDocument(page, documents[1]);
  await expect(noteEditor(page).locator('p').first()).toHaveText(documents[1].body);
});

test('desktop sidebar, search and settings preserve the document; history and deletion remain available', async ({ page, documents }, info) => {
  await page.goto('/doompile');
  await openDocument(page, documents[0]);
  await replaceBody(page, 'Сохранённый текст для истории');
  await savedBody(page, documents[0], 'Сохранённый текст для истории');

  const resizer = page.getByTestId('desktop-sidebar-resizer');
  const originalWidth = Number(await resizer.getAttribute('aria-valuenow'));
  const dragSidebar = async (distance: number) => {
    const box = (await resizer.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) {
      await page.mouse.move(box.x + box.width / 2 + distance * step / 6, box.y + box.height / 2);
      await page.waitForTimeout(40);
    }
    await page.mouse.up();
  };
  await dragSidebar(42);
  await expect(resizer).toHaveAttribute('aria-valuenow', String(originalWidth + 42));
  await resizer.focus();
  await resizer.press('Home');
  await expect(resizer).toHaveAttribute('aria-valuenow', '224');
  await dragSidebar(60);
  await expect(resizer).toHaveAttribute('aria-valuenow', '284');
  await resizer.focus();
  await resizer.press('End');
  await expect(resizer).toHaveAttribute('aria-valuenow', '360');
  await page.getByTestId('desktop-toggle-sidebar').click();
  await expect(resizer).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('desktop-sidebar-collapsed.png') });

  await page.getByTestId('desktop-open-search').click();
  const search = page.getByTestId('desktop-search-input');
  await expect(search).toBeFocused();
  await search.fill('Сохранённый запрос');
  await expect(page.getByTestId('desktop-search-panel')).toBeVisible();
  await expect(page.getByTestId('desktop-section-title')).toHaveText('Поиск');
  await expect(page.getByTestId(`desktop-tab-${documents[0].id}`)).toHaveAttribute('aria-selected', 'false');
  await expect(page.locator(`iframe[data-note-id="${documents[0].id}"]`).contentFrame().locator('html')).toHaveAttribute('data-active', 'false');
  await page.screenshot({ path: info.outputPath('desktop-search.png') });
  await page.getByTestId('desktop-close-search').click();
  await expect(page.getByTestId('desktop-search-panel')).toHaveCount(0);
  await expect(noteEditor(page).locator('p').first()).toHaveText('Сохранённый текст для истории');
  await expect(resizer).toHaveCount(0);
  await expect(page.getByTestId('nav-profile')).toBeInViewport();
  await expect(page.getByTestId('nav-tasks')).toBeInViewport();
  await expect(page.getByTestId('desktop-note-tree')).toHaveCount(0);
  await expect(page.getByTestId('desktop-open-search')).toBeVisible();
  await page.getByTestId('desktop-toggle-sidebar').click();
  await expect(resizer).toHaveAttribute('aria-valuenow', '360');
  await page.getByTestId('nav-profile').click();
  await expect(page.getByTestId('settings-page').getByRole('heading', { name: 'Настройки', exact: true })).toBeVisible();
  await expect(page.getByTestId(`desktop-tab-${documents[0].id}`)).toBeVisible();
  await page.screenshot({ path: info.outputPath('desktop-settings.png') });
  await page.getByTestId(`desktop-tab-${documents[0].id}`).click();
  await expect(noteEditor(page).locator('p').first()).toHaveText('Сохранённый текст для истории');

  await noteAction(page, 'note-history');
  await expect(page.getByTestId('note-history-panel')).toBeVisible();
  await expect(page.getByTestId('history-current')).toBeVisible();
  await page.screenshot({ path: info.outputPath('desktop-history.png') });
  // Cancelling search keeps the current view. An explicit hit on the
  // very same document must return to the editable version, even though
  // the selected document ID does not change.
  await search.fill(documents[0].title);
  const result = page.getByTestId('result-' + documents[0].id);
  await expect(result).toBeVisible();
  await search.press('Escape');
  await expect(page.getByTestId('note-history-panel')).toBeVisible();
  await search.fill(documents[0].title);
  await result.click();
  await expect(page.getByTestId('note-history-panel')).toHaveCount(0);
  await expect(noteEditor(page)).toBeEditable();
  await expect(noteEditor(page).locator('p').first()).toHaveText('Сохранённый текст для истории');
  await noteAction(page, 'note-history');
  await page.getByTestId('history-close').click();
  await expect(editorFrame(page).getByRole('textbox', { name: 'Текст заметки' }).locator('p').first()).toHaveText('Сохранённый текст для истории');
  await noteAction(page, 'delete-note');
  await expect(page.getByTestId(`desktop-tab-${documents[0].id}`)).toHaveCount(0);
  await expect(page.getByTestId(`note-${documents[0].id}`)).toHaveCount(0);
  await restoreFromTrash(page, documents[0].title);
  await openDocument(page, documents[0]);
  await expect(noteEditor(page).locator('p').first()).toHaveText('Сохранённый текст для истории');
  await savedBody(page, documents[0], 'Сохранённый текст для истории');
});

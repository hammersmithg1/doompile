import { test, expect, type Page } from '@playwright/test';
import { openNotes, editFirstLine, noteEditor } from './editor-helpers';

const localStatus = 'Сохранено на устройстве · ожидает отправки';
async function openNotebook(page: Page) {
  await page.goto('/doompile'); await openNotes(page);
  await expect(page.getByTestId('doompile-app')).toBeVisible();
}
async function waitForOfflineShell(page: Page) {
  // Application visibility precedes service-worker installation and its asset
  // seeding. Only disconnect after this tab can reload its complete shell.
  await expect.poll(() => page.evaluate(async () => {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return false;
    const cache = await caches.open('doompile-v2.2-notebook-shell');
    const assets = performance.getEntriesByType('resource').map(entry => entry.name).filter(url => new URL(url).pathname.startsWith('/_next/static/'));
    return Boolean(await cache.match('/doompile')) && assets.length > 0 && (await Promise.all(assets.map(url => cache.match(url)))).every(Boolean);
  }), { timeout: 30000 }).toBe(true);
}
async function editTitle(page: Page, title: string, keepSelection = true) {
  await editFirstLine(page, title);
  if (keepSelection) await expect(noteEditor(page).locator('h1').first()).toHaveText(title);
  await expect(page.getByTestId('save-status').first()).toHaveAttribute('aria-label', localStatus);
}
async function eraseFixtures(page: Page, prefix: string) {
  const response = await page.request.get('/api/v2/notes');
  if (!response.ok()) return;
  for (const note of (await response.json()).notes) {
    if (!note.deletedAt && note.title.startsWith(prefix)) {
      await page.request.put(`/api/v2/notes/${note.id}`, { data: { note: { ...note, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, baseRevision: note.revision } });
    }
  }
}

test('two offline tabs retain independent drafts through reload and reconnection', async ({ page, context }, info) => {
  const prefix = `Две вкладки ${info.project.name} ${Date.now()}`;
  const titleA = `${prefix} A`, titleB = `${prefix} B`;
  await page.request.post('/api/auth/development');
  const other = await context.newPage();
  await Promise.all([openNotebook(page), openNotebook(other)]);
  try {
    await Promise.all([waitForOfflineShell(page), waitForOfflineShell(other)]);
    await context.setOffline(true);
    await page.getByTestId('create-note').click();
    await editTitle(page, titleA);
    await other.getByTestId('create-note').click();
    await editTitle(other, titleB);
    await Promise.all([page.reload(), other.reload()]);
    for (const tab of [page, other]) {
      await expect(tab.getByTestId('doompile-app')).toBeVisible(); await openNotes(tab);
      await expect(tab.getByRole('button', { name: new RegExp(`^${titleA}`) }).first()).toBeVisible();
      await expect(tab.getByRole('button', { name: new RegExp(`^${titleB}`) }).first()).toBeVisible();
    }
    await context.setOffline(false);
    await expect.poll(async () => {
      const response = await page.request.get('/api/v2/notes');
      if (!response.ok()) return [];
      return (await response.json()).notes.filter((note: { title: string; deletedAt: string | null }) => !note.deletedAt && note.title.startsWith(prefix)).map((note: { title: string }) => note.title).sort();
    }).toEqual([titleA, titleB]);
  } finally {
    await context.setOffline(false);
    await other.close();
    await eraseFixtures(page, prefix);
  }
});

test('offline edits from stale tabs use one note and retain the earlier title in history', async ({ page, context }, info) => {
  // Background tabs can pause notifications. Keep each tab's last-read baseline
  // stale while exercising the real shared IndexedDB write transactions.
  await context.addInitScript(() => { if ('BroadcastChannel' in globalThis) BroadcastChannel.prototype.postMessage = () => {}; });
  const prefix = `Варианты ${info.project.name} ${Date.now()}`;
  const titleA = `${prefix} A`, titleB = `${prefix} B`;
  await page.request.post('/api/auth/development');
  const now = new Date().toISOString();
  const note = { id: crypto.randomUUID(), title: prefix, content: { type: 'doc', content: [{ type: 'paragraph' }] }, preview: '', createdAt: now, updatedAt: now, revision: 0, deletedAt: null };
  const created = await page.request.put(`/api/v2/notes/${note.id}`, { data: { note, baseRevision: 0 } });
  expect(created.ok()).toBeTruthy();
  const other = await context.newPage();
  await Promise.all([openNotebook(page), openNotebook(other)]);
  await Promise.all([page.getByRole('button', { name: new RegExp(`^${prefix}`) }).first().click(), other.getByRole('button', { name: new RegExp(`^${prefix}`) }).first().click()]);
  try {
    await Promise.all([waitForOfflineShell(page), waitForOfflineShell(other)]);
    await context.setOffline(true);
    await editTitle(page, titleA);
    await editTitle(other, titleB, false);
    const capture = info.outputPath('concurrent-offline-merged.png');
    await other.screenshot({ path: capture });
    await info.attach('concurrent-offline-merged', { path: capture, contentType: 'image/png' });
    await Promise.all([page.reload(), other.reload()]);
    for (const tab of [page, other]) {
      await expect(tab.getByTestId('doompile-app')).toBeVisible(); await openNotes(tab);
      await expect(tab.getByRole('button', { name: new RegExp(`^${titleB}`) }).first()).toBeVisible();
      await expect(tab.getByRole('button', { name: new RegExp(`^${titleA}`) })).toHaveCount(0);
      await expect(tab.getByTestId(`note-${note.id}`).first()).toBeVisible();
    }
    await context.setOffline(false);
    await expect.poll(async () => {
      const response = await page.request.get('/api/v2/notes');
      if (!response.ok()) return false;
      const notes = (await response.json()).notes.filter((value: { title: string; deletedAt: string | null }) => !value.deletedAt && value.title.startsWith(prefix));
      return notes.map((value: { title: string }) => value.title);
    }).toEqual([titleB]);
    await expect.poll(async () => {
      const response = await page.request.get(`/api/v2/notes/${note.id}/history`);
      if (!response.ok()) return false;
      const versions = (await response.json()).versions;
      return versions.some((value: { title: string }) => value.title === titleA) && versions.some((value: { title: string }) => value.title === titleB);
    }).toBe(true);
  } finally {
    await context.setOffline(false);
    await other.close();
    await eraseFixtures(page, prefix);
  }
});

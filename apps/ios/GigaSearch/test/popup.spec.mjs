import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const resources = new URL('../Resources/', import.meta.url);
const popupURL = 'https://giga-search-popup.test/popup.html';

async function prepare(page) {
  const state = { rulesets: ['giga_search'], failRead: false, failWrite: false, writes: [] };
  await page.route('https://giga-search-popup.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const contentType = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'image/png';
    await route.fulfill({ contentType, body: await readFile(new URL(path, resources)) });
  });
  await page.exposeFunction('__gigaReadRulesets', () => {
    if (state.failRead) throw new Error('test read failure');
    return state.rulesets;
  });
  await page.exposeFunction('__gigaUpdateRulesets', change => {
    if (state.failWrite) throw new Error('test write failure');
    state.writes.push(change);
    state.rulesets = state.rulesets.filter(id => !change.disableRulesetIds.includes(id));
    for (const id of change.enableRulesetIds) if (!state.rulesets.includes(id)) state.rulesets.push(id);
  });
  await page.addInitScript(() => {
    globalThis.browser = {
      declarativeNetRequest: {
        getEnabledRulesets: () => globalThis.__gigaReadRulesets(),
        updateEnabledRulesets: change => globalThis.__gigaUpdateRulesets(change),
      },
    };
  });
  return state;
}

test('popup persists the search toggle and explains the required Safari permissions', async ({ page }, testInfo) => {
  const state = await prepare(page);
  await page.goto(popupURL);
  const toggle = page.getByRole('switch', { name: 'Перенаправлять поиск' });
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('status')).toContainText('Включено для сайтов');
  await expect(page.getByRole('heading', { name: 'Как включить' })).toBeVisible();
  await expect(page.locator('ol')).toContainText('Всегда разрешать');
  await expect(page.getByRole('link', { name: 'Открыть giga.chat' })).toHaveAttribute('href', 'https://giga.chat/');

  await toggle.uncheck();
  await expect(page.getByRole('status')).toContainText('Выключено');
  expect(state.rulesets).toEqual([]);
  expect(state.writes).toEqual([{ enableRulesetIds: [], disableRulesetIds: ['giga_search'] }]);
  await page.reload();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-disabled.png') });

  await toggle.check();
  await expect(page.getByRole('status')).toContainText('Включено для сайтов');
  await page.reload();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  expect(state.rulesets).toEqual(['giga_search']);
});

test('popup preserves the prior setting if saving fails and handles unavailable settings', async ({ page }, testInfo) => {
  const state = await prepare(page);
  await page.goto(popupURL);
  const toggle = page.getByRole('switch', { name: 'Перенаправлять поиск' });
  await expect(toggle).toBeEnabled();
  state.failWrite = true;
  // The rejected save immediately restores the checked state, so use a click
  // without Playwright's postcondition that uncheck() must remain unchecked.
  await toggle.click();
  await expect(page.getByRole('status')).toContainText('Не удалось сохранить');
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  expect(state.rulesets).toEqual(['giga_search']);
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-save-error.png') });

  state.failRead = true;
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Не удалось прочитать');
  await expect(toggle).toBeDisabled();
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-read-error.png') });
});

test('popup fits narrow iPhone widths in both system themes', async ({ page }, testInfo) => {
  await prepare(page);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(popupURL);
    await expect(page.getByRole('switch')).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const labelBounds = await page.locator('.control').boundingBox();
    expect(labelBounds.height).toBeGreaterThanOrEqual(44);
    await page.locator('main').screenshot({ path: testInfo.outputPath(`popup-${theme}-320.png`) });
  }
});

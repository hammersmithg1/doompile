import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const resources = new URL('../Resources/', import.meta.url);
const popupURL = 'https://giga-search-popup.test/popup.html';

async function prepare(page) {
  const state = { provider: 'giga', unavailable: false };
  await page.route('https://giga-search-popup.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const contentType = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css'
      : /\.m?js$/.test(path) ? 'text/javascript' : 'image/png';
    await route.fulfill({ contentType, body: await readFile(new URL(path, resources)) });
  });
  await page.exposeFunction('__agenticSettings', () => state);
  await page.addInitScript(() => {
    globalThis.browser = { runtime: { sendMessage: () => globalThis.__agenticSettings() } };
  });
  return state;
}

test('popup reads the app selection and links to the one source of settings', async ({ page }) => {
  const state = await prepare(page);
  await page.goto(popupURL);
  await expect(page.locator('#provider')).toHaveText('ГигаЧат');
  await expect(page.getByRole('status')).toContainText('Выбрано в Doompile');
  await expect(page.getByRole('link', { name: 'Настроить в Doompile' })).toHaveAttribute('href', 'doompile://settings/agentic-search');
  await expect(page.getByRole('heading', { name: 'Разрешение Safari' })).toBeVisible();
  await expect(page.locator('section')).toContainText('ко всем сайтам один раз');
  await expect(page.getByRole('switch')).toHaveCount(0);
  state.provider = 'system';
  await page.reload();
  await expect(page.locator('#provider')).toHaveText('Поиск Safari');
  await expect(page.getByRole('status')).toContainText('обычный поиск');
});

test('popup explains unavailable settings without maintaining another selection', async ({ page }, testInfo) => {
  const state = await prepare(page);
  state.unavailable = true;
  await page.goto(popupURL);
  await expect(page.getByRole('status')).toContainText('Не удалось прочитать');
  await expect(page.locator('#provider')).toHaveText('—');
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-read-error.png') });
});

test('popup fits narrow iPhone widths in both system themes', async ({ page }, testInfo) => {
  await prepare(page);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(popupURL);
    await expect(page.locator('#provider')).toHaveText('ГигаЧат');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await page.locator('main').screenshot({ path: testInfo.outputPath(`popup-${theme}-320.png`) });
  }
});

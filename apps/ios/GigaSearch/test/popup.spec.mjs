import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const resources = new URL('../Resources/', import.meta.url);
const popupURL = 'https://giga-search-popup.test/popup.html';

async function prepare(page) {
  const state = { provider: 'giga', unavailable: false, granted: false, grantResult: true };
  await page.route('https://giga-search-popup.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const contentType = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css'
      : /\.m?js$/.test(path) ? 'text/javascript' : 'image/png';
    await route.fulfill({ contentType, body: await readFile(new URL(path, resources)) });
  });
  await page.exposeFunction('__agenticSettings', () => state);
  await page.exposeFunction('__agenticPermission', () => state.granted);
  await page.exposeFunction('__agenticGrant', () => {
    state.granted = state.grantResult;
    return state.granted;
  });
  await page.addInitScript(() => {
    globalThis.__agenticMessages = [];
    globalThis.browser = {
      runtime: { sendMessage: message => {
        globalThis.__agenticMessages.push(message);
        return globalThis.__agenticSettings();
      } },
      permissions: {
        contains: () => globalThis.__agenticPermission(),
        request: options => {
          globalThis.__permissionRequestArgs = options;
          globalThis.__requestHadActivation = navigator.userActivation.isActive;
          return globalThis.__agenticGrant();
        },
      },
    };
  });
  return state;
}

test('popup reads the app selection and links to the one source of settings', async ({ page }) => {
  const state = await prepare(page);
  await page.goto(popupURL);
  await expect(page.locator('#provider')).toHaveText('ГигаЧат');
  await expect(page.locator('#status')).toContainText('Выбрано в Doompile');
  await expect(page.getByRole('link', { name: 'Настроить в Doompile' })).toHaveAttribute('href', 'doompile://settings/agentic-search');
  await expect(page.getByRole('heading', { name: 'Разрешение Safari' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true })).toBeVisible();
  await expect(page.getByRole('switch')).toHaveCount(0);
  state.provider = 'system';
  await page.reload();
  await expect(page.locator('#provider')).toHaveText('Поиск Safari');
  await expect(page.locator('#status')).toContainText('обычный поиск');
});

test('one click requests global access with the live user gesture', async ({ page }, testInfo) => {
  await prepare(page);
  await page.goto(popupURL);
  await page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Общий доступ разрешён', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => globalThis.__permissionRequestArgs)).toEqual({ origins: ['<all_urls>'] });
  expect(await page.evaluate(() => globalThis.__requestHadActivation)).toBe(true);
  expect(await page.evaluate(() => globalThis.__agenticMessages.filter(message => message.type === 'permissionsGranted')))
    .toEqual([{ type: 'permissionsGranted' }]);
  await expect(page.locator('#permission-status')).toHaveText('Общее разрешение выдано.');
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-global-access-granted.png') });
});

test('declining global access leaves the single request available', async ({ page }) => {
  const state = await prepare(page);
  state.grantResult = false;
  await page.goto(popupURL);
  await page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true })).toBeEnabled();
  await expect(page.locator('#permission-status')).toContainText('Разрешение не выдано');
});

test('popup explains unavailable settings without maintaining another selection', async ({ page }, testInfo) => {
  const state = await prepare(page);
  state.unavailable = true;
  await page.goto(popupURL);
  await expect(page.locator('#status')).toContainText('Не удалось прочитать');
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

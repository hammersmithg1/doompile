import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const resources = new URL('../Resources/', import.meta.url);
const popupURL = 'https://giga-search-popup.test/popup.html';

async function prepare(page, { selection, permission, list } = {}) {
  const state = { provider: 'giga', unavailable: false, granted: false, grantResult: true,
    requests: 0, selectionReads: 0, permissionReads: 0, listReads: 0 };
  await page.route('https://giga-search-popup.test/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const contentType = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css'
      : /\.m?js$/.test(path) ? 'text/javascript' : 'image/png';
    await route.fulfill({ contentType, body: await readFile(new URL(path, resources)) });
  });
  await page.exposeFunction('__agenticSettings', () => {
    state.selectionReads++;
    return selection ? selection(state.selectionReads) : state;
  });
  await page.exposeFunction('__agenticPermission', () => {
    state.permissionReads++;
    return permission ? permission(state.permissionReads) : state.granted;
  });
  await page.exposeFunction('__agenticPermissions', () => {
    state.listReads++;
    return list ? list(state.listReads) : { origins: [] };
  });
  await page.exposeFunction('__agenticGrant', () => {
    state.requests++;
    state.granted = state.grantResult;
    return state.granted;
  });
  await page.addInitScript(() => {
    globalThis.__agenticMessages = [];
    globalThis.__settingsReplies = 0;
    globalThis.__accessReplies = 0;
    globalThis.__listReplies = 0;
    globalThis.browser = {
      runtime: { sendMessage: message => {
        globalThis.__agenticMessages.push(message);
        if (message.type !== 'getSettings') return Promise.resolve({});
        return globalThis.__agenticSettings().finally(() => { globalThis.__settingsReplies++; });
      } },
      permissions: {
        contains: () => globalThis.__agenticPermission().finally(() => { globalThis.__accessReplies++; }),
        getAll: () => globalThis.__agenticPermissions().finally(() => { globalThis.__listReplies++; }),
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
  await expect(page.locator('#status')).toHaveText('Выбрано в Doompile.');
  await expect(page.getByRole('link', { name: 'Настроить в Doompile' })).toHaveAttribute('href', 'doompile://settings/agentic-search');
  await expect(page.getByRole('heading', { name: 'Разрешение Safari' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true })).toBeVisible();
  await expect(page.getByRole('switch')).toHaveCount(0);
  state.provider = 'system';
  await page.reload();
  await expect(page.locator('#provider')).toHaveText('Поиск Safari');
  await expect(page.locator('#status')).toContainText('обычный поиск');
});

test('popup recognizes only explicit all-site grants listed by Safari', async ({ page }, testInfo) => {
  let origins = ['*://*/*'];
  const state = await prepare(page, { permission: () => false, list: () => ({ origins }) });
  for (const pattern of ['*://*/*', '<all_urls>']) {
    origins = [pattern];
    await page.goto(popupURL);
    await expect(page.getByRole('button', { name: 'Общий доступ разрешён' })).toBeDisabled();
    await expect(page.locator('#permission-status')).toHaveText('Общее разрешение выдано.');
    await expect(page.locator('#status')).toHaveText('Выбрано в Doompile.');
    expect(await page.evaluate(() => globalThis.__agenticMessages)).toEqual([{ type: 'getSettings' }]);
  }
  expect([state.listReads, state.requests]).toEqual([2, 0]);
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-all-sites.png') });
  origins = ['https://giga.chat/*', 'https://www.google.com/*', '*://*.example.org/*', 'https://*/*', '*://*/path/*'];
  await page.goto(popupURL);
  await expect(page.getByRole('button', { name: 'Разрешить для всех сайтов' })).toBeEnabled();
  await page.waitForFunction(() => globalThis.__listReplies === 2);
  await expect(page.locator('#permission-status')).not.toHaveText('Общее разрешение выдано.');
  expect([state.listReads, state.requests]).toEqual([4, 0]);
});

test('popup checks an unavailable list again without requesting any grant', async ({ page }) => {
  const state = await prepare(page, { permission: () => false, list: call => {
    if (call === 1) throw new Error('not available');
    return call === 2 ? {} : { origins: ['*://*/*'] };
  } });
  await page.goto(popupURL);
  await expect(page.getByRole('button', { name: 'Проверить доступ' })).toBeEnabled();
  await page.getByRole('button', { name: 'Проверить доступ' }).click();
  await expect(page.getByRole('button', { name: 'Общий доступ разрешён' })).toBeDisabled();
  expect([state.listReads, state.requests]).toEqual([3, 0]);
});

for (const grant of [false, true]) {
  test(`popup ignores a late all-site list after a manual choice (${grant})`, async ({ page }) => {
    const pending = Promise.withResolvers();
    const state = await prepare(page, { permission: () => false, list: call => call === 1 ? { origins: [] } : pending.promise });
    state.grantResult = grant;
    try {
      await page.goto(popupURL);
      await expect.poll(() => state.listReads).toBe(2);
      await page.getByRole('button', { name: 'Разрешить для всех сайтов' }).click();
      const status = page.locator('#permission-status');
      const expected = grant ? 'Общее разрешение выдано.' : 'Разрешение не выдано';
      await expect(status).toContainText(expected);
      pending.resolve({ origins: grant ? [] : ['*://*/*'] });
      await page.waitForFunction(() => globalThis.__listReplies === 2);
      await expect(status).toContainText(expected);
      expect([state.listReads, state.requests]).toEqual([2, 1]);
      expect(await page.evaluate(() => globalThis.__agenticMessages.filter(m => m.type === 'permissionsGranted').length))
        .toBe(grant ? 1 : 0);
    } finally { pending.resolve({ origins: [] }); }
  });
}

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

test('popup recovers selection and permission independently after a cold read', async ({ page }) => {
  const state = await prepare(page, {
    selection: call => call === 1 ? { unavailable: true, provider: 'system' } : { provider: 'giga' },
    permission: call => { if (call === 1) throw new Error('not ready'); return true; },
  });
  await page.goto(popupURL);
  await expect(page.locator('#provider')).toHaveText('ГигаЧат');
  await expect(page.locator('#all-sites')).toHaveText('Общий доступ разрешён');
  await expect(page.locator('#all-sites')).toBeDisabled();
  expect([state.selectionReads, state.permissionReads, state.requests]).toEqual([2, 2, 0]);
  expect(await page.evaluate(() => globalThis.__agenticMessages))
    .toEqual([{ type: 'getSettings' }, { type: 'getSettings' }]);
});

test('popup keeps an empty reply and unknown access separate from explicit choices', async ({ page }, testInfo) => {
  const state = await prepare(page, {
    selection: () => undefined,
    permission: call => { if (call <= 2) throw new Error('unknown'); return false; },
  });
  await page.goto(popupURL);
  await expect(page.locator('#provider')).toHaveText('—');
  await expect(page.locator('#status')).toContainText('Не удалось прочитать');
  await expect(page.locator('#permission-status')).toContainText('Не удалось проверить');
  const button = page.getByRole('button', { name: 'Проверить доступ', exact: true });
  await expect(button).toBeEnabled();
  expect([state.selectionReads, state.permissionReads, state.requests]).toEqual([2, 2, 0]);
  await page.locator('main').screenshot({ path: testInfo.outputPath('popup-read-unavailable.png') });
  await button.click();
  const allow = page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true });
  await expect(allow).toBeEnabled();
  expect(state.requests).toBe(0);
  await allow.click();
  await expect(page.locator('#all-sites')).toHaveText('Общий доступ разрешён');
  expect(state.requests).toBe(1);
  expect(await page.evaluate(() => globalThis.__requestHadActivation)).toBe(true);
});

test('popup ignores an expired settings reply and a permission read after a click', async ({ page }) => {
  const lateProvider = Promise.withResolvers();
  const latePermission = Promise.withResolvers();
  const state = await prepare(page, {
    selection: call => call === 1 ? lateProvider.promise : { provider: 'giga' },
    permission: call => call === 1 ? false : latePermission.promise,
  });
  try {
    await page.goto(popupURL);
    await expect.poll(() => state.permissionReads).toBe(2);
    await page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true }).click();
    await expect(page.locator('#all-sites')).toHaveText('Общий доступ разрешён');
    latePermission.resolve(false);
    await page.waitForFunction(() => globalThis.__accessReplies === 2);
    await expect(page.locator('#all-sites')).toBeDisabled();
    await expect(page.locator('#provider')).toHaveText('ГигаЧат');
    lateProvider.resolve({ provider: 'system' });
    await page.waitForFunction(() => globalThis.__settingsReplies === 2);
    await expect(page.locator('#provider')).toHaveText('ГигаЧат');
    await expect(page.locator('#all-sites')).toHaveText('Общий доступ разрешён');
    await expect(page.locator('#all-sites')).toBeDisabled();
    expect(state.requests).toBe(1);
  } finally {
    lateProvider.resolve(null);
    latePermission.resolve(false);
  }
});

test('popup cannot undo a declined grant with a delayed positive read', async ({ page }) => {
  const pending = Promise.withResolvers();
  const state = await prepare(page, { permission: call => call === 1 ? false : pending.promise });
  state.grantResult = false;
  try {
    await page.goto(popupURL);
    await expect.poll(() => state.permissionReads).toBe(2);
    const button = page.getByRole('button', { name: 'Разрешить для всех сайтов', exact: true });
    await button.click();
    await expect(page.locator('#permission-status')).toContainText('Разрешение не выдано');
    pending.resolve(true);
    await page.waitForFunction(() => globalThis.__accessReplies === 2);
    await expect(button).toBeEnabled();
    await expect(page.locator('#permission-status')).toContainText('Разрешение не выдано');
    expect(state.requests).toBe(1);
    expect(await page.evaluate(() => globalThis.__agenticMessages)).toEqual([{ type: 'getSettings' }]);
  } finally { pending.resolve(true); }
});

test('popup fits narrow iPhone widths in both system themes', async ({ page }, testInfo) => {
  await prepare(page);
  await page.setViewportSize({ width: 320, height: 740 });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(popupURL);
    await expect(page.locator('#provider')).toHaveText('ГигаЧат');
    await expect(page.locator('#status')).toHaveText('Выбрано в Doompile.');
    await expect(page.getByRole('button', { name: 'Разрешить для всех сайтов' })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    const sizes = await page.locator('main').evaluate(el => {
      const area = selector => el.querySelector(selector).getBoundingClientRect();
      return { gap: area('a').top - area('#status').bottom, link: area('a').height, grant: area('#all-sites').height };
    });
    expect(sizes.gap).toBeGreaterThanOrEqual(0);
    expect(sizes.gap).toBeLessThanOrEqual(2);
    expect(Math.min(sizes.link, sizes.grant)).toBeGreaterThanOrEqual(44);
    await page.locator('main').screenshot({ path: testInfo.outputPath(`popup-${theme}-320.png`) });
  }
});

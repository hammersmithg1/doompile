import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';

const html = await readFile(new URL('../Resources/route.html', import.meta.url), 'utf8');
const script = await readFile(new URL('../Resources/route.js', import.meta.url), 'utf8');

test('router recovers after a transient worker error without showing an error page', async ({ page }) => {
  let calls = 0;
  await page.exposeFunction('routeMessage', async () => ++calls === 1
    ? { error: 'routing-unavailable' } : { url: 'https://destination.test/' });
  await page.addInitScript(() => {
    window.browser = { tabs: { getCurrent: async () => ({ id: 17 }) }, runtime: { sendMessage: message => window.routeMessage(message) } };
  });
  await page.route('https://router.test/route.js', route => route.fulfill({ contentType: 'text/javascript', body: script }));
  await page.route('https://router.test/route.html**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route('https://destination.test/', route => route.fulfill({ contentType: 'text/html', body: 'Search destination' }));
  await page.goto('https://router.test/route.html#source=https://google.com/search?q=hello');
  await expect(page).toHaveURL('https://destination.test/');
  expect(calls).toBe(2);
});

test('router failure retains the query and manual retry works without a Safari restart', async ({ page }, testInfo) => {
  let recovered = false;
  const calls = [];
  await page.exposeFunction('routeMessage', async message => {
    calls.push(message);
    return recovered ? { url: 'https://destination.test/' } : { error: 'routing-unavailable' };
  });
  await page.addInitScript(() => {
    window.browser = { tabs: { getCurrent: async () => ({ id: 17 }) }, runtime: { sendMessage: message => window.routeMessage(message) } };
  });
  await page.route('https://router.test/route.js', route => route.fulfill({ contentType: 'text/javascript', body: script }));
  await page.route('https://router.test/route.html**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.route('https://destination.test/', route => route.fulfill({ contentType: 'text/html', body: 'Search destination' }));
  const source = 'https://google.com/search?q=hello+%26+world';
  await page.goto(`https://router.test/route.html#source=${source}`);
  await expect(page.getByRole('status')).toHaveText('Не удалось открыть поиск. Повторите попытку.');
  const retry = page.getByRole('button', { name: 'Повторить', exact: true });
  await expect(retry).toBeVisible();
  expect(calls).toHaveLength(3);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    expect(await retry.evaluate(element => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.screenshot({ path: testInfo.outputPath(`route-failure-${theme}.png`) });
  }
  recovered = true;
  await retry.click();
  await expect(page).toHaveURL('https://destination.test/');
  expect(calls).toHaveLength(4);
  expect(calls.every(message => message.source === source && message.navigationType === 'navigate')).toBe(true);
});

import { test, expect } from '@playwright/test';

test('default-search demo exposes honest per-browser flows and discoverable OpenSearch', async ({ page }, testInfo) => {
  if (testInfo.project.name === 'desktop') await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36' });
  });
  await page.goto('/giga_defaultsearch_demo?engine=chatgpt');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByRole('heading', { name: /ChatGPT — прямо/ })).toBeVisible();
  await expect(page.locator('head link[rel="search"]')).toHaveAttribute('href', '/giga_defaultsearch_demo/opensearch.xml?engine=chatgpt');
  await expect(page.locator('head link[rel="search"]')).toHaveAttribute('title', 'ChatGPT');
  const descriptor = await page.request.get('/giga_defaultsearch_demo/opensearch.xml?engine=chatgpt');
  expect(descriptor.status()).toBe(200);
  expect(descriptor.headers()['content-type']).toContain('application/opensearchdescription+xml');
  expect(await descriptor.text()).toContain('https://chatgpt.com/?q={searchTerms}');
  await page.screenshot({ path: testInfo.outputPath('native-search-initial-light.png'), fullPage: true });

  await page.getByRole('button', { name: 'Firefox', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Добавить поиск в Firefox' })).toBeVisible();
  await expect(page.getByText('Устанавливать расширение для добавления поиска не нужно.', { exact: false })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('native-search-firefox-light.png'), fullPage: true });
  if (testInfo.project.name === 'desktop') {
    await expect(page.getByRole('button', { name: 'Скопировать адрес настроек' })).toBeEnabled();
  } else {
    await expect(page.getByRole('button', { name: 'Скопировать адрес настроек' })).toBeDisabled();
    await expect(page.getByText(/На iPhone выберите Safari/)).toBeVisible();
  }
  await page.getByRole('button', { name: 'Яндекс Браузер', exact: true }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.getByText('Поля для ручного добавления ChatGPT', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('native-search-yandex-dark.png'), fullPage: true });
  await page.getByRole('button', { name: 'Safari', exact: true }).click();
  await expect(page.getByRole('link', { name: testInfo.project.name === 'desktop' ? 'Включить ChatGPT в Safari' : 'Открыть настройки Doompile' })).toHaveAttribute('href', testInfo.project.name === 'desktop'
    ? 'doompile://agentic-search?provider=chatgpt' : 'doompile://settings/agentic-search');
  await expect(page.getByRole('button', { name: 'Скопировать вопрос для Safari' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('native-search-safari-dark.png'), fullPage: true });
});

test('test query remains in fragment and unavailable extension has an explicit manual fallback', async ({ page }) => {
  await page.goto('/giga_defaultsearch_demo');
  await page.getByRole('button', { name: 'Chrome', exact: true }).click();
  const query = 'Москва + & "кавычки" 😀';
  await page.getByLabel('Вопрос', { exact: true }).fill(query);
  await page.getByRole('button', { name: 'Проверить поиск', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/giga_defaultsearch_demo/search#q='));
  expect(new URL(page.url()).search).toBe('');
  await expect(page.getByRole('heading', { name: 'Передайте запрос в GigaChat' })).toBeVisible();
  await expect(page.locator('blockquote')).toHaveText(query);
  await expect(page.getByText('Это ручной переход:', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Скопировать и открыть GigaChat' })).toBeVisible();
  await page.evaluate(() => { location.hash = 'q=' + encodeURIComponent('Следующий вопрос + & 😀'); });
  await expect(page.locator('blockquote')).toHaveText('Следующий вопрос + & 😀');
  await page.evaluate(() => {
    const state = window as Window & { finishCopy?: () => void };
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: () => new Promise<void>(resolve => { state.finishCopy = resolve; }),
    } });
  });
  await page.getByRole('button', { name: 'Скопировать и открыть GigaChat' }).click();
  await page.evaluate(() => { location.hash = 'q=' + encodeURIComponent('Ещё один вопрос'); });
  await expect(page.locator('blockquote')).toHaveText('Ещё один вопрос');
  await page.evaluate(() => { (window as Window & { finishCopy?: () => void }).finishCopy?.(); });
  await expect(page).toHaveURL(/#q=%D0%95/);
});

import { expect, test } from '@playwright/test';

test('the landing page offers the latest Mac download before sign-in', async ({ page }) => {
  await page.route('/api/session', route => route.fulfill({ json: {
    authenticated: false, user: null, providers: [{ id: 'yandex', enabled: true }], development: false,
  } }));
  await page.goto('/doompile');
  await expect(page.getByRole('button', { name: 'Войти через Яндекс' })).toBeVisible({ timeout: 45000 });
  const download = page.getByRole('link', { name: 'Скачать для Mac' });
  await expect(download).toBeInViewport();
  await expect(download).toHaveAttribute('href', '/doompile/downloads/macos/latest.zip');
});

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './test',
  testMatch: '*.spec.mjs',
  fullyParallel: false,
  workers: 1,
  timeout: 15000,
  outputDir: '../../../test-results/giga-search',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', viewport: { width: 393, height: 852 } } },
    { name: 'webkit', use: { ...devices['iPhone 13'] } },
  ],
});

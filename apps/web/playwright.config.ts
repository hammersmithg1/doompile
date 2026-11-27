import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
  testDir: './test', fullyParallel: false, workers: 1, timeout: 120000,
  outputDir: '../../test-results/mvp',
  use: { baseURL: 'http://127.0.0.1:4191', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } } },
    { name: 'iphone', use: { ...devices['iPhone 13'] } },
  ],
  webServer: {
    command: 'node --import tsx scripts/mvp-test-server.mjs', cwd: '../..', url: 'http://127.0.0.1:4191', reuseExistingServer: false, timeout: 600000,
  },
});

// @ts-check
const { defineConfig, devices } = require('@playwright/test');

module.exports = defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.js/,
  fullyParallel: false,
  workers: 1,
  retries: 0, // never retry: a retry could apply to a second job
  timeout: 30 * 60 * 1000, // generous: a human may need to solve a CAPTCHA or fill fields
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    headless: false, // must be visible so you can intervene / submit manually
    viewport: { width: 1366, height: 900 },
    launchOptions: { slowMo: 150 },
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
    screenshot: 'on',
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
});

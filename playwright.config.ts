import { defineConfig } from '@playwright/test';
import { readBrowserContext } from './scripts/e2e/context';

const fixture = readBrowserContext();
const output = process.env.NUTRIPLAN_E2E_OUTPUT;
if (!output) throw new Error('Use npm run test:e2e');

export default defineConfig({
  testDir: './testing/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90000,
  globalTimeout: 300000,
  expect: { timeout: 15000 },
  outputDir: output + '/artifacts',
  reporter: [
    ['line'],
    ['json', { outputFile: output + '/playwright.json' }],
    ['html', { outputFolder: output + '/html', open: 'never' }],
  ],
  use: {
    browserName: 'chromium',
    connectOptions: { wsEndpoint: fixture.wsEndpoint },
    launchOptions: { slowMo: 80 },
    baseURL: 'https://localhost:8443',
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
    locale: 'pl-PL',
    timezoneId: 'Europe/Warsaw',
    serviceWorkers: 'block',
    screenshot: 'only-on-failure',
    video: { mode: 'on', size: { width: 1440, height: 900 } },
    trace: 'retain-on-failure',
  },
});

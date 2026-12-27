import { defineConfig, devices } from '@playwright/test';
import { launchOptions, portFor } from './scripts/browser.mjs';

const dev = portFor(process.cwd());
const built = dev + 1;

export default defineConfig({
  testDir: 'tests',
  timeout: 90_000,
  expect: { timeout: 20_000, toHaveScreenshot: { maxDiffPixelRatio: 0.02 } },
  snapshotPathTemplate: 'tests/captures/{arg}{ext}',
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1000, height: 640 },
    baseURL: `http://localhost:${dev}`,
    launchOptions: launchOptions(),
  },
  metadata: { built: `http://localhost:${built}` },
  webServer: [
    { command: `npx vite --port ${dev} --strictPort`, port: dev, reuseExistingServer: false },
    { command: `npx vite build && npx vite preview --port ${built} --strictPort`, port: built, timeout: 120_000 },
  ],
});

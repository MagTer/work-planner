import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 8123);
const BASE_URL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const DB_URL =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://work_planner:work_planner@127.0.0.1:55432/work_planner_test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 900 },
    trace: 'on-first-retry',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : undefined,
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: 'node dist/server/index.js',
        url: `${BASE_URL}/health`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
          NODE_ENV: 'test',
          HOST: '127.0.0.1',
          PORT: String(PORT),
          LOG_LEVEL: 'warn',
          DATABASE_URL: DB_URL,
          WORKPLANNER_ADMIN_PASSWORD: process.env.E2E_ADMIN_PASSWORD ?? 'e2e-admin-secret',
          WORKPLANNER_SESSION_SECRET:
            process.env.E2E_SESSION_SECRET ?? 'e2e-session-secret-at-least-32-chars!',
        },
      },
});

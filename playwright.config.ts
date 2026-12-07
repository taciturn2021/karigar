import { defineConfig, devices } from '@playwright/test'

// End-to-end tests against a running stack with dev sign-in on both sides, and the dev admin:
//   AUTH_DEV=1 NEXT_PUBLIC_DEV_AUTH=e2e ADMINS=dev:admin-e2e docker compose up -d --build
//   npm run e2e
// E2E_BASE_URL points elsewhere (default http://localhost:3000); E2E_DEV_AUTH must match the build's
// NEXT_PUBLIC_DEV_AUTH (default e2e). E2E_CHANNEL=chrome uses the installed Chrome instead of
// Playwright's own browser (npx playwright install chromium).
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  timeout: 180_000,
  workers: 1,
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.E2E_BASE_URL ?? 'http://localhost:3000',
    channel: process.env.E2E_CHANNEL || undefined,
    trace: 'retain-on-failure',
  },
})

import { defineConfig, devices } from '@playwright/test';
import { E2E_API_PORT, E2E_API_URL, E2E_CLOCK_PORT, E2E_WEB_PORT, E2E_WEB_URL } from './tests/e2e/web/support/env';

/**
 * Playwright E2E configuration — QA-001c (browser matrix) + QA-002a (web flows,
 * t_6adb0178).
 *
 * Projects (browser matrix, TEST_STRATEGY.md §3.4: Chromium, Firefox, WebKit)
 *   - `chromium` / `firefox` / `webkit`: engine-level checks in tests/e2e/*.spec.ts
 *     (matrix smoke, Argon2id conformance). Self-contained, no server needed.
 *   - `web-chromium` / `web-firefox` / `web-webkit`: the critical user paths in
 *     tests/e2e/web/ against the real stack (see tests/e2e/web/README.md).
 * A dedicated Firefox MV3-extension project is stubbed below and activates once
 * `apps/browser-firefox/dist` exists (BR-* tasks); see tests/e2e/README.md.
 *
 * Stack for the web projects (`webServer`, started once per run):
 *   - API: tests/e2e/web/support/start-api.mjs — fresh SQLite file, migrations,
 *     per-run random JWT secret, test-only server-clock control.
 *   - Web: production build of apps/web (`vite build`) served by `vite preview`,
 *     which proxies /auth/* and /api/v1/* to the API (apps/web/dev-proxy.ts) —
 *     one origin, as in production, and the built bundle rather than the dev
 *     server (TEST_STRATEGY §3.4).
 *
 * Evidence (TEST_STRATEGY.md §9, §11), for every project and every QA-002 sub-card:
 * trace.zip, screenshot and video are retained on failure; the HTML report lands
 * in playwright-report/ and raw artifacts in test-results/ (both git-ignored). The
 * CI `e2e` job uploads both with `if: always()`, so a failing run's report is kept.
 *
 * Flake policy (TEST_STRATEGY.md §10): retries are forced to 0 so a flaky test
 * surfaces as a P1 defect instead of being silently retried in CI.
 *
 * workers: 1 — the web flows share one API process whose clock they move forward
 * (lockout cooldown, session expiry). Running them concurrently would let one
 * test's clock jump expire another test's session. The engine-level specs are
 * short, so the whole run stays serial.
 */
const webBaseURL = process.env.E2E_BASE_URL ?? E2E_WEB_URL;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0, // no silent retries — flake policy §10
  workers: 1,
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['json', { outputFile: 'test-results/report.json' }],
  ],
  outputDir: 'test-results',
  // Visual baselines (tests/e2e/web/visual.spec.ts, QA-002d t_0c22d797) are committed
  // and never written by a normal run: a missing or different screenshot fails, and
  // only an explicit `--update-snapshots` rewrites them (procedure: web/README.md).
  updateSnapshots: 'none',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: 'web/**',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      testIgnore: 'web/**',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      testIgnore: 'web/**',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'web-chromium',
      testDir: './tests/e2e/web',
      use: { ...devices['Desktop Chrome'], baseURL: webBaseURL },
    },
    {
      name: 'web-firefox',
      testDir: './tests/e2e/web',
      use: { ...devices['Desktop Firefox'], baseURL: webBaseURL },
    },
    {
      name: 'web-webkit',
      testDir: './tests/e2e/web',
      use: { ...devices['Desktop Safari'], baseURL: webBaseURL },
    },
    // Firefox MV3-extension project (TEST_STRATEGY.md §3.4.2). Activated once
    // apps/browser-firefox builds to dist/. Load the packaged extension via a
    // launch profile / --install-addon, then point testDir at tests/e2e/extension.
    // {
    //   name: 'firefox-extension',
    //   use: {
    //     ...devices['Desktop Firefox'],
    //     launchOptions: {
    //       firefoxUserPrefs: {
    //         // MV3 extensions load in a dedicated Firefox profile; see README.
    //       },
    //     },
    //   },
    // },
  ],
  webServer: [
    {
      command: 'node tests/e2e/web/support/start-api.mjs',
      url: `${E2E_API_URL}/health`,
      env: { E2E_API_PORT: String(E2E_API_PORT), E2E_CLOCK_PORT: String(E2E_CLOCK_PORT) },
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command:
        'pnpm --filter @password-manager/web exec vite build --logLevel warn && ' +
        `pnpm --filter @password-manager/web exec vite preview --host 127.0.0.1 --port ${E2E_WEB_PORT} --strictPort`,
      url: E2E_WEB_URL,
      env: { API_PROXY_TARGET: E2E_API_URL },
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  ],
});

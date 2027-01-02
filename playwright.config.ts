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
 * CI `e2e-engine` jobs upload both with `if: always()`, so a failing run's report is kept.
 *
 * Flake policy (TEST_STRATEGY.md §10): retries are forced to 0 so a flaky test
 * surfaces as a P1 defect instead of being silently retried in CI.
 *
 * workers: 1 — the web flows share one API process whose clock they move forward
 * (lockout cooldown, session expiry). Running them concurrently would let one
 * test's clock jump expire another test's session. The engine-level specs are
 * short, so the whole run stays serial.
 *
 * Run budget (t_cc151ab5, re-derived in t_4141f45e): in CI each engine runs in its own
 * job (`--project=<engine> --project=web-<engine>`), and each of those runs is capped by
 * `globalTimeout` (15 min). Over the measured runs of the per-engine jobs
 * (tests/evidence/t_4141f45e/) the "E2E tests" step took 239–448 s per engine (three
 * green runs: chromium 266–321 s, firefox 305–393 s, webkit 362–444 s), so 900 s is about
 * 2x the slowest (the per-engine time varies more between runners than the old 15 min
 * sum did, hence more headroom than the former 1.3x). A run that blocks stops there on
 * its own: the reporters still write the HTML/JSON/blob report, the job uploads it, and
 * the stuck-test reporter names the test that was still running (Playwright itself only
 * reports it as "did not run", with no error and no trace). The step and job
 * `timeout-minutes` in ci.yml sit above this budget, see there.
 * This is a ceiling for a stuck run, not a per-test timeout: per-test timeouts are
 * unchanged, and a test that needs a longer wait gets a deterministic wait, never a
 * longer budget or a retry (flake policy §10). Local runs are not capped (0 = none):
 * they are single specs or debugging sessions (paused inspector, headed runs).
 */
const E2E_GLOBAL_TIMEOUT_MS = 15 * 60_000;
const webBaseURL = process.env.E2E_BASE_URL ?? E2E_WEB_URL;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0, // no silent retries — flake policy §10
  workers: 1,
  globalTimeout: process.env.CI ? E2E_GLOBAL_TIMEOUT_MS : 0, // t_cc151ab5 / t_4141f45e, see header
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['json', { outputFile: 'test-results/report.json' }],
    // Names the test(s) still running when the run ends on globalTimeout (t_cc151ab5).
    ['./tests/e2e/support/stuck-test-reporter.ts'],
    // t_4141f45e: in CI each engine runs in its own job (ci.yml `e2e-engine` matrix).
    // Each job also writes a blob report named after its engine; the `e2e` job merges
    // the three (`playwright merge-reports`) so the per-engine verdict still reads all
    // six projects from one JSON report. Off unless E2E_BLOB_NAME is set.
    ...(process.env.E2E_BLOB_NAME
      ? [['blob', { outputDir: 'blob-report', fileName: `${process.env.E2E_BLOB_NAME}.zip` }] as const]
      : []),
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

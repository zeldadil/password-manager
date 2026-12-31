// QA t_d8d4dcc4 — Playwright config for the Docker LAN check (ADR-012).
// Targets the stack through the host's LAN address (not localhost), as a LAN client would.
import { defineConfig } from '@playwright/test';
import { networkInterfaces } from 'node:os';

/** First non-internal IPv4 address of the host (its LAN address), never a literal in the repo. */
function lanIp(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('172.')) return a.address;
    }
  }
  throw new Error('no LAN IPv4 address found; set PM_QA_BASE');
}

const BASE = process.env.PM_QA_BASE ?? `https://${lanIp()}:28443`;

export default defineConfig({
  testDir: '.',
  testMatch: /lan-.*\.spec\.ts/,
  timeout: 180_000,
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: process.env.PM_QA_REPORT ?? 'report.json' }]],
  use: {
    baseURL: BASE,
    // Caddy `tls internal`: the user accepts the warning once (ADR-012 §2).
    ignoreHTTPSErrors: true,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'firefox', use: { browserName: 'firefox' } },
  ],
});

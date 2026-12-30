#!/usr/bin/env node
/**
 * Boots the API for the E2E web suite (QA-002a, t_6adb0178). Started by the
 * `webServer` entry of playwright.config.ts; never used outside tests.
 *
 *  1. Fresh SQLite file in a new temp directory (TEST_STRATEGY §9: "SQLite file
 *     fresh per run"); nothing from a developer's dev.db is ever read.
 *  2. Migrations applied with the API's own migrator (apps/services/api/src/migrate.ts).
 *  3. A per-run random JWT secret (never a fixed value, never printed).
 *  4. The API started with tsx and the test-only server-clock shim
 *     (clock-shim.mjs) preloaded; the shim listens on E2E_CLOCK_PORT.
 *
 * Every secret here is generated at start-up and lives only in this process
 * tree's environment (AR-2 / AR-4). The temp directory is removed on exit.
 */

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const apiDir = join(repoRoot, 'apps/services/api');
const tsx = join(apiDir, 'node_modules/.bin/tsx');
const shimUrl = pathToFileURL(join(here, 'clock-shim.mjs')).href;

const apiPort = process.env.E2E_API_PORT ?? '3210';
const clockPort = process.env.E2E_CLOCK_PORT ?? '3211';

const dataDir = mkdtempSync(join(tmpdir(), 'pm-e2e-'));
const env = {
  ...process.env,
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: apiPort,
  DATABASE_URL: join(dataDir, 'e2e.db'),
  JWT_SECRET: randomBytes(32).toString('hex'),
  E2E_CLOCK_CONTROL_PORT: clockPort,
};
// The prelogin fake key is left unset on purpose: outside production the API
// draws a random per-process key (apps/services/api/src/auth/prelogin-key.ts).
delete env.PRELOGIN_FAKE_KEY;

function cleanup() {
  rmSync(dataDir, { recursive: true, force: true });
}

const migrate = spawnSync(tsx, ['src/migrate.ts'], { cwd: apiDir, env, stdio: 'inherit' });
if (migrate.status !== 0) {
  cleanup();
  console.error('[e2e-api] migrations failed');
  process.exit(migrate.status ?? 1);
}

const api = spawn(tsx, ['--import', shimUrl, 'src/index.ts'], { cwd: apiDir, env, stdio: 'inherit' });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => api.kill(signal));
}
api.on('exit', (code, signal) => {
  cleanup();
  process.exit(code ?? (signal ? 1 : 0));
});

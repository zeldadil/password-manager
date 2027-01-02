/** @fileoverview Runtime configuration for the API service.

 * Single source of truth for the version string is the package.json
 * `version` field (currently 0.1.0 pre-release). Host/port/nodeEnv come
 * from the environment so the same binary runs in dev, test, and prod.
 *
 * Security boundary (ADR-002 Sec 5.1, SEC-001 AR-2): this module holds NO
 * secrets — only non-secret runtime knobs. Master passwords, vault keys,
 * salts, and ciphertext never pass through here.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

interface PackageJson {
  name: string;
  version: string;
}

// Resolved via fileURLToPath + path.join rather than `new URL(..., import.meta.url)`
// so this doesn't depend on the global `URL` constructor — some test environments
// (e.g. Vitest's jsdom environment, used by FE-002g's cross-package integration
// suites that import this server module for real HTTP testing) shim the global
// `URL` with a browser-semantics implementation that rejects `file:` scheme
// results from a relative-path + base-URL construction. `fileURLToPath` uses
// Node's own WHATWG URL parsing internally, independent of that global.
const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '../package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as PackageJson;

export interface ApiConfig {
  /** Semver from package.json (e.g. "0.1.0"). */
  readonly version: string;
  /** Package name (e.g. "@password-manager/api"). */
  readonly name: string;
  /** TCP port to listen on (env: PORT, default 3000). */
  readonly port: number;
  /** Host/interface to bind (env: HOST, default 127.0.0.1). */
  readonly host: string;
  /** NODE_ENV — "development" | "test" | "production". */
  readonly nodeEnv: string;
  /**
   * Auto-lock delay D in milliseconds (ADR-008 C §14). The session ends D
   * after the unlock or the last refresh (Extend session); ordinary requests
   * do not reset it. The same D is the access-token lifetime and the
   * `expiresIn` returned by unlock and refresh (accessTokenTtlSec()).
   * Env: AUTO_LOCK_TIMEOUT_MS — unset/empty → 15 min; otherwise an integer
   * from 60000 to 3600000, else createServer() refuses to start.
   * Resolved by loadAutoLockTimeoutMs() in createServer(): changing it needs
   * a restart.
   */
  readonly autoLockTimeoutMs: number;
}

// ─── AUTO_LOCK_TIMEOUT_MS (ADR-008 C §14, t_05d122b2) ─────────────────────────

export const AUTO_LOCK_TIMEOUT_ENV = 'AUTO_LOCK_TIMEOUT_MS';
export const DEFAULT_AUTO_LOCK_TIMEOUT_MS = 15 * 60 * 1000;
export const MIN_AUTO_LOCK_TIMEOUT_MS = 60 * 1000;
export const MAX_AUTO_LOCK_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * unset / empty (after trim) → the 15-minute default;
 * a decimal integer from 60000 to 3600000 → that value;
 * anything else (not an integer, signs, exponents, decimals, out of range) →
 * throws. Before t_05d122b2 an invalid value silently fell back to 15 min
 * (`parseInt(...) || 900000`), and `parseInt` also accepted '300000abc' or
 * '1e6' as 300000 / 1: a security setting must not change without an error.
 */
export function parseAutoLockTimeoutMs(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '') return DEFAULT_AUTO_LOCK_TIMEOUT_MS;
  const ms = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(ms) || ms < MIN_AUTO_LOCK_TIMEOUT_MS || ms > MAX_AUTO_LOCK_TIMEOUT_MS) {
    // The variable NAME and the accepted range only — never echo the value.
    throw new Error(
      `${AUTO_LOCK_TIMEOUT_ENV} must be an integer number of milliseconds from ` +
        `${MIN_AUTO_LOCK_TIMEOUT_MS} to ${MAX_AUTO_LOCK_TIMEOUT_MS} (or unset, which means ${DEFAULT_AUTO_LOCK_TIMEOUT_MS})`,
    );
  }
  return ms;
}

let autoLockTimeoutMs = DEFAULT_AUTO_LOCK_TIMEOUT_MS;

/** Validates and installs AUTO_LOCK_TIMEOUT_MS. Called by createServer() before
 * the server exists, so a bad value stops the API at startup (src/index.ts
 * prints "[api] startup refused: AUTO_LOCK_TIMEOUT_MS …" and exits 1). */
export function loadAutoLockTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  autoLockTimeoutMs = parseAutoLockTimeoutMs(env[AUTO_LOCK_TIMEOUT_ENV]);
  return autoLockTimeoutMs;
}

/**
 * Access-token lifetime and `expiresIn`, in whole seconds, derived from D.
 * Rounded UP: together with `iat >= last_used_at` (both whole seconds) and the
 * inclusive `exp` check, this keeps the invariant exp >= lastUsedAt + D — the
 * access token never expires while the server still accepts the session
 * (tests/auth/session-lifetime.test.ts).
 */
export function accessTokenTtlSec(): number {
  return Math.ceil(autoLockTimeoutMs / 1000);
}

export const config: ApiConfig = {
  version: pkg.version,
  name: pkg.name,
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '127.0.0.1',
  nodeEnv: process.env.NODE_ENV ?? 'development',
  get autoLockTimeoutMs() {
    return autoLockTimeoutMs;
  },
};

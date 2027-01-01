/** @fileoverview `REGISTRATION_ENABLED` — operator switch that closes
 * `POST /auth/register` (t_527182b2, security review t_72879f5b).
 *
 * Decision (architect, t_527182b2): the self-hosted instance is reachable from
 * the whole LAN (ADR-012) while the main use case is a single user (SEC-001
 * Scope). The operator creates the accounts, then sets
 * `REGISTRATION_ENABLED=false`: every registration attempt then gets a generic
 * 403 (ADR-004 envelope, the standard 403 message), before the body is read.
 *
 * Values (trimmed, case-insensitive):
 *   unset / empty / `true` → registration open (default, unchanged behaviour)
 *   `false`                → registration closed (403)
 *   anything else          → createServer() throws, so the API refuses to start
 *                            (a typo such as `flase` must not silently leave
 *                            registration open).
 *
 * The value is read once, in createServer(): changing it needs a restart.
 */

export const REGISTRATION_ENABLED_ENV = 'REGISTRATION_ENABLED';

export function parseRegistrationEnabled(raw: string | undefined): boolean {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === '' || value === 'true') return true;
  if (value === 'false') return false;
  // The variable NAME and the accepted values only — never echo the value.
  throw new Error(`${REGISTRATION_ENABLED_ENV} must be 'true' or 'false' (or unset, which means 'true')`);
}

export function loadRegistrationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseRegistrationEnabled(env[REGISTRATION_ENABLED_ENV]);
}

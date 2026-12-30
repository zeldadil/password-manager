/**
 * Endpoints of the E2E stack (QA-002a, t_6adb0178). Shared by
 * playwright.config.ts (webServer) and the specs/fixtures, so both always talk
 * to the same processes. Every value can be overridden from the environment;
 * the defaults are fixed local ports that do not collide with `pnpm dev`
 * (API 3000, Vite 5173).
 */

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value <= 0 || value > 65535) {
    throw new Error(`${name} must be a TCP port number`);
  }
  return value;
}

export const E2E_API_PORT = port('E2E_API_PORT', 3210);
export const E2E_CLOCK_PORT = port('E2E_CLOCK_PORT', 3211);
export const E2E_WEB_PORT = port('E2E_WEB_PORT', 4210);

/** API origin, used by the seeding client (Node side). */
export const E2E_API_URL = `http://127.0.0.1:${E2E_API_PORT}`;
/** Server-clock control endpoint (clock-shim.mjs). */
export const E2E_CLOCK_URL = `http://127.0.0.1:${E2E_CLOCK_PORT}`;
/** Production build of apps/web served by `vite preview`, proxying /auth and /api/v1 to the API. */
export const E2E_WEB_URL = `http://127.0.0.1:${E2E_WEB_PORT}`;

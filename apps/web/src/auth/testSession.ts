import type { SessionState } from './SessionProvider'

/**
 * Test-only helper: an active in-memory session for rendering screens that sit
 * behind the RequireAuth guard (t_a96da1c1) without driving the unlock flow.
 *
 * The tokens are opaque synthetic placeholders, not JWTs, and are never sent to
 * a real server. Imported by test files only; production code never seeds a
 * session (tokens are never persisted, so the app always starts signed out).
 */
export function authenticatedTestSession(expiresInMs = 15 * 60 * 1000): SessionState {
  return {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: Date.now() + expiresInMs,
    active: true,
    vaultKey: null,
  }
}

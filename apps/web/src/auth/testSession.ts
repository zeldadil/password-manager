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
    // Synthetic account context (FE-OPB-2): an example.test identifier and
    // filler bytes for the wrapped record (runs of 0x03 / 0x04 / 0x05).
    account: {
      identifier: 'test-user@example.test',
      wrappedVaultKey: {
        vaultKeyEncrypted: filler(32, 3),
        vaultKeyIv: filler(12, 4),
        vaultKeyTag: filler(16, 5),
      },
    },
  }
}

/** base64 of `length` bytes all equal to `byte`. */
function filler(length: number, byte: number): string {
  return btoa(String.fromCharCode(...new Array<number>(length).fill(byte)))
}

/** @license
 * Lock flow hook — FE-002c AC1.
 *
 * POSTs /auth/lock with the current Bearer token, discards the in-memory token
 * pair, then navigates to /unlock. On any failure (network, already-locked, etc.)
 * the local session is still cleared and the user is sent to /unlock — a failed
 * lock request is never a reason to keep holding tokens in memory.
 *
 * An optional navigation state is handed to /unlock so the unlock screen can
 * say why the session was locked (ADR-008 C §10, t_5ab15091).
 */

import { startTransition, useCallback } from 'react'
import { useNavigate } from 'react-router'
import { useSession, type UnlockNavState } from '../auth/SessionProvider'

export function useLock() {
  const navigate = useNavigate()
  const { accessToken, clear } = useSession()

  return useCallback(
    async (navState?: UnlockNavState) => {
      const token = accessToken
      if (!token) {
        navigate('/unlock', { replace: true, state: navState })
        return
      }
      try {
        // No body, so no Content-Type (an empty application/json body is a 400).
        const res = await fetch('/auth/lock', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
          },
        })
        if (!res.ok) {
          // Non-2xx — still clear tokens and move to unlock. The server may
          // have already revoked the session (idempotent lock) or the token may
          // be stale; in either case the client must not keep holding it.
        }
      } catch {
        // Network error — same treatment: discard local tokens, move on.
      } finally {
        // Navigate away from the guarded screen before dropping the session, and
        // clear inside a transition queued after it: the router commits inside
        // React.startTransition, so an urgent clear would let the RequireAuth
        // guard (t_a96da1c1) redirect the still-mounted screen to /login first.
        try {
          await navigate('/unlock', { replace: true, state: navState })
        } finally {
          startTransition(clear)
        }
      }
    },
    [accessToken, navigate, clear],
  )
}

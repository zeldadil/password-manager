/** @license
 * In-memory session context — FE-002c.
 *
 * Holds the JWT access token + refresh token in JS heap memory only. Nothing is
 * persisted to localStorage/sessionStorage/IndexedDB (SEC-001).
 *
 * Exposes:
 *  - `session` — current tokens + expiry + active flag
 *  - `login({ accessToken, refreshToken, expiresIn })` — called after POST /auth/unlock
 *  - `lock()` — POST /auth/lock + clear + navigate to /unlock
 *  - `extend()` — POST /auth/refresh + rotate tokens + reset expiry, resolving
 *    with the new access token; on failure the session is unrecoverable, so it
 *    ends it via `expire()` and rethrows. Data screens call it when the API
 *    answers 401 (useSessionRequest, t_347b66a1)
 *  - `expire()` — clear + navigate to /login (t_a96da1c1)
 */

import { createContext, startTransition, useContext, useState, useCallback } from 'react'
import { useNavigate } from 'react-router'
import { postLock, postRefresh } from './api'

export interface SessionState {
  accessToken: string | null
  refreshToken: string | null
  expiresAt: number | null // epoch ms, or null when no session
  active: boolean
}

export interface SessionContextValue extends SessionState {
  login: (accessToken: string, refreshToken: string, expiresInSeconds: number) => void
  lock: () => Promise<void>
  /** Resolves with the new access token. */
  extend: () => Promise<string>
  clear: () => void
  expire: () => void
}

const EMPTY_SESSION: SessionState = {
  accessToken: null,
  refreshToken: null,
  expiresAt: null,
  active: false,
}

const SessionContext = createContext<SessionContextValue | null>(null)

export interface SessionProviderProps {
  children: React.ReactNode
  /**
   * Optional starting state. Production never passes it — the app always starts
   * with no session, because tokens are never persisted. Tests use it to render
   * authenticated screens without driving the unlock flow.
   */
  initialSession?: SessionState
}

export function SessionProvider({ children, initialSession }: SessionProviderProps) {
  const navigate = useNavigate()
  const [state, setState] = useState<SessionState>(initialSession ?? EMPTY_SESSION)

  const login = useCallback(
    (accessToken: string, refreshToken: string, expiresInSeconds: number) => {
      setState({
        accessToken,
        refreshToken,
        expiresAt: Date.now() + expiresInSeconds * 1000,
        active: true,
      })
    },
    [],
  )

  const clear = useCallback(() => {
    setState(EMPTY_SESSION)
  }, [])

  // Unrecoverable session (refresh failed / rejected): drop the tokens and send
  // the user to sign in again. `replace` keeps the dead screen out of history.
  const expire = useCallback(() => {
    clear()
    navigate('/login', { replace: true })
  }, [clear, navigate])

  const lock = useCallback(async () => {
    const { accessToken } = state
    if (!accessToken) {
      navigate('/unlock', { replace: true })
      return
    }
    try {
      await postLock(accessToken)
    } catch {
      // Even if the lock request fails (network, token already invalid), we
      // discard local tokens and send the user to the unlock screen.
    } finally {
      // Leave the guarded screen *before* dropping the session. The router
      // commits navigations inside React.startTransition, so an urgent clear()
      // would render first — on the still-mounted guarded screen — and the
      // RequireAuth guard (t_a96da1c1) would redirect it to /login, overriding
      // /unlock. Clearing inside a transition queued after the navigation lets
      // React commit both together (or the navigation first). The session is
      // cleared even if navigation throws.
      try {
        await navigate('/unlock', { replace: true })
      } finally {
        startTransition(clear)
      }
    }
  }, [state.accessToken, navigate, clear])

  const extend = useCallback(async () => {
    const { refreshToken } = state
    if (!refreshToken) throw new Error('No refresh token')
    let res: Awaited<ReturnType<typeof postRefresh>>
    try {
      res = await postRefresh(refreshToken)
    } catch (error) {
      expire()
      throw error
    }
    login(res.accessToken, res.refreshToken, res.expiresIn)
    // Callers retrying a rejected request need the new token now; the context
    // value only carries it after the next render.
    return res.accessToken
  }, [state.refreshToken, login, expire])

  const value: SessionContextValue = {
    ...state,
    login,
    lock,
    extend,
    clear,
    expire,
  }

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used within SessionProvider')
  return ctx
}

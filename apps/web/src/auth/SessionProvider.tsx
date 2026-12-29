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
 *    answers 401 (useSessionRequest, t_347b66a1). Single-flight: concurrent
 *    calls share one POST /auth/refresh; with no refresh token it calls
 *    `expire()` and rejects (t_5d6dda41)
 *  - `expire()` — clear + navigate to /login (t_a96da1c1)
 *  - `signOut()` — POST /auth/lock (best effort) + clear + navigate to /login
 *    (FE-OPB-1, t_2d3834a5)
 *
 * Vault key (FE-OPB-1, ADR-008 A §3.2, architect decision 2 on t_2d3834a5):
 * `vaultKey` is the NON-extractable AES-256-GCM CryptoKey returned by
 * `unwrapVaultKey` after a pm-v1 unlock. It lives in React state only — never
 * raw bytes, never localStorage/sessionStorage/IndexedDB. `clear()` drops it, so
 * it is gone after lock(), signOut() and expire(). A token refresh (extend())
 * keeps it: rotating tokens does not lock the vault.
 */

import { createContext, startTransition, useContext, useState, useCallback, useRef } from 'react'
import { useNavigate } from 'react-router'
import { postLock, postRefresh } from './api'

export interface SessionState {
  accessToken: string | null
  refreshToken: string | null
  expiresAt: number | null // epoch ms, or null when no session
  active: boolean
  /** Unwrapped vault key (non-extractable CryptoKey), in memory only; null when locked. */
  vaultKey: CryptoKey | null
}

export interface SessionContextValue extends SessionState {
  /**
   * Start (or rotate) the session. `vaultKey` is passed by the unlock flow;
   * when omitted (token refresh) the current vault key is kept.
   */
  login: (
    accessToken: string,
    refreshToken: string,
    expiresInSeconds: number,
    vaultKey?: CryptoKey,
  ) => void
  lock: () => Promise<void>
  /** Revoke the session (best effort), drop tokens + vault key, go to /login. */
  signOut: () => Promise<void>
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
  vaultKey: null,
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
  // Latest refresh token and the refresh in flight, for extend() (t_5d6dda41).
  // Kept in sync by login()/clear(), the only token mutators. JS memory only
  // (SEC-001).
  const refreshTokenRef = useRef<string | null>(state.refreshToken)
  const inFlightRef = useRef<Promise<string> | null>(null)

  const login = useCallback(
    (accessToken: string, refreshToken: string, expiresInSeconds: number, vaultKey?: CryptoKey) => {
      refreshTokenRef.current = refreshToken
      setState((prev) => ({
        accessToken,
        refreshToken,
        expiresAt: Date.now() + expiresInSeconds * 1000,
        active: true,
        vaultKey: vaultKey ?? prev.vaultKey,
      }))
    },
    [],
  )

  const clear = useCallback(() => {
    refreshTokenRef.current = null
    setState(EMPTY_SESSION)
  }, [])

  // Unrecoverable session (refresh failed / rejected): drop the tokens and send
  // the user to sign in again. `replace` keeps the dead screen out of history.
  const expire = useCallback(() => {
    clear()
    navigate('/login', { replace: true })
  }, [clear, navigate])

  const endSession = useCallback(
    async (target: '/unlock' | '/login') => {
      const { accessToken } = state
      try {
        if (accessToken) await postLock(accessToken)
      } catch {
        // Even if the lock request fails (network, token already invalid), we
        // discard local tokens and the vault key, and leave the screen.
      } finally {
        // Leave the guarded screen *before* dropping the session. The router
        // commits navigations inside React.startTransition, so an urgent clear()
        // would render first — on the still-mounted guarded screen — and the
        // RequireAuth guard (t_a96da1c1) would redirect it to /login, overriding
        // /unlock. Clearing inside a transition queued after the navigation lets
        // React commit both together (or the navigation first). The session is
        // cleared even if navigation throws.
        try {
          await navigate(target, { replace: true })
        } finally {
          startTransition(clear)
        }
      }
    },
    [state.accessToken, navigate, clear],
  )

  const lock = useCallback(() => endSession('/unlock'), [endSession])
  const signOut = useCallback(() => endSession('/login'), [endSession])

  // Single-flight refresh (t_5d6dda41). The API rotates refresh tokens and
  // revokes the old one, so two concurrent POST /auth/refresh with the same
  // token would end the session. Concurrent extend() calls share the promise
  // in flight. The refresh token is read from a ref, not from render state: a
  // caller holding an extend() from an earlier render (a 401 that lands after
  // a refresh already rotated the tokens) must present the rotated token,
  // never the revoked one.
  const extend = useCallback((): Promise<string> => {
    if (inFlightRef.current) return inFlightRef.current
    const { current: refreshToken } = refreshTokenRef
    if (!refreshToken) {
      // Nothing to refresh with: the session cannot be recovered.
      expire()
      return Promise.reject(new Error('No refresh token'))
    }
    const run = async () => {
      let res: Awaited<ReturnType<typeof postRefresh>>
      try {
        res = await postRefresh(refreshToken)
      } catch (error) {
        expire()
        throw error
      }
      login(res.accessToken, res.refreshToken, res.expiresIn)
      // Callers retrying a rejected request need the new token now; the
      // context value only carries it after the next render.
      return res.accessToken
    }
    const inFlight = run().finally(() => {
      inFlightRef.current = null
    })
    inFlightRef.current = inFlight
    return inFlight
  }, [login, expire])

  const value: SessionContextValue = {
    ...state,
    login,
    lock,
    signOut,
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

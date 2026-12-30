/** @license
 * Auto-lock banner — FE-002c AC2.
 *
 * Shows a countdown when the active session is ≤60 s from expiry. The
 * "Extend session" button calls POST /auth/refresh and re-arms the countdown.
 *
 * Visibility and the countdown are both derived from the wall clock: a 1 s
 * interval re-reads `Date.now()` against `expiresAt` for the whole life of the
 * session, so the banner appears on its own when the session enters the last
 * 60 s (t_e74cfcda — visibility used to be evaluated only when `expiresAt`
 * changed, so a session unlocked with 15 min left never showed it). Reading the
 * clock on every tick, rather than accumulating elapsed time, also keeps the
 * countdown right after the tab was throttled in the background.
 *
 * Tokens are held in the AuthContext (in-memory only — SEC-001).
 */

import { useEffect, useState, useCallback, useRef } from 'react'
import { useSession } from '../auth/SessionProvider'

export interface AutoLockBannerProps {
  /** Called each time the banner becomes visible. */
  onShow?: () => void
  /** Label for the extend button. */
  extendLabel?: string
}

const WARN_SECONDS = 60
const TICK_MS = 1000

/** Whole seconds left before `expiresAt` (rounded up, never negative). */
function secondsUntil(expiresAt: number | null): number {
  if (!expiresAt) return 0
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
}

export default function AutoLockBanner({
  onShow,
  extendLabel = 'Extend session',
}: AutoLockBannerProps) {
  const { expiresAt, extend } = useSession()
  const [secondsLeft, setSecondsLeft] = useState(() => secondsUntil(expiresAt))
  const [extending, setExtending] = useState(false)
  const [extended, setExtended] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Re-read the clock as soon as the expiry changes (login, extend), then once
  // per second for as long as a session exists.
  useEffect(() => {
    setSecondsLeft(secondsUntil(expiresAt))
    if (!expiresAt) return
    const id = setInterval(() => setSecondsLeft(secondsUntil(expiresAt)), TICK_MS)
    return () => clearInterval(id)
  }, [expiresAt])

  const visible = expiresAt !== null && secondsLeft > 0 && secondsLeft <= WARN_SECONDS

  // Each hidden → visible transition is a new warning: start it with a fresh
  // "Extend session" button (not the previous warning's "Session extended" or
  // error) and fire onShow once — not on every tick.
  const onShowRef = useRef(onShow)
  onShowRef.current = onShow
  useEffect(() => {
    if (!visible) return
    setExtended(false)
    setError(null)
    onShowRef.current?.()
  }, [visible])

  const handleExtend = useCallback(async () => {
    setExtending(true)
    setError(null)
    try {
      await extend()
      setExtended(true)
      // The new expiresAt re-runs the ticker effect, which re-derives
      // secondsLeft — and so visibility — from the new expiry; a successful
      // extend normally moves the session out of the warning window.
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to extend session')
    } finally {
      setExtending(false)
    }
  }, [extend])

  if (!visible) return null

  const m = Math.floor(secondsLeft / 60)
  const s = secondsLeft % 60
  const timeStr = `${m}:${s.toString().padStart(2, '0')}`

  return (
    <div className="auto-lock-banner" role="alert" aria-live="assertive">
      <p className="auto-lock-banner__message">
        Your session will lock in <strong>{timeStr}</strong>
      </p>
      <button
        type="button"
        className="auto-lock-banner__extend"
        onClick={handleExtend}
        disabled={extending}
        aria-busy={extending}
      >
        {extending ? 'Extending…' : extended ? 'Session extended' : extendLabel}
      </button>
      {error ? (
        <p className="auto-lock-banner__error" role="status">
          {error}
        </p>
      ) : null}
    </div>
  )
}

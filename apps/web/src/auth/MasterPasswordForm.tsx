import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import {
  useSession,
  type ChangePasswordLockedState,
  type PasswordChangedState,
} from './SessionProvider'
import { AuthError, CRYPTO_UNAVAILABLE_MESSAGE, unlockAccount, type AuthPhase } from './pmV1'
import AuthLayout, { AuthSecureNote } from './AuthLayout'

type UnlockNavStateFields = PasswordChangedState & ChangePasswordLockedState

/**
 * Master-password form shared by LoginPage and UnlockPage (FE-OPB-1, t_2d3834a5).
 *
 * Runs the pm-v1 two-step unlock (ADR-008 A §3) through `unlockAccount`:
 * prelogin → client-side Argon2id/HKDF derivation → POST /auth/unlock with
 * `{ identifier, authProof }` → local unwrap of the vault key. The master
 * password never leaves the browser; the unwrapped vault key (a non-extractable
 * CryptoKey) is handed to the in-memory SessionProvider and nowhere else.
 *
 * Argon2id at the SEC-001 parameters takes seconds, so the "deriving" phase is
 * shown explicitly (status message + button label + aria-busy).
 *
 * Every 401 shows one generic message; the server body is never displayed.
 */

// Mirrors the backend's lockout thresholds (ADR-008 A §6.1). The backend returns
// an identical 401 body for "wrong password" and "account locked out", so we
// track consecutive 401s client-side and show a countdown once we cross the
// threshold.
const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_DURATION_MS = 15 * 60 * 1000 // 15 minutes

export const AUTH_MESSAGES = Object.freeze({
  invalid: 'Invalid email or master password.',
  lockedOut: 'Too many failed attempts. Please try again later.',
  throttled: 'Too many attempts. Please wait a minute and try again.',
  network: 'Network error — please try again.',
  failed: 'Unlock failed. Please try again.',
  deriving: 'Deriving your encryption key… This can take a few seconds.',
  cryptoUnavailable: CRYPTO_UNAVAILABLE_MESSAGE,
  passwordChanged: 'Master password changed. Unlock with your new master password.',
  // The change form locked the session (ADR-008 C §10, t_5ab15091).
  changePasswordAttempts:
    'Too many incorrect current master passwords. The vault was locked: unlock again to continue.',
  changePasswordUnknown:
    'Unknown outcome: unlock with your new master password; if it is refused, use the old one.',
})

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

export interface MasterPasswordFormProps {
  /** CSS class / element-id prefix: keeps each page's existing selectors. */
  variant: 'login' | 'unlock'
}

const VARIANTS = {
  login: {
    heading: 'Login',
    subtitle: 'Sign in to open your vault',
    submit: 'Sign in',
    busy: 'Signing in...',
  },
  unlock: {
    heading: 'Unlock',
    subtitle: 'Vault locked — enter master password to unlock',
    submit: 'Unlock',
    busy: 'Unlocking...',
  },
} as const

export default function MasterPasswordForm({ variant }: MasterPasswordFormProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const session = useSession()
  const mainRef = useRef<HTMLElement>(null)
  const masterPasswordRef = useRef<HTMLInputElement>(null)
  const text = VARIANTS[variant]
  const p = variant

  const justRegistered =
    variant === 'login' && (location.state as { registered?: boolean } | null)?.registered === true
  const navState =
    variant === 'unlock' ? (location.state as Partial<UnlockNavStateFields> | null) : null
  // After a master-password change the session was ended (tokens revoked
  // server-side, ADR-008 B §5) and the user lands here (FE-OPB-2).
  const passwordChanged = navState?.passwordChanged === true
  // The change form locked the session (C §10): too many local failures, or an
  // unknown outcome after the change request was sent.
  const lockNotice =
    navState?.changePasswordLocked === 'outcome-unknown'
      ? AUTH_MESSAGES.changePasswordUnknown
      : navState?.changePasswordLocked === 'too-many-attempts'
        ? AUTH_MESSAGES.changePasswordAttempts
        : null

  const [email, setEmail] = useState('')
  const [masterPassword, setMasterPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [phase, setPhase] = useState<AuthPhase | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Error classification so the UI can show the right affordance.
  const [errorKind, setErrorKind] = useState<'none' | 'auth' | 'rate-limited' | 'network'>('none')

  // Client-side rate-limit tracking.
  const [failedAttempts, setFailedAttempts] = useState(0)
  const [lockoutUntil, setLockoutUntil] = useState<number | null>(null)
  const [countdownSeconds, setCountdownSeconds] = useState(0)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Countdown tick.
  useEffect(() => {
    if (lockoutUntil === null) {
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
      return
    }

    const tick = () => {
      const remaining = Math.max(0, lockoutUntil - Date.now())
      setCountdownSeconds(Math.ceil(remaining / 1000))

      if (remaining <= 0) {
        setLockoutUntil(null)
        setCountdownSeconds(0)
        setError(null)
        setErrorKind('none')
        setFailedAttempts(0)
        if (timerRef.current) {
          clearInterval(timerRef.current)
          timerRef.current = null
        }
      }
    }

    tick()
    timerRef.current = setInterval(tick, 1000)
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
    }
  }, [lockoutUntil])

  // Focus management for keyboard users.
  useEffect(() => {
    if (error && masterPasswordRef.current) {
      if (errorKind === 'rate-limited') {
        mainRef.current?.focus()
      } else {
        masterPasswordRef.current.focus()
      }
    }
  }, [error, errorKind])

  // Plain function — recreated every render, always has fresh closure.
  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault()
    if (!masterPassword || !email) return

    setLoading(true)
    setError(null)
    setErrorKind('none')

    try {
      const result = await unlockAccount(email, masterPassword, { onPhase: setPhase })

      setFailedAttempts(0)
      setEmail('')
      setMasterPassword('')
      // Tokens, the unwrapped vault key and the account context (identifier +
      // wrapped key, for a password change) go to the in-memory session only
      // (SEC-001, ADR-008 A §3.2) — never to any browser storage.
      session.login(
        result.accessToken,
        result.refreshToken,
        result.expiresIn,
        result.vaultKey,
        result.account,
      )
      navigate('/vault', { replace: true })
    } catch (err) {
      const kind = err instanceof AuthError ? err.kind : 'protocol'
      if (kind === 'network') {
        setErrorKind('network')
        setError(AUTH_MESSAGES.network)
        // Transient network errors are retryable — we intentionally keep the
        // master password in state so the Retry button can re-submit without
        // forcing the user to retype. Auth failures clear it (below).
        return
      }

      if (kind === 'invalid-credentials') {
        const next = failedAttempts + 1
        setFailedAttempts(next)
        if (next >= MAX_FAILED_ATTEMPTS) {
          setLockoutUntil(Date.now() + LOCKOUT_DURATION_MS)
          setErrorKind('rate-limited')
          setError(AUTH_MESSAGES.lockedOut)
        } else {
          setErrorKind('auth')
          setError(AUTH_MESSAGES.invalid)
        }
      } else {
        setErrorKind('auth')
        setError(
          kind === 'rate-limited'
            ? AUTH_MESSAGES.throttled
            : kind === 'crypto-unavailable'
              ? AUTH_MESSAGES.cryptoUnavailable
              : AUTH_MESSAGES.failed,
        )
      }
      // Security: clear the master password after a failed attempt.
      setMasterPassword('')
    } finally {
      setLoading(false)
      setPhase(null)
    }
  }

  // Retry for network errors — reuses the still-in-state master password.
  function handleRetry() {
    void handleSubmit()
  }

  const isRateLimited = lockoutUntil !== null
  const isNetworkError = errorKind === 'network'
  const isDeriving = phase === 'deriving'
  const isInputDisabled = loading || isRateLimited || (variant === 'unlock' && isNetworkError)
  const isSubmitDisabled = loading || isRateLimited || !email || !masterPassword || isNetworkError

  return (
    <AuthLayout
      variant={variant}
      heading={text.heading}
      subtitle={text.subtitle}
      mainRef={mainRef}
      footer={
        variant === 'login' ? (
          <>
            No account yet? <Link to="/register">Create an account</Link>
          </>
        ) : null
      }
    >
      <form
        onSubmit={handleSubmit}
        className={`auth-form ${p}-form`}
        noValidate
        aria-busy={loading}
      >
        {justRegistered && !error ? (
          <p className={`auth-message auth-message--success ${p}-notice`} role="status">
            Account created. Sign in to unlock your vault.
          </p>
        ) : null}
        {passwordChanged && !error ? (
          <p className={`auth-message auth-message--success ${p}-notice`} role="status">
            {AUTH_MESSAGES.passwordChanged}
          </p>
        ) : null}
        {/* The unknown-outcome guidance stays up after a refused unlock: that
            is exactly when "use the old one" applies. */}
        {lockNotice && (!error || lockNotice === AUTH_MESSAGES.changePasswordUnknown) ? (
          <p className={`auth-message auth-message--info ${p}-notice`} role="status">
            {lockNotice}
          </p>
        ) : null}

        <div className="field">
          <label className={`field__label ${p}-label`} htmlFor="email">
            Email
          </label>
          <input
            id="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`input ${p}-input`}
            placeholder="you@example.test"
            required
            disabled={isInputDisabled}
          />
        </div>

        <div className="field">
          <label className={`field__label ${p}-label`} htmlFor="masterPassword">
            Master password
          </label>
          <input
            ref={masterPasswordRef}
            id="masterPassword"
            type="password"
            autoComplete="off"
            value={masterPassword}
            onChange={(e) => setMasterPassword(e.target.value)}
            className={`input ${p}-input`}
            placeholder="Enter your master password"
            required
            disabled={isInputDisabled}
            aria-describedby={
              error
                ? errorKind === 'rate-limited'
                  ? `${p}-rate-limit-countdown`
                  : `${p}-error`
                : undefined
            }
          />
        </div>

        {isDeriving ? (
          <p
            className={`auth-message auth-message--info ${p}-deriving`}
            id={`${p}-deriving`}
            role="status"
          >
            {AUTH_MESSAGES.deriving}
          </p>
        ) : null}

        {error ? (
          <div className={`auth-message auth-message--danger ${p}-error-container`}>
            <p
              className={`field__error auth-message__error ${p}-error`}
              id={`${p}-error`}
              role="alert"
              aria-live="assertive"
            >
              {error}
            </p>

            {isNetworkError && !isRateLimited && (
              <button
                type="button"
                className={`btn btn--sm ${p}-retry-button`}
                onClick={handleRetry}
                disabled={loading}
              >
                Retry
              </button>
            )}

            {isRateLimited && (
              <p
                className={`auth-message__meta ${p}-rate-limit-countdown`}
                id={`${p}-rate-limit-countdown`}
                aria-live="polite"
              >
                Try again in {formatTime(countdownSeconds)}
              </p>
            )}
          </div>
        ) : null}

        <button
          type="submit"
          className={`btn btn--primary auth-submit ${p}-button`}
          disabled={isSubmitDisabled}
        >
          {loading ? (isDeriving ? 'Deriving key...' : text.busy) : text.submit}
        </button>

        <AuthSecureNote />
      </form>
    </AuthLayout>
  )
}

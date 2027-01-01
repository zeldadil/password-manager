import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  AuthError,
  CRYPTO_UNAVAILABLE_MESSAGE,
  registerAccount,
  type AuthPhase,
} from '../auth/pmV1'
import AuthLayout, { AuthSecureNote } from '../auth/AuthLayout'

/**
 * Account registration on pm-v1 (FE-OPB-1, t_2d3834a5; ADR-008 A §2).
 *
 * `registerAccount` draws `salt`, `verifierSecret` and the vault key from the
 * CSPRNG, derives the keys client-side through `@password-manager/crypto/client`
 * and POSTs the A §2.1 body. The master password never appears in any request.
 * On success the user signs in on /login (two-step unlock); nothing from the
 * registration is kept in memory or storage.
 *
 * t_b60f309d: a 403 (operator set REGISTRATION_ENABLED=false) says registration
 * is closed and keeps the submit disabled; a 429 (per-IP limit) shows the wait
 * from Retry-After, or a generic throttle message without a usable header.
 */

export const REGISTER_MESSAGES = Object.freeze({
  mismatch: 'The master passwords do not match.',
  conflict: 'An account with this email or username already exists.',
  invalid: 'Registration failed — check the email and username.',
  network: 'Network error — please try again.',
  failed: 'Registration failed. Please try again.',
  // 403 (REGISTRATION_ENABLED=false, t_527182b2): no "try again" on purpose.
  closed: 'Registration is closed on this instance. Ask the administrator.',
  // 429 (per-IP limit): N from Retry-After, generic text when it is unusable.
  throttled: 'Too many attempts — wait a moment, then try again.',
  throttledIn: (seconds: number) => `Too many attempts — try again in ${seconds} s.`,
  deriving: 'Deriving your encryption key… This can take a few seconds.',
  cryptoUnavailable: CRYPTO_UNAVAILABLE_MESSAGE,
})

function messageFor(err: unknown): string {
  const kind = err instanceof AuthError ? err.kind : 'protocol'
  switch (kind) {
    case 'conflict':
      return REGISTER_MESSAGES.conflict
    case 'bad-request':
      return REGISTER_MESSAGES.invalid
    case 'registration-closed':
      return REGISTER_MESSAGES.closed
    case 'rate-limited': {
      const seconds = (err as AuthError).retryAfterSec
      return seconds === undefined
        ? REGISTER_MESSAGES.throttled
        : REGISTER_MESSAGES.throttledIn(seconds)
    }
    case 'network':
      return REGISTER_MESSAGES.network
    case 'crypto-unavailable':
      return REGISTER_MESSAGES.cryptoUnavailable
    default:
      return REGISTER_MESSAGES.failed
  }
}

export default function RegisterPage() {
  const navigate = useNavigate()
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)

  const [email, setEmail] = useState('')
  const [username, setUsername] = useState('')
  const [masterPassword, setMasterPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [phase, setPhase] = useState<AuthPhase | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorField, setErrorField] = useState<'identity' | 'password' | null>(null)
  // A 403 means the operator closed registration: the submit stays disabled
  // until the page is reloaded, so the form does not invite a retry.
  const [closed, setClosed] = useState(false)

  // Move focus to the field the error is about (keyboard + screen-reader users).
  useEffect(() => {
    if (!error) return
    if (errorField === 'identity') emailRef.current?.focus()
    else passwordRef.current?.focus()
  }, [error, errorField])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (closed || !email || !username || !masterPassword || !confirmPassword) return

    if (masterPassword !== confirmPassword) {
      setError(REGISTER_MESSAGES.mismatch)
      setErrorField('password')
      setConfirmPassword('')
      return
    }

    setLoading(true)
    setError(null)
    setErrorField(null)

    try {
      await registerAccount({ email, username, masterPassword }, { onPhase: setPhase })
      setEmail('')
      setUsername('')
      setMasterPassword('')
      setConfirmPassword('')
      navigate('/login', { replace: true, state: { registered: true } })
    } catch (err) {
      setError(messageFor(err))
      const kind = err instanceof AuthError ? err.kind : 'protocol'
      if (kind === 'registration-closed') setClosed(true)
      setErrorField(kind === 'conflict' || kind === 'bad-request' ? 'identity' : 'password')
      // Security: drop the typed master password after a failed attempt.
      setMasterPassword('')
      setConfirmPassword('')
    } finally {
      setLoading(false)
      setPhase(null)
    }
  }

  const isDeriving = phase === 'deriving'
  const isSubmitDisabled =
    closed || loading || !email || !username || !masterPassword || !confirmPassword

  return (
    <AuthLayout
      variant="register"
      heading="Create account"
      subtitle="Set up your encrypted vault"
      footer={
        <>
          Already have an account? <Link to="/login">Sign in</Link>
        </>
      }
    >
      <form
        onSubmit={handleSubmit}
        className="auth-form register-form"
        noValidate
        aria-busy={loading}
      >
        <div className="field">
          <label className="field__label register-label" htmlFor="register-email">
            Email
          </label>
          <input
            ref={emailRef}
            id="register-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input register-input"
            placeholder="you@example.test"
            required
            disabled={loading}
            aria-describedby={error && errorField === 'identity' ? 'register-error' : undefined}
          />
        </div>

        <div className="field">
          <label className="field__label register-label" htmlFor="register-username">
            Username
          </label>
          <input
            id="register-username"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="input register-input"
            required
            disabled={loading}
          />
        </div>

        <div className="field">
          <label className="field__label register-label" htmlFor="register-master-password">
            Master password
          </label>
          <input
            ref={passwordRef}
            id="register-master-password"
            type="password"
            autoComplete="off"
            value={masterPassword}
            onChange={(e) => setMasterPassword(e.target.value)}
            className="input register-input"
            required
            disabled={loading}
            aria-describedby={error && errorField === 'password' ? 'register-error' : undefined}
          />
        </div>

        <div className="field">
          <label className="field__label register-label" htmlFor="register-confirm-password">
            Confirm master password
          </label>
          <input
            id="register-confirm-password"
            type="password"
            autoComplete="off"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="input register-input"
            required
            disabled={loading}
          />
        </div>

        {isDeriving ? (
          <p
            className="auth-message auth-message--info register-deriving"
            id="register-deriving"
            role="status"
          >
            {REGISTER_MESSAGES.deriving}
          </p>
        ) : null}

        {error ? (
          <div className="auth-message auth-message--danger">
            <p
              className="field__error auth-message__error register-error"
              id="register-error"
              role="alert"
              aria-live="assertive"
            >
              {error}
            </p>
          </div>
        ) : null}

        <button
          type="submit"
          className="btn btn--primary auth-submit register-button"
          disabled={isSubmitDisabled}
        >
          {loading ? (isDeriving ? 'Deriving key...' : 'Creating account...') : 'Create account'}
        </button>

        <AuthSecureNote />
      </form>
    </AuthLayout>
  )
}

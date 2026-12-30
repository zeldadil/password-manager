import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useSession } from '../auth/SessionProvider'
import { useLock } from '../auth/useLock'
import {
  AuthError,
  CRYPTO_UNAVAILABLE_MESSAGE,
  changeMasterPassword,
  type AuthPhase,
} from '../auth/pmV1'

/**
 * Master-password change on pm-v1 (FE-OPB-2, t_a2cc6e9c; ADR-008 B §1–§5, C §6).
 *
 * `changeMasterPassword` derives the old and the new key material client-side,
 * re-wraps the vault key with `rewrapVaultKey` (architect decision on
 * t_a2cc6e9c) and sends the single C §6 request. Neither master password nor
 * any key is ever sent: only the old/new proofs, the new verifierSecret and
 * the re-wrapped (still encrypted) vault key.
 *
 * On success the server has already revoked every token of the account
 * (token_gen, B §5): the session is dropped locally and the user is sent to
 * /unlock to unlock with the new password.
 *
 * The typed passwords live in component state only and are cleared after every
 * attempt; nothing is persisted or logged. Every 401 — and a wrong current
 * password detected locally by the re-wrap — shows one fixed message.
 *
 * Client-side bound (ADR-008 C §10, decision t_09a57d85, t_5ab15091): a wrong
 * current password fails locally and is never counted by the server lockout.
 * After MAX_LOCAL_CURRENT_PASSWORD_FAILURES consecutive local failures in the
 * session, the session is locked (useLock) and the user must unlock again,
 * which the server does count. The count lives in the SessionProvider (memory
 * only), so leaving and re-opening this page does not reset it; a successful
 * change or a new unlock does. If the change request was sent but its reply was
 * lost or malformed, the outcome is unknown: the page never says "not changed",
 * it locks the session and the unlock screen explains what to do.
 */

/** C §10: consecutive local wrong-current-password failures before the lock. */
export const MAX_LOCAL_CURRENT_PASSWORD_FAILURES = 3

export const CHANGE_PASSWORD_MESSAGES = Object.freeze({
  explainer:
    'After the change you will be signed out on every device and must unlock again with the new master password.',
  mismatch: 'The new master passwords do not match.',
  invalid: 'The current master password is incorrect.',
  throttled: 'Too many attempts. Please wait a minute and try again.',
  network: 'Network error — please try again.',
  failed: 'The master password could not be changed. Please try again.',
  deriving: 'Deriving your encryption keys… This can take a few seconds.',
  cryptoUnavailable: CRYPTO_UNAVAILABLE_MESSAGE,
  noAccount: 'To change your master password, lock the vault and unlock it again first.',
})

type ErrorField = 'current' | 'new'

function messageFor(err: unknown): string {
  const kind = err instanceof AuthError ? err.kind : 'protocol'
  switch (kind) {
    case 'invalid-credentials':
    case 'wrong-current-password':
      return CHANGE_PASSWORD_MESSAGES.invalid
    case 'rate-limited':
      return CHANGE_PASSWORD_MESSAGES.throttled
    case 'network':
      return CHANGE_PASSWORD_MESSAGES.network
    case 'crypto-unavailable':
      return CHANGE_PASSWORD_MESSAGES.cryptoUnavailable
    default:
      return CHANGE_PASSWORD_MESSAGES.failed
  }
}

const ERROR_ID = 'change-password-error'

export default function ChangePasswordPage() {
  const session = useSession()
  const lock = useLock()
  const currentRef = useRef<HTMLInputElement>(null)
  const newRef = useRef<HTMLInputElement>(null)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [phase, setPhase] = useState<AuthPhase | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorField, setErrorField] = useState<ErrorField | null>(null)

  // Move focus to the field the error is about (keyboard + screen-reader users).
  useEffect(() => {
    if (!error) return
    if (errorField === 'new') newRef.current?.focus()
    else currentRef.current?.focus()
  }, [error, errorField])

  function clearFields() {
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const { account } = session
    if (!account || !currentPassword || !newPassword || !confirmPassword) return

    if (newPassword !== confirmPassword) {
      setError(CHANGE_PASSWORD_MESSAGES.mismatch)
      setErrorField('new')
      setConfirmPassword('')
      return
    }

    setLoading(true)
    setError(null)
    setErrorField(null)
    try {
      await changeMasterPassword(
        { account, oldMasterPassword: currentPassword, newMasterPassword: newPassword },
        { onPhase: setPhase },
      )
      clearFields()
      session.resetChangePasswordFailures()
      // Every token is revoked server-side (B §5): end the session locally and
      // send the user to unlock with the new password.
      await session.endAfterPasswordChange()
    } catch (err) {
      // Security: drop every typed password after a failed attempt.
      clearFields()
      const kind = err instanceof AuthError ? err.kind : null
      if (kind === 'outcome-unknown') {
        // The server may have committed the change (C §10): never say "not
        // changed". Lock; the unlock screen says which password to try.
        await lock({ changePasswordLocked: 'outcome-unknown' })
        return
      }
      if (
        kind === 'wrong-current-password' &&
        session.recordChangePasswordFailure() >= MAX_LOCAL_CURRENT_PASSWORD_FAILURES
      ) {
        // Local guesses are not counted by the server: hand over to unlock,
        // which is (C §10).
        await lock({ changePasswordLocked: 'too-many-attempts' })
        return
      }
      setError(messageFor(err))
      setErrorField('current')
    } finally {
      setLoading(false)
      setPhase(null)
    }
  }

  if (!session.account) {
    return (
      <div className="change-password-page">
        <h1 className="change-password-heading">Change master password</h1>
        <p className="change-password-notice">{CHANGE_PASSWORD_MESSAGES.noAccount}</p>
        <p>
          <Link to="/settings">Back to settings</Link>
        </p>
      </div>
    )
  }

  const isDeriving = phase === 'deriving'
  const isSubmitDisabled = loading || !currentPassword || !newPassword || !confirmPassword
  const describedBy = (field: ErrorField) => (error && errorField === field ? ERROR_ID : undefined)
  const invalid = (field: ErrorField) => (error && errorField === field ? true : undefined)

  return (
    <div className="change-password-page">
      <form
        onSubmit={handleSubmit}
        className="change-password-form"
        noValidate
        aria-busy={loading}
        aria-labelledby="change-password-heading"
      >
        <h1 className="change-password-heading" id="change-password-heading">
          Change master password
        </h1>
        <p className="change-password-explainer" id="change-password-explainer">
          {CHANGE_PASSWORD_MESSAGES.explainer}
        </p>

        <label className="change-password-label" htmlFor="change-password-current">
          Current master password
        </label>
        <input
          ref={currentRef}
          id="change-password-current"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          className="change-password-input"
          required
          disabled={loading}
          aria-invalid={invalid('current')}
          aria-describedby={describedBy('current')}
        />

        <label className="change-password-label" htmlFor="change-password-new">
          New master password
        </label>
        <input
          ref={newRef}
          id="change-password-new"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          className="change-password-input"
          required
          disabled={loading}
          aria-invalid={invalid('new')}
          aria-describedby={describedBy('new')}
        />

        <label className="change-password-label" htmlFor="change-password-confirm">
          Confirm new master password
        </label>
        <input
          id="change-password-confirm"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          className="change-password-input"
          required
          disabled={loading}
        />

        {isDeriving ? (
          <p className="change-password-deriving" role="status">
            {CHANGE_PASSWORD_MESSAGES.deriving}
          </p>
        ) : null}

        {error ? (
          <p className="change-password-error" id={ERROR_ID} role="alert">
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          className="form-button form-button--primary change-password-button"
          disabled={isSubmitDisabled}
        >
          {loading ? (isDeriving ? 'Deriving keys...' : 'Changing...') : 'Change master password'}
        </button>
      </form>
    </div>
  )
}

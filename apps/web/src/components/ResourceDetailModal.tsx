/** @license
 * Resource detail modal — FE-003d (t_79831815).
 *
 * Shows a resource's plaintext metadata (name, username, URI, description,
 * type, timestamps), a "Reveal" button that fetches the resource and decrypts
 * its secret client-side, and copy buttons for the username, the URI and the
 * password.
 *
 * Crypto (ADR-010): the secret is decrypted with `decryptResourceSecret` from
 * `@password-manager/crypto/client`, under the session's unwrapped vault key
 * (ADR-008 A §3.2), bound to this resource id (AAD, ADR-010 §4). This file
 * never calls AES-GCM itself (ADR-010 §8). Any failure surfaces as one generic
 * message, with no detail and no partial plaintext (ADR-010 §7, SEC-001 D5).
 *
 * Secret lifetime (SEC-001, AR-2):
 *  - Reveal and Copy password fetch GET /resources/:id at click time; the
 *    metadata query keeps only the plaintext metadata, so the query cache never
 *    holds the secret triple, and never the plaintext.
 *  - The decrypted password lives in this component's state only: never in Web
 *    Storage, the query cache, a log line or the URL. Copy password without a
 *    prior Reveal keeps it in a local variable and never renders it.
 *  - It is dropped on Hide, on close (unmount), and as soon as the session's
 *    vault key goes away (lock, sign-out, expiry). A decryption that completes
 *    after the key changed, or after the modal closed, is discarded.
 *  - The revealed value is marked `translate="no"` (browser translation would
 *    send it to a third party) and sits outside any live region, so assistive
 *    technology reads it on demand and never announces it.
 *  - A JavaScript string cannot be zeroed: SEC-001 D6 accepts that limitation.
 *    This component promises no more than dropping its references.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { decryptResourceSecret } from '@password-manager/crypto/client'
import { useSession } from '../auth/SessionProvider'
import { useSessionRequest } from '../auth/useSessionRequest'
import {
  DELETE_MESSAGES,
  canDeleteResource,
  deleteResource,
  forgetDeletedResource,
} from '../api/resourceDelete'
import { overlayRow, useResourceSaveStore } from '../stores/resourceSaveStore'
import DeleteResourceDialog from './DeleteResourceDialog'
import './ResourceDetailModal.css'

/** Fields of GET /api/v1/resources/:id this modal reads (ADR-004 Resource). */
interface ResourceDto {
  id: string
  name: string
  username: string | null
  uri: string | null
  description: string | null
  type: string
  secretCiphertext: string
  secretIv: string
  secretTag: string
  createdAt: string
  updatedAt: string
}

/** Plaintext metadata only — what the query cache may hold. */
export interface ResourceMetadata {
  id: string
  name: string
  username: string | null
  uri: string | null
  description: string | null
  type: string
  createdAt: string
  updatedAt: string
}

/** Drop the secret triple: it must not reach the query cache. */
function toMetadata(dto: ResourceDto): ResourceMetadata {
  return {
    id: dto.id,
    name: dto.name,
    username: dto.username ?? null,
    uri: dto.uri ?? null,
    description: dto.description ?? null,
    type: dto.type,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
  }
}

/** Resource types of ADR-004, as shown to the user. */
const TYPE_LABELS: Readonly<Record<string, string>> = {
  'password-and-description': 'Password and description',
  'username-password-uri': 'Username, password, URI',
}

export const SECRET_MESSAGES = Object.freeze({
  load: 'Could not load the password. Try again.',
  decrypt: 'Could not decrypt this password.',
  clipboard: 'Could not copy to the clipboard.',
  noKey: 'Unlock your vault to reveal or copy the password.',
})

type SecretFailure = 'load' | 'decrypt'

class SecretError extends Error {
  readonly kind: SecretFailure
  constructor(kind: SecretFailure) {
    super(kind)
    this.kind = kind
  }
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function formatDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

async function writeClipboard(text: string): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard
  if (!clipboard) throw new Error('clipboard unavailable')
  await clipboard.writeText(text)
}

export interface ResourceDetailModalProps {
  /** Id of the resource to show (canonical UUID; also the decryption AAD). */
  resourceId: string
  /** Called on Close, Escape or a click on the backdrop. */
  onClose: () => void
  /**
   * Called once the entry has been deleted from this window (t_21e1cd4b),
   * instead of `onClose`. The window has already updated the cached lists and
   * queued the "… was deleted." announcement; the caller closes it and moves
   * the focus (the row that opened it is gone).
   */
  onDeleted?: () => void
}

export default function ResourceDetailModal({
  resourceId,
  onClose,
  onDeleted,
}: ResourceDetailModalProps) {
  const { vaultKey } = useSession()
  const sessionRequest = useSessionRequest()
  const queryClient = useQueryClient()
  const resourcePath = `/resources/${encodeURIComponent(resourceId)}`

  const metadata = useQuery({
    queryKey: ['resource-metadata', resourceId],
    queryFn: async () => toMetadata(await sessionRequest((c) => c.get<ResourceDto>(resourcePath))),
    refetchInterval: false,
  })

  const [revealed, setRevealed] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')

  // The key a pending decryption must still match when it completes, and
  // whether the modal is still open. Updated after each commit.
  const keyRef = useRef<CryptoKey | null>(vaultKey)
  const openRef = useRef(true)

  useEffect(() => {
    keyRef.current = vaultKey
    // The key changed (lock, sign-out, expiry, new unlock): whatever was
    // decrypted under the previous session must not stay on screen.
    setRevealed(null)
    setPending(false)
  }, [vaultKey])

  useEffect(() => {
    openRef.current = true
    return () => {
      openRef.current = false
    }
  }, [])

  /** Fetch the resource now and decrypt its password under `key`. */
  const decryptNow = useCallback(
    async (key: CryptoKey): Promise<string> => {
      let dto: ResourceDto
      try {
        dto = await sessionRequest((c) => c.get<ResourceDto>(resourcePath))
      } catch {
        throw new SecretError('load')
      }
      try {
        const payload = await decryptResourceSecret(key, resourceId, {
          ciphertext: dto.secretCiphertext,
          iv: dto.secretIv,
          tag: dto.secretTag,
        })
        return payload.password
      } catch {
        // ADR-010 §7: one generic error, whatever the cause.
        throw new SecretError('decrypt')
      }
    },
    [resourceId, resourcePath, sessionRequest],
  )

  /** True while the result of a decryption started under `key` may be used. */
  const stillValid = useCallback((key: CryptoKey) => openRef.current && keyRef.current === key, [])

  const handleReveal = useCallback(async () => {
    const key = vaultKey
    if (!key) return
    setError(null)
    setNotice('')
    setPending(true)
    try {
      const password = await decryptNow(key)
      if (stillValid(key)) setRevealed(password)
    } catch (e) {
      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, decryptNow, stillValid])

  const handleHide = useCallback(() => {
    setRevealed(null)
  }, [])

  const copyText = useCallback(async (text: string, done: string) => {
    setError(null)
    setNotice('')
    try {
      await writeClipboard(text)
      if (openRef.current) setNotice(done)
    } catch {
      if (openRef.current) setError(SECRET_MESSAGES.clipboard)
    }
  }, [])

  const handleCopyPassword = useCallback(async () => {
    const key = vaultKey
    if (!key) return
    if (revealed !== null) {
      await copyText(revealed, 'Password copied.')
      return
    }
    setError(null)
    setNotice('')
    setPending(true)
    try {
      // Decrypted for the clipboard only: kept in this local, never rendered.
      const password = await decryptNow(key)
      if (stillValid(key)) await copyText(password, 'Password copied.')
    } catch (e) {
      if (stillValid(key)) setError(SECRET_MESSAGES[e instanceof SecretError ? e.kind : 'decrypt'])
    } finally {
      if (stillValid(key)) setPending(false)
    }
  }, [vaultKey, revealed, decryptNow, copyText, stillValid])

  // ── Dialog behaviour: initial focus, focus restore, Escape, focus trap ────
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  // The delete confirmation (t_21e1cd4b) is open over this window: it owns
  // the keyboard until it closes.
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  // While the confirmation is open this window is inert: out of the
  // accessibility tree and unfocusable (React 18 has no `inert` prop). A
  // layout effect, so the window is live again before the confirmation's
  // unmount (a passive effect) gives the focus back to the Delete button.
  useLayoutEffect(() => {
    dialogRef.current?.toggleAttribute('inert', confirmingDelete)
  }, [confirmingDelete])

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    return () => {
      if (opener && opener.isConnected) opener.focus()
    }
  }, [])

  useEffect(() => {
    if (confirmingDelete) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, confirmingDelete])

  const handleTrapKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !dialogRef.current) return
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE))
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  const handleBackdrop = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === e.currentTarget) onClose()
    },
    [onClose],
  )

  // FE-003i: a pending optimistic edit is shown here too (metadata only).
  const pendingEdits = useResourceSaveStore((s) => s.pending)
  const data = metadata.data ? overlayRow(metadata.data, pendingEdits) : undefined
  const title = data?.name ?? 'Resource'
  const noKey = vaultKey === null

  // ── Delete (t_21e1cd4b) ─────────────────────────────────────────────────
  const handleConfirmDelete = useCallback(async () => {
    // The name announced is the one shown in this window's title.
    const name = title
    const { generation } = useResourceSaveStore.getState()
    await sessionRequest((c) => deleteResource(c, resourceId))
    // The session that asked for it ended meanwhile (lock, sign-out, expiry):
    // nothing may name the entry to whoever unlocks next (SEC-001 D6).
    if (useResourceSaveStore.getState().generation !== generation) return
    // Drop any decrypted password before the window goes away.
    setRevealed(null)
    useResourceSaveStore.getState().announce(DELETE_MESSAGES.deleted(name))
    if (onDeleted) onDeleted()
    else onClose()
    void forgetDeletedResource(queryClient, resourceId)
  }, [title, sessionRequest, resourceId, onDeleted, onClose, queryClient])

  const handleCancelDelete = useCallback(() => {
    setConfirmingDelete(false)
  }, [])

  return (
    <>
      <div
        className={
          confirmingDelete
            ? 'resource-detail-overlay resource-detail-overlay--behind'
            : 'resource-detail-overlay'
        }
        onMouseDown={handleBackdrop}
      >
        <div
          ref={dialogRef}
          className="card card--overlay resource-detail"
          role="dialog"
          aria-modal="true"
          aria-labelledby="resource-detail-title"
          onKeyDown={handleTrapKeyDown}
        >
          <div className="resource-detail__header">
            <h2 id="resource-detail-title" className="resource-detail__title">
              {title}
            </h2>
            <button ref={closeRef} type="button" className="btn btn--sm" onClick={onClose}>
              Close
            </button>
          </div>

          {metadata.isLoading ? (
            <p className="resource-detail__loading" role="status">
              Loading resource…
            </p>
          ) : metadata.error || !data ? (
            <div className="resource-detail__error" role="alert">
              <p>Could not load this resource.</p>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  metadata.refetch().catch(() => {})
                }}
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              <dl className="resource-detail__fields">
                <Field
                  label="Username"
                  value={data.username}
                  copyLabel="Copy username"
                  onCopy={copyText}
                  copiedNotice="Username copied."
                />
                <Field
                  label="URI"
                  value={data.uri}
                  copyLabel="Copy URI"
                  onCopy={copyText}
                  copiedNotice="URI copied."
                />

                <div className="resource-detail__row">
                  <dt className="resource-detail__label">Password</dt>
                  <dd className="resource-detail__value" translate="no">
                    {revealed !== null ? (
                      <code className="resource-detail__secret notranslate" translate="no">
                        {revealed}
                      </code>
                    ) : (
                      <span className="resource-detail__masked">
                        <span aria-hidden="true">••••••••</span>
                        <span className="resource-detail__sr-only">Password hidden</span>
                      </span>
                    )}
                    <span className="resource-detail__actions">
                      {revealed !== null ? (
                        <button type="button" className="btn btn--sm" onClick={handleHide}>
                          Hide password
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={handleReveal}
                          disabled={noKey || pending}
                          aria-describedby={noKey ? 'resource-detail-nokey' : undefined}
                        >
                          Reveal password
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={handleCopyPassword}
                        disabled={noKey || pending}
                        aria-describedby={noKey ? 'resource-detail-nokey' : undefined}
                      >
                        Copy password
                      </button>
                    </span>
                    {noKey ? (
                      <p id="resource-detail-nokey" className="resource-detail__hint">
                        {SECRET_MESSAGES.noKey}
                      </p>
                    ) : null}
                  </dd>
                </div>

                <div className="resource-detail__row">
                  <dt className="resource-detail__label">Description</dt>
                  <dd className="resource-detail__value resource-detail__description">
                    {data.description || <span className="resource-detail__empty">—</span>}
                  </dd>
                </div>
                <div className="resource-detail__row">
                  <dt className="resource-detail__label">Type</dt>
                  <dd className="resource-detail__value">{TYPE_LABELS[data.type] ?? data.type}</dd>
                </div>
                <div className="resource-detail__row">
                  <dt className="resource-detail__label">Created</dt>
                  <dd className="resource-detail__value">
                    <time dateTime={data.createdAt}>{formatDate(data.createdAt)}</time>
                  </dd>
                </div>
                <div className="resource-detail__row">
                  <dt className="resource-detail__label">Last updated</dt>
                  <dd className="resource-detail__value">
                    <time dateTime={data.updatedAt}>{formatDate(data.updatedAt)}</time>
                  </dd>
                </div>
              </dl>

              {pending ? (
                <p className="resource-detail__hint" role="status">
                  Decrypting…
                </p>
              ) : null}
              {error ? (
                <p className="resource-detail__error" role="alert">
                  {error}
                </p>
              ) : null}
              <p className="resource-detail__notice" role="status" aria-live="polite">
                {notice}
              </p>
              {canDeleteResource(data) ? (
                <div className="resource-detail__footer">
                  <button
                    type="button"
                    className="btn btn--danger"
                    aria-haspopup="dialog"
                    onClick={() => setConfirmingDelete(true)}
                  >
                    Delete
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
      {/* A sibling of the window's overlay, not inside it. While it is open the
        window steps back (--behind: hidden, no second dim), so the
        confirmation is the only dialog on screen. */}
      {confirmingDelete && data ? (
        <DeleteResourceDialog
          resourceName={data.name}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
        />
      ) : null}
    </>
  )
}

interface FieldProps {
  label: string
  value: string | null
  copyLabel: string
  copiedNotice: string
  onCopy: (text: string, done: string) => Promise<void>
}

/** One plaintext metadata row with its copy button (hidden when empty). */
function Field({ label, value, copyLabel, copiedNotice, onCopy }: FieldProps) {
  return (
    <div className="resource-detail__row">
      <dt className="resource-detail__label">{label}</dt>
      <dd className="resource-detail__value">
        {value ? (
          <>
            <span className="resource-detail__text">{value}</span>
            <span className="resource-detail__actions">
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  void onCopy(value, copiedNotice)
                }}
              >
                {copyLabel}
              </button>
            </span>
          </>
        ) : (
          <span className="resource-detail__empty">—</span>
        )}
      </dd>
    </div>
  )
}

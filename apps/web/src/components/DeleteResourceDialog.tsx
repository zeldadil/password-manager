/** @license
 * Confirmation before deleting a vault entry — t_21e1cd4b.
 *
 * Opened by the Delete button of the detail window (ResourceDetailModal) and of
 * the edit form (ResourceForm). It names the entry, says what happens, and asks
 * for an explicit "Delete" click; the safe choice (Cancel) has the focus when
 * it opens, so a stray Enter cancels.
 *
 * Keyboard (WCAG 2.1.1, 2.4.3): Tab / Shift+Tab stay inside the dialog; Escape
 * cancels; on cancel the focus goes back to whatever opened the dialog. While
 * the DELETE is in flight both buttons are disabled and Escape is ignored: the
 * request cannot be called back, so the dialog waits for its answer.
 *
 * `onConfirm` sends the DELETE. When it rejects, the dialog stays open and
 * shows why (`describeDeleteError`: 403, 404, no reply…), so nothing the user
 * was doing is lost; they can retry or cancel. When it resolves, the caller
 * closes the dialog (and usually the screen behind it).
 *
 * Keyboard events are stopped here: the detail window behind listens for
 * Escape on the document and traps Tab itself, and must not react while this
 * dialog is open.
 *
 * AR-2: metadata only (the entry's name); no secret is read or shown.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { describeDeleteError } from '../api/resourceDelete'
import './DeleteResourceDialog.css'

export interface DeleteResourceDialogProps {
  /** The entry's name, as the user sees it. */
  resourceName: string
  /** Sends the DELETE; a rejection is shown in the dialog. */
  onConfirm: () => Promise<unknown>
  /** Cancel, Escape or a click on the backdrop. */
  onCancel: () => void
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled])'

export default function DeleteResourceDialog({
  resourceName,
  onConfirm,
  onCancel,
}: DeleteResourceDialogProps) {
  const uid = `delete-resource-${useId().replace(/:/g, '')}`
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const mounted = useRef(true)
  // Whatever had the focus when the dialog opened, read during the first
  // render: by the time effects run, the screen behind may already be inert
  // (the detail window), which drops its focus.
  const [opener] = useState(() => document.activeElement as HTMLElement | null)

  // Focus Cancel on open; give the focus back to the opener on unmount if it
  // is still on the page (after a successful delete it usually is not).
  useEffect(() => {
    mounted.current = true
    cancelRef.current?.focus()
    return () => {
      mounted.current = false
      if (opener && opener !== document.body && opener.isConnected) opener.focus()
    }
  }, [opener])

  const cancel = useCallback(() => {
    if (!pending) onCancel()
  }, [pending, onCancel])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      e.stopPropagation()
      if (e.key === 'Escape') {
        e.preventDefault()
        cancel()
        return
      }
      const box = boxRef.current
      if (e.key !== 'Tab' || !box) return
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE))
      if (items.length === 0) {
        // Everything is disabled while the request runs: keep focus here.
        e.preventDefault()
        box.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (e.shiftKey && (active === first || !box.contains(active) || active === box)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (active === last || !box.contains(active) || active === box)) {
        e.preventDefault()
        first.focus()
      }
    },
    [cancel],
  )

  const confirm = useCallback(async () => {
    if (pending) return
    // The buttons are about to be disabled: keep the focus inside the dialog
    // (a disabled button drops it to the document body).
    boxRef.current?.focus()
    setPending(true)
    setError(null)
    try {
      await onConfirm()
    } catch (err) {
      if (mounted.current) setError(describeDeleteError(err, resourceName))
    } finally {
      if (mounted.current) setPending(false)
    }
  }, [pending, onConfirm, resourceName])

  // Back on the Delete button after a failure (it was disabled meanwhile).
  const deleteRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (error !== null && !pending) deleteRef.current?.focus()
  }, [error, pending])

  return (
    <div
      className="delete-resource-overlay"
      onMouseDown={(e) => {
        e.stopPropagation()
        if (e.target === e.currentTarget) cancel()
      }}
    >
      <div
        ref={boxRef}
        className="card card--overlay delete-resource-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${uid}-title`}
        aria-describedby={`${uid}-desc`}
        aria-busy={pending || undefined}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <h2 id={`${uid}-title`} className="delete-resource-dialog__title">
          Delete “{resourceName}”?
        </h2>
        <p id={`${uid}-desc`} className="delete-resource-dialog__text">
          The entry “{resourceName}” and its password will be removed from your vault. You cannot
          undo this from the web app.
        </p>
        {error !== null ? (
          <p className="delete-resource-dialog__error" role="alert">
            {error}
          </p>
        ) : null}
        {pending ? (
          <p className="delete-resource-dialog__status" role="status">
            Deleting…
          </p>
        ) : null}
        <div className="delete-resource-dialog__actions">
          <button
            ref={cancelRef}
            type="button"
            className="btn btn--ghost"
            onClick={cancel}
            disabled={pending}
          >
            Cancel
          </button>
          <button
            ref={deleteRef}
            type="button"
            className="btn btn--danger"
            onClick={() => void confirm()}
            disabled={pending}
          >
            {pending ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  )
}

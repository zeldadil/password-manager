/** @fileoverview Create / Rename folder dialog — small modal for folder name input.
 *
 * FE-003g. Used for both creating a subfolder (pre-filled "New folder") and
 * renaming an existing folder (pre-filled with current name). A single dialog
 * keeps the UX consistent and the code small.
 *
 * The caller passes `initialName` and `onConfirm` — the dialog calls
 * `onConfirm(name)` when the user submits a non-empty trimmed name, or
 * `onClose` if they cancel/click outside/close.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

export interface FolderNameDialogProps {
  /** Dialog title — e.g. "Create folder" or "Rename folder". */
  title: string
  /** Initial (pre-filled) name. */
  initialName: string
  /** Called on submit with the trimmed name (guaranteed non-empty by the dialog). */
  onConfirm: (name: string) => void
  /** Called on cancel / outside click / Escape. */
  onClose: () => void
  /** Called when the user types in the input — receives the current raw value. */
  onChange?: (value: string) => void
}

export default function FolderNameDialog({
  title,
  initialName,
  onConfirm,
  onClose,
  onChange,
}: FolderNameDialogProps) {
  const [name, setName] = useState(initialName.trim())
  const inputRef = useRef<HTMLInputElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  // Focus the input on mount; on unmount, give focus back to whatever had it
  // when the dialog opened, if that element is still on the page (t_a79d6edc).
  // A caller whose opener goes away with the dialog (the folder actions menu)
  // restores focus itself.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    inputRef.current?.focus()
    inputRef.current?.select()
    return () => {
      if (opener && opener !== document.body && opener.isConnected) opener.focus()
    }
  }, [])

  // Modal focus trap (WCAG 2.4.3, aria-modal): Tab and Shift+Tab cycle through
  // the dialog's own controls and never reach the page behind it.
  const handleTrapKeyDown = useCallback((e: React.KeyboardEvent) => {
    const box = contentRef.current
    if (e.key !== 'Tab' || !box) return
    const stops = Array.from(
      box.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])'),
    )
    if (stops.length === 0) return
    const first = stops[0]
    const last = stops[stops.length - 1]
    const current = document.activeElement
    if (e.shiftKey && (current === first || !box.contains(current))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (current === last || !box.contains(current))) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  // Close on Escape anywhere in the document while the dialog is open.
  useEffect(() => {
    const handleDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    document.addEventListener('keydown', handleDocKeyDown)
    return () => document.removeEventListener('keydown', handleDocKeyDown)
  }, [onClose])

  const handleSubmit = useCallback(() => {
    const trimmed = name.trim()
    if (trimmed) {
      onConfirm(trimmed)
    }
  }, [name, onConfirm])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        handleSubmit()
      }
    },
    [handleSubmit],
  )

  // Close on click on the overlay backdrop (clicking the dialog content itself does not close).
  const handleOverlayClick = useCallback(
    (e: React.MouseEvent) => {
      if (overlayRef.current) {
        // Don't close if the click landed inside the dialog content box.
        const contentBox = overlayRef.current.querySelector('.folder-name-dialog')
        if (!contentBox || !contentBox.contains(e.target as Node)) {
          onClose()
        }
      }
    },
    [onClose],
  )

  const handleInputChange = useCallback(
    (value: string) => {
      setName(value)
      onChange?.(value)
    },
    [onChange],
  )

  return (
    <div
      className="folder-name-dialog-overlay"
      ref={overlayRef}
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-name-dialog-title"
      tabIndex={-1}
      onKeyDown={handleTrapKeyDown}
    >
      <div className="card card--overlay folder-name-dialog" role="document" ref={contentRef}>
        <h2 id="folder-name-dialog-title" className="folder-name-dialog__title">
          {title}
        </h2>
        <div className="field folder-name-dialog__field">
          <label className="field__label" htmlFor="folder-name-input">
            Name
          </label>
          <input
            ref={inputRef}
            id="folder-name-input"
            className="input"
            type="text"
            value={name}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleKeyDown}
            maxLength={255}
            autoComplete="off"
            spellCheck="false"
            aria-describedby="folder-name-dialog-hint"
          />
          <p id="folder-name-dialog-hint" className="field__hint">
            {name.length}/255 characters
          </p>
        </div>
        <div className="folder-name-dialog__actions">
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={handleSubmit}
            disabled={name.trim().length === 0}
          >
            {title.startsWith('Rename') ? 'Rename' : 'Create'}
          </button>
        </div>
      </div>
    </div>
  )
}

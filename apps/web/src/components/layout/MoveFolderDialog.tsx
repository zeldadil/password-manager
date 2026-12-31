/** @fileoverview "Move…" destination picker for a folder (t_76129850).
 *
 * Decision t_60cc8404: "Move…" — in the sidebar folder actions menu and on the
 * Folders screen — opens this modal dialog to choose where the folder goes.
 * Drag-and-drop in the tree stays as a shortcut, but it is no longer the only
 * way to re-parent a folder (WCAG 2.1.1 Keyboard, 2.5.7 Dragging Movements).
 *
 * The destinations are a native radio group: "Vault root" and every folder in
 * tree order (indented by depth), minus the folder itself and its descendants
 * — moving a folder under itself would create a cycle. The current location is
 * checked when the dialog opens and labelled "(current location)".
 *
 * Keyboard: focus starts on the checked radio; the arrow keys choose, Enter or
 * the Move button confirms, Escape cancels, Tab / Shift+Tab stay inside the
 * dialog. Pointer: one click on a destination, one click on Move.
 *
 * `onConfirm(parentId)` performs the move (folder API). While it runs the
 * Move button is disabled; when it rejects, the error is shown inside the
 * dialog, which stays open so the user can pick another destination or cancel.
 * On success the dialog closes through `onClose`.
 *
 * AR-2: folders carry non-secret metadata only (name, parentId).
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { FOLDER_MESSAGES, folderErrorMessage } from '../../hooks/useFolders'
import { moveTargets } from './moveTargets'
import type { FolderNode } from './types'

/** Radio value of the vault root (`parentId: null`). */
const ROOT_VALUE = ''

export interface MoveFolderDialogProps {
  /** Every folder of the vault. */
  folders: readonly FolderNode[]
  /** The folder being moved. */
  folder: FolderNode
  /** Moves the folder under `parentId` (`null` = vault root); a rejection is shown in the dialog. */
  onConfirm: (parentId: string | null) => Promise<unknown> | void
  /** Called on Cancel / Escape / backdrop click, and after a successful move. */
  onClose: () => void
}

export default function MoveFolderDialog({
  folders,
  folder,
  onConfirm,
  onClose,
}: MoveFolderDialogProps) {
  const uid = `move-folder-${useId().replace(/:/g, '')}`
  const targets = useMemo(() => moveTargets(folders, folder.id), [folders, folder.id])
  const current = folder.parentId ?? ROOT_VALUE
  const [selected, setSelected] = useState<string>(current)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)

  // Focus the checked destination on mount; on unmount, give focus back to
  // whatever had it when the dialog opened, if it is still on the page (the
  // Folders screen's Move… button). The sidebar tree restores focus itself:
  // the menu item that opened the dialog is gone by then.
  useEffect(() => {
    mounted.current = true
    const opener = document.activeElement as HTMLElement | null
    const radios = contentRef.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]')
    const checked = Array.from(radios ?? []).find((radio) => radio.checked)
    ;(checked ?? radios?.[0])?.focus()
    return () => {
      mounted.current = false
      if (opener && opener !== document.body && opener.isConnected) opener.focus()
    }
  }, [])

  // Escape anywhere in the document cancels.
  useEffect(() => {
    const handleDocKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleDocKeyDown)
    return () => document.removeEventListener('keydown', handleDocKeyDown)
  }, [onClose])

  // Modal focus trap (WCAG 2.4.3, aria-modal): Tab and Shift+Tab cycle through
  // the dialog's own tab stops. A radio group is ONE stop (its checked radio).
  const handleTrapKeyDown = useCallback((e: React.KeyboardEvent) => {
    const box = contentRef.current
    if (e.key !== 'Tab' || !box) return
    const radios = Array.from(box.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    const groupStop = radios.find((radio) => radio.checked) ?? radios[0]
    const stops = [
      ...(groupStop ? [groupStop] : []),
      ...Array.from(box.querySelectorAll<HTMLElement>('button:not([disabled])')),
    ]
    if (stops.length === 0) return
    const first = stops[0]
    const last = stops[stops.length - 1]
    const active = document.activeElement
    // Any radio counts as the group's stop (focus can sit on an unchecked one).
    const onFirst =
      active === first || (first === groupStop && radios.includes(active as HTMLInputElement))
    if (e.shiftKey && (onFirst || !box.contains(active))) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && (active === last || !box.contains(active))) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      if (pending || selected === current) return
      setPending(true)
      setError(null)
      try {
        await onConfirm(selected === ROOT_VALUE ? null : selected)
        if (mounted.current) onClose()
      } catch (err) {
        if (mounted.current) setError(folderErrorMessage(err, FOLDER_MESSAGES.moveFailed))
      } finally {
        if (mounted.current) setPending(false)
      }
    },
    [pending, selected, current, onConfirm, onClose],
  )

  const option = (
    index: number,
    value: string,
    name: string,
    depth: number,
    parentPath: string,
  ) => {
    const isCurrent = value === current
    // Explicit id/for (besides the wrapping label): one unambiguous label per radio.
    const id = `${uid}-option-${index}`
    return (
      <li key={value === ROOT_VALUE ? '<root>' : value} className="move-folder-dialog__item">
        <label
          htmlFor={id}
          className="move-folder-dialog__option"
          // Indentation shows the tree; same CSSOM style prop as FolderTree rows.
          style={{ paddingLeft: `${depth * 16 + 8}px` }}
        >
          <input
            id={id}
            type="radio"
            name={`${uid}-destination`}
            value={value}
            checked={selected === value}
            onChange={() => {
              setSelected(value)
              setError(null)
            }}
          />
          <span className="move-folder-dialog__name">
            {parentPath ? (
              // Screen readers hear the full path ("Work / Projects"); the indent shows it visually.
              <span className="move-folder-dialog__sr-only">{parentPath} / </span>
            ) : null}
            {name}
          </span>
          {isCurrent ? (
            <span className="move-folder-dialog__current"> (current location)</span>
          ) : null}
        </label>
      </li>
    )
  }

  return (
    <div
      className="folder-name-dialog-overlay"
      onClick={(e) => {
        if (!contentRef.current?.contains(e.target as Node)) onClose()
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${uid}-title`}
      tabIndex={-1}
      onKeyDown={handleTrapKeyDown}
    >
      <div
        className="card card--overlay folder-name-dialog move-folder-dialog"
        role="document"
        ref={contentRef}
      >
        <h2 id={`${uid}-title`} className="folder-name-dialog__title">
          Move folder “{folder.name}”
        </h2>
        <form onSubmit={(e) => void handleSubmit(e)} noValidate>
          <fieldset
            className="field move-folder-dialog__fieldset"
            aria-describedby={error ? `${uid}-error` : undefined}
          >
            <legend className="field__label">Destination</legend>
            <ul className="move-folder-dialog__options" role="list">
              {option(0, ROOT_VALUE, 'Vault root', 0, '')}
              {targets.map((t, i) => option(i + 1, t.id, t.name, t.depth + 1, t.parentPath))}
            </ul>
          </fieldset>
          {error ? (
            <p id={`${uid}-error`} className="field__error move-folder-dialog__error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="folder-name-dialog__actions">
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={pending || selected === current}
            >
              {pending ? 'Moving…' : 'Move'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

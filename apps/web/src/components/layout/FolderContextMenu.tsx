/** @fileoverview Folder context menu — right-click / keyboard-activated menu
 * for folder operations (create, rename, delete, move) in the sidebar.
 *
 * FE-003g. Opens on right-click, Shift+F10 or the ContextMenu key on a folder
 * row (FolderTree); closes on Escape, Tab, outside click, or selection. Each
 * item drives a callback the parent (Sidebar / FolderTree) wires.
 *
 * ARIA (WAI-ARIA menu pattern, t_a79d6edc): role="menu" with menuitem
 * children. Real DOM focus moves with ArrowUp/ArrowDown (wrapping) and
 * Home/End, so screen readers announce the item that is current — a class
 * alone moves nothing for them. Enter/Space activate. `onClose` says whether
 * focus should go back to the folder the menu was opened from (Escape, Tab,
 * selection) or stay where the user put it (a click outside).
 */

import { useCallback, useEffect, useRef, useState } from 'react'

export interface FolderContextMenuProps {
  /** Folder the menu is open for. */
  folder: { id: string; name: string }
  /** Where to anchor the menu (row center, bottom). */
  position: { x: number; y: number }
  /** Called when "Create subfolder" is chosen. */
  onAddSubfolder: () => void
  /** Called when "Rename" is chosen — receives proposed new name (empty = cancel). */
  onRename: (newName: string) => void
  /** Called when "Move" is chosen — the UI resolves the target, then calls back. */
  onMove: () => void
  /** Called when "Delete" is chosen. */
  onDelete: () => void
  /** Called when the menu should close; `restoreFocus` is false for a click outside. */
  onClose: (options?: { restoreFocus: boolean }) => void
}

const items = [
  { label: 'Create subfolder', action: 'addSubfolder' as const },
  { label: 'Rename…', action: 'rename' as const },
  { label: 'Move…', action: 'move' as const },
  { label: 'Delete…', action: 'delete' as const },
] as const

type MenuItemAction = (typeof items)[number]['action']

export default function FolderContextMenu({
  folder,
  position,
  onAddSubfolder,
  onRename,
  onMove,
  onDelete,
  onClose,
}: FolderContextMenuProps) {
  const [focusedIndex, setFocusedIndex] = useState(0)
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  // DOM focus follows the current item (on open, and on every move).
  useEffect(() => {
    itemRefs.current[focusedIndex]?.focus()
  }, [focusedIndex])

  const handleAction = useCallback(
    (action: MenuItemAction) => {
      switch (action) {
        case 'addSubfolder':
          onAddSubfolder()
          break
        case 'rename':
          onRename('') // caller opens dialog; empty = user cancelled later
          break
        case 'move':
          onMove()
          break
        case 'delete':
          onDelete()
          break
      }
      onClose({ restoreFocus: true })
    },
    [onAddSubfolder, onRename, onMove, onDelete, onClose],
  )

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const last = items.length - 1
      switch (e.key) {
        case 'Escape':
        case 'Tab':
          // Tab leaves a context menu: close it and give focus back to the
          // folder, from where the tab sequence continues.
          e.preventDefault()
          onClose({ restoreFocus: true })
          break
        case 'ArrowDown':
          e.preventDefault()
          setFocusedIndex((prev) => (prev + 1) % items.length)
          break
        case 'ArrowUp':
          e.preventDefault()
          setFocusedIndex((prev) => (prev - 1 + items.length) % items.length)
          break
        case 'Home':
          e.preventDefault()
          setFocusedIndex(0)
          break
        case 'End':
          e.preventDefault()
          setFocusedIndex(last)
          break
        case 'Enter':
        case ' ':
          e.preventDefault()
          handleAction(items[focusedIndex].action)
          break
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [focusedIndex, onClose, handleAction])

  // Close when clicking outside; focus stays where the user clicked.
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const menu = menuRef.current
      if (menu && !menu.contains(e.target as Node)) {
        onClose({ restoreFocus: false })
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [onClose])

  return (
    <div
      ref={menuRef}
      className="folder-context-menu"
      role="menu"
      aria-label={`Actions for ${folder.name}`}
      style={{
        left: position.x,
        top: position.y,
        position: 'fixed',
        zIndex: 1000,
      }}
    >
      {items.map((item, index) => {
        const isFocused = index === focusedIndex
        return (
          <button
            key={item.action}
            type="button"
            role="menuitem"
            className={`folder-context-menu__item ${isFocused ? 'folder-context-menu__item--focused' : ''}`}
            onClick={() => handleAction(item.action)}
            onMouseEnter={() => setFocusedIndex(index)}
            tabIndex={-1}
            // Last: buttonStyles.contract.test.ts reads the opening tag up to the
            // first `>`, which this arrow function contains.
            ref={(el) => {
              itemRefs.current[index] = el
            }}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )
}

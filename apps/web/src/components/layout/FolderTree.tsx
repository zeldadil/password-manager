import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FolderNode } from './types'
import FolderContextMenu from './FolderContextMenu'
import FolderNameDialog from './FolderNameDialog'
import { FolderIcon } from './icons'
import MoveFolderDialog from './MoveFolderDialog'

/** Groups folders by `parentId` (`null` = vault root) so the tree can render level by level. */
function groupFoldersByParent(folders: readonly FolderNode[]): Map<string | null, FolderNode[]> {
  const grouped = new Map<string | null, FolderNode[]>()
  for (const folder of folders) {
    const key = folder.parentId ?? null
    const siblings = grouped.get(key)
    if (siblings) {
      siblings.push(folder)
    } else {
      grouped.set(key, [folder])
    }
  }
  return grouped
}

function canAcceptDrop(
  sourceId: string,
  targetId: string | null,
  grouped: Map<string | null, FolderNode[]>,
): boolean {
  if (sourceId === targetId) return false
  // Build a parent lookup map: child id -> parent id
  const parentMap = new Map<string, string | null>()
  for (const [pid, kids] of grouped) {
    for (const kid of kids) {
      parentMap.set(kid.id, pid)
    }
  }
  // Walk up from target to see if source is an ancestor (would create a cycle).
  let current: string | null = targetId
  const seen = new Set<string>()
  while (current !== null) {
    if (current === sourceId) return false
    if (seen.has(current)) break // safety net
    seen.add(current)
    current = parentMap.get(current) ?? null
  }
  return true
}

/** Folders a user can currently see (roots, plus children of expanded folders), in tree order. */
function visibleOrder(
  grouped: Map<string | null, FolderNode[]>,
  expandedIds: Set<string>,
): FolderNode[] {
  const out: FolderNode[] = []
  const walk = (parentId: string | null, seen: Set<string>) => {
    for (const folder of grouped.get(parentId) ?? []) {
      if (seen.has(folder.id)) continue // safety net against a cyclic parent chain
      out.push(folder)
      if (expandedIds.has(folder.id)) walk(folder.id, new Set(seen).add(folder.id))
    }
  }
  walk(null, new Set())
  return out
}

export interface FolderTreeProps {
  folders?: readonly FolderNode[]
  /** Called when a folder is dropped onto another folder (or the root). */
  onMove?: (sourceId: string, newParentId: string | null) => void
  /**
   * Called when the user confirms a destination in the "Move…" dialog
   * (t_76129850). A rejection is shown inside the dialog, which stays open.
   * Defaults to `onMove`.
   */
  onMoveConfirm?: (folderId: string, newParentId: string | null) => Promise<unknown> | void
  /** Called when user submits a new subfolder name — parentId is the target parent (null = root). */
  onAddSubfolder?: (parentId: string | null, name: string) => void
  /** Called when user confirms a rename with a new name. */
  onRenameConfirm?: (folderId: string, newName: string) => void
  /** Called when user requests deleting a folder. */
  onDelete?: (folderId: string) => void
}

interface TreeNodeProps {
  folder: FolderNode
  depth: number
  expandedIds: Set<string>
  grouped: Map<string | null, FolderNode[]>
  draggedId: string | null
  dropTargetId: string | null
  /** The folder that is the tree's single tab stop (roving tabindex). */
  tabStopId: string | null
  onToggle: (id: string) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onDragOver: (targetId: string | null) => void
  onDrop: (targetId: string | null) => void
  onContextMenu: (folder: FolderNode, e: React.MouseEvent) => void
  onFocusItem: (id: string) => void
}

function TreeNode({
  folder,
  depth,
  expandedIds,
  grouped,
  draggedId,
  dropTargetId,
  tabStopId,
  onToggle,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onContextMenu,
  onFocusItem,
}: TreeNodeProps) {
  const isExpanded = expandedIds.has(folder.id)
  const children = grouped.get(folder.id) ?? []
  const hasChildren = children.length > 0
  const isDragged = folder.id === draggedId
  const isDropTarget = !isDragged && dropTargetId === folder.id

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      onDragOver(folder.id)
    },
    [folder.id, onDragOver],
  )

  const handleDragLeave = useCallback(() => {
    onDragOver(null)
  }, [onDragOver])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      onDrop(folder.id)
    },
    [folder.id, onDrop],
  )

  return (
    <li
      role="treeitem"
      aria-level={depth + 1}
      aria-labelledby={`folder-tree-item-${folder.id}`}
      aria-expanded={hasChildren ? isExpanded : undefined}
      // WAI-ARIA tree pattern: one tab stop for the whole tree, arrow keys inside.
      tabIndex={folder.id === tabStopId ? 0 : -1}
      data-folder-id={folder.id}
      className="folder-tree__row folder-tree__item"
      style={{ paddingLeft: `${depth * 16 + 4}px` }}
      onFocus={(e) => {
        // Only this item's own focus, not a descendant item bubbling up.
        if (e.target === e.currentTarget) onFocusItem(folder.id)
      }}
      onContextMenu={(e) => {
        e.stopPropagation()
        onContextMenu(folder, e)
      }}
    >
      <div
        className={`folder-tree__row ${isDragged ? 'folder-tree__row--dragged' : ''} ${isDropTarget ? 'drop-target' : ''}`}
        style={{ paddingLeft: `${depth * 16 + 4}px` }}
        draggable={true}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', folder.id)
          onDragStart(folder.id)
        }}
        onDragEnd={onDragEnd}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onContextMenu={(e) => {
          e.preventDefault()
          onContextMenu(folder, e)
        }}
      >
        {hasChildren ? (
          <button
            type="button"
            className="folder-tree__toggle"
            onClick={() => onToggle(folder.id)}
            aria-label={isExpanded ? `Collapse ${folder.name}` : `Expand ${folder.name}`}
            aria-expanded={isExpanded}
            aria-controls={`folder-tree-children-${folder.id}`}
            // Pointer affordance only: keyboard users expand/collapse with the
            // arrow keys on the treeitem, so the chevron is not a tab stop.
            tabIndex={-1}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable={false}>
              <path
                d={isExpanded ? 'M2 4L5 7L8 4' : 'M5 2L8 5L5 8'}
                stroke="currentColor"
                strokeWidth="1.5"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : (
          <span className="folder-tree__spacer" aria-hidden="true" />
        )}
        <FolderIcon />
        <span className="folder-tree__name" id={`folder-tree-item-${folder.id}`}>
          {folder.name}
        </span>
      </div>
      {isExpanded && hasChildren && (
        <ul className="folder-tree__children" role="group" id={`folder-tree-children-${folder.id}`}>
          {children.map((child) => (
            <TreeNode
              key={child.id}
              folder={child}
              depth={depth + 1}
              expandedIds={expandedIds}
              grouped={grouped}
              draggedId={draggedId}
              dropTargetId={dropTargetId}
              tabStopId={tabStopId}
              onToggle={onToggle}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDragOver={onDragOver}
              onDrop={onDrop}
              onContextMenu={onContextMenu}
              onFocusItem={onFocusItem}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

export default function FolderTree({
  folders = [],
  onMove,
  onMoveConfirm,
  onAddSubfolder,
  onRenameConfirm,
  onDelete,
}: FolderTreeProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set())
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<{
    folder: FolderNode
    x: number
    y: number
  } | null>(null)
  const [createDialog, setCreateDialog] = useState<{ parentId: string | null } | null>(null)
  const [renameDialog, setRenameDialog] = useState<{
    folderId: string
    currentName: string
  } | null>(null)
  /** Folder whose "Move…" destination dialog is open. */
  const [moveDialog, setMoveDialog] = useState<FolderNode | null>(null)
  /** A confirmed move whose folder should get focus once the list shows it at its new place. */
  const [movedFolder, setMovedFolder] = useState<{ id: string; parentId: string | null } | null>(
    null,
  )
  const [createName, setCreateName] = useState('New folder')
  const [renameName, setRenameName] = useState('')
  /** Last folder that had focus — the roving tab stop. */
  const [focusedId, setFocusedId] = useState<string | null>(null)
  /** Folder to give focus back to once the menu / dialog it opened has closed. */
  const [returnFocusId, setReturnFocusId] = useState<string | null>(null)
  const grouped = useMemo(() => groupFoldersByParent(folders), [folders])
  const wasDraggedId = useRef<string | null>(null)
  const treeRef = useRef<HTMLUListElement>(null)

  const visible = useMemo(() => visibleOrder(grouped, expandedIds), [grouped, expandedIds])

  // The tab stop: the last focused folder while it is visible, else its nearest
  // visible ancestor (its parent was collapsed), else the first folder.
  const tabStopId = useMemo(() => {
    const visibleIds = new Set(visible.map((f) => f.id))
    const byId = new Map(folders.map((f) => [f.id, f]))
    let current = focusedId ? byId.get(focusedId) : undefined
    const seen = new Set<string>()
    while (current && !visibleIds.has(current.id) && !seen.has(current.id)) {
      seen.add(current.id)
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
    return current && visibleIds.has(current.id) ? current.id : (visible[0]?.id ?? null)
  }, [visible, folders, focusedId])

  const focusItem = useCallback((id: string | null) => {
    if (!id) return
    treeRef.current?.querySelector<HTMLElement>(`[data-folder-id="${CSS.escape(id)}"]`)?.focus()
  }, [])

  // Give focus back to the folder once nothing it opened is still open.
  useEffect(() => {
    if (returnFocusId === null || contextMenu || createDialog || renameDialog || moveDialog) return
    const target = treeRef.current?.querySelector<HTMLElement>(
      `[data-folder-id="${CSS.escape(returnFocusId)}"]`,
    )
    // Gone (deleted, or its parent collapsed): fall back to the tree's tab stop.
    ;(
      target ?? treeRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
    )?.focus()
    setReturnFocusId(null)
  }, [returnFocusId, contextMenu, createDialog, renameDialog, moveDialog])

  // After a move the folder's row is re-created under its new parent when the
  // re-read list arrives, which can be a render after the dialog closed: focus
  // follows the folder to its new row (it is visible: its ancestors were expanded).
  useEffect(() => {
    if (!movedFolder || contextMenu || createDialog || renameDialog || moveDialog) return
    const folder = folders.find((f) => f.id === movedFolder.id)
    if (!folder) {
      setMovedFolder(null) // gone from the list: nothing to follow
      return
    }
    if ((folder.parentId ?? null) !== movedFolder.parentId) return // list not re-read yet
    focusItem(folder.id)
    setMovedFolder(null)
  }, [
    movedFolder,
    folders,
    expandedIds,
    contextMenu,
    createDialog,
    renameDialog,
    moveDialog,
    focusItem,
  ])

  const toggle = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const handleDragStart = useCallback((id: string) => {
    setDraggedId(id)
    wasDraggedId.current = id
  }, [])

  const handleDragEnd = useCallback(() => {
    setDraggedId(null)
    setDropTargetId(null)
    wasDraggedId.current = null
    // Drag end fires mouse events that should close any open context menu.
    setContextMenu(null)
  }, [])

  const handleDragOver = useCallback((targetId: string | null) => {
    setDropTargetId(targetId)
  }, [])

  const handleDrop = useCallback(
    (targetId: string | null) => {
      const sourceId = wasDraggedId.current
      if (sourceId === null) return
      // Dropping on the root (targetId = null) means making it a root folder.
      if (targetId === null) {
        onMove?.(sourceId, null)
        return
      }
      if (canAcceptDrop(sourceId, targetId, grouped)) {
        onMove?.(sourceId, targetId)
      }
      setDropTargetId(null)
    },
    [grouped, onMove],
  )

  /** Opens the folder actions menu at viewport coordinates, clamped to the viewport. */
  const openMenu = useCallback((folder: FolderNode, clientX: number, clientY: number) => {
    const menuWidth = 180
    const menuHeight = 120
    const x = Math.min(clientX, window.innerWidth - menuWidth - 8)
    const y = Math.min(clientY, window.innerHeight - menuHeight - 8)
    setContextMenu({ folder, x: Math.max(8, x), y: Math.max(8, y) })
  }, [])

  const handleContextMenu = useCallback(
    (folder: FolderNode, e: React.MouseEvent) => {
      // Position menu below and to the right of the cursor.
      openMenu(folder, e.clientX, e.clientY)
    },
    [openMenu],
  )

  /**
   * WAI-ARIA tree keyboard pattern (t_a79d6edc): Up/Down move between visible
   * folders, Home/End jump to the first/last, Right expands a collapsed folder
   * or enters an expanded one, Left collapses an expanded folder or goes to the
   * parent. Shift+F10 and the ContextMenu key open the folder actions menu —
   * the keyboard way to the actions a right-click offers.
   */
  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const item = e.target as HTMLElement
      if (item.getAttribute('role') !== 'treeitem') return
      const id = item.dataset.folderId
      const index = visible.findIndex((f) => f.id === id)
      if (!id || index === -1) return
      const folder = visible[index]
      const hasChildren = (grouped.get(id)?.length ?? 0) > 0
      const expanded = expandedIds.has(id)

      if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
        e.preventDefault()
        const rect = item.getBoundingClientRect()
        openMenu(folder, rect.left + 16, rect.top + Math.min(rect.height, 28))
        return
      }
      let next: string | null | undefined
      switch (e.key) {
        case 'ArrowDown':
          next = visible[index + 1]?.id
          break
        case 'ArrowUp':
          next = visible[index - 1]?.id
          break
        case 'Home':
          next = visible[0]?.id
          break
        case 'End':
          next = visible[visible.length - 1]?.id
          break
        case 'ArrowRight':
          if (hasChildren && !expanded) toggle(id)
          else if (hasChildren) next = grouped.get(id)?.[0]?.id
          break
        case 'ArrowLeft':
          if (hasChildren && expanded) toggle(id)
          else next = folder.parentId
          break
        default:
          return
      }
      e.preventDefault()
      focusItem(next ?? null)
    },
    [visible, grouped, expandedIds, openMenu, toggle, focusItem],
  )

  const handleMenuClose = useCallback(
    (options?: { restoreFocus: boolean }) => {
      if (contextMenu && options?.restoreFocus) setReturnFocusId(contextMenu.folder.id)
      setContextMenu(null)
    },
    [contextMenu],
  )

  const handleAddSubfolder = useCallback(() => {
    if (!contextMenu) return
    // "Create subfolder": the new folder goes UNDER the right-clicked one.
    setCreateDialog({ parentId: contextMenu.folder.id })
    setCreateName('New folder')
    setContextMenu(null)
  }, [contextMenu])

  const handleRename = useCallback(() => {
    if (!contextMenu) return
    setRenameDialog({
      folderId: contextMenu.folder.id,
      currentName: contextMenu.folder.name,
    })
    setRenameName(contextMenu.folder.name)
    setContextMenu(null)
  }, [contextMenu])

  /** "Move…" opens the destination dialog (t_60cc8404) — it no longer moves to the root at once. */
  const handleMoveRequest = useCallback(() => {
    if (!contextMenu) return
    setMoveDialog(contextMenu.folder)
    setContextMenu(null)
  }, [contextMenu])

  const handleMoveConfirm = useCallback(
    async (parentId: string | null) => {
      if (!moveDialog) return
      const move = onMoveConfirm ?? onMove
      await move?.(moveDialog.id, parentId)
      setMovedFolder({ id: moveDialog.id, parentId })
      // Show the moved folder where it now lives, so focus can return to it:
      // expand the new parent and its ancestors.
      const byId = new Map(folders.map((f) => [f.id, f]))
      setExpandedIds((prev) => {
        const next = new Set(prev)
        let current = parentId ? byId.get(parentId) : undefined
        while (current && !next.has(current.id)) {
          next.add(current.id)
          current = current.parentId ? byId.get(current.parentId) : undefined
        }
        return next
      })
    },
    [moveDialog, onMoveConfirm, onMove, folders],
  )

  const handleCreateConfirm = useCallback(() => {
    const trimmed = createName.trim()
    if (trimmed && createDialog) {
      onAddSubfolder?.(createDialog.parentId, trimmed)
    }
    setCreateDialog(null)
    setCreateName('New folder')
  }, [createDialog, createName, onAddSubfolder])

  const handleRenameConfirm = useCallback(() => {
    const trimmed = renameName.trim()
    if (trimmed && renameDialog) {
      onRenameConfirm?.(renameDialog.folderId, trimmed)
    }
    setRenameDialog(null)
    setRenameName('')
  }, [renameDialog, renameName, onRenameConfirm])

  if (folders.length === 0) return null

  return (
    <>
      <ul
        ref={treeRef}
        className="folder-tree"
        role="tree"
        aria-label="Folders"
        onKeyDown={handleTreeKeyDown}
        onDragOver={(e) => {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }}
        onDrop={(e) => {
          e.stopPropagation()
          e.preventDefault()
          handleDrop(null)
        }}
      >
        {grouped.get(null)?.map((folder) => (
          <TreeNode
            key={folder.id}
            folder={folder}
            depth={0}
            expandedIds={expandedIds}
            grouped={grouped}
            draggedId={draggedId}
            dropTargetId={dropTargetId}
            tabStopId={tabStopId}
            onToggle={toggle}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            onContextMenu={handleContextMenu}
            onFocusItem={setFocusedId}
          />
        ))}
      </ul>

      {/* The popups sit outside role="tree": a tree may only own treeitems and groups. */}

      {/* Context menu floating popup */}
      {contextMenu && (
        <FolderContextMenu
          folder={contextMenu.folder}
          position={{ x: contextMenu.x, y: contextMenu.y }}
          onAddSubfolder={handleAddSubfolder}
          onRename={handleRename}
          onMove={handleMoveRequest}
          onDelete={() => onDelete?.(contextMenu.folder.id)}
          onClose={handleMenuClose}
        />
      )}

      {/* Create subfolder dialog */}
      {createDialog && (
        <FolderNameDialog
          title="Create subfolder"
          initialName={createName}
          onChange={setCreateName}
          onConfirm={handleCreateConfirm}
          onClose={() => {
            setCreateDialog(null)
            setCreateName('New folder')
          }}
        />
      )}

      {/* "Move…" destination dialog */}
      {moveDialog && (
        <MoveFolderDialog
          folders={folders}
          folder={moveDialog}
          onConfirm={handleMoveConfirm}
          onClose={() => setMoveDialog(null)}
        />
      )}

      {/* Rename folder dialog */}
      {renameDialog && (
        <FolderNameDialog
          title="Rename folder"
          initialName={renameName}
          onChange={setRenameName}
          onConfirm={handleRenameConfirm}
          onClose={() => {
            setRenameDialog(null)
            setRenameName('')
          }}
        />
      )}
    </>
  )
}

/** @fileoverview Where a folder may move to (t_76129850).
 *
 * Pure helpers behind the "Move…" destination dialog (MoveFolderDialog): the
 * folder itself and every descendant are excluded, since moving a folder
 * under itself would create a cycle (the API refuses it too, ADR-003 §3.4).
 */

import type { FolderNode } from './types'

/** One destination offered by the dialog (a folder; the vault root is added by the dialog). */
export interface MoveTarget {
  id: string
  name: string
  /** 0 for a root folder, 1 for its children, … */
  depth: number
  /** Names of the ancestors, root first ("Work / Projects"), or '' for a root folder. */
  parentPath: string
}

/** Ids of `folderId` and every folder below it (children, grandchildren, …). */
export function selfAndDescendants(folders: readonly FolderNode[], folderId: string): Set<string> {
  const children = new Map<string, string[]>()
  for (const folder of folders) {
    if (folder.parentId === null) continue
    const siblings = children.get(folder.parentId)
    if (siblings) siblings.push(folder.id)
    else children.set(folder.parentId, [folder.id])
  }
  const out = new Set<string>([folderId])
  const queue = [folderId]
  while (queue.length > 0) {
    const id = queue.shift() as string
    for (const child of children.get(id) ?? []) {
      if (out.has(child)) continue // safety net against a cyclic parent chain
      out.add(child)
      queue.push(child)
    }
  }
  return out
}

/** Every folder in tree order (siblings by name), with its depth and ancestor path. */
function treeOrder(folders: readonly FolderNode[]): MoveTarget[] {
  const byParent = new Map<string | null, FolderNode[]>()
  for (const folder of folders) {
    const key = folder.parentId ?? null
    const siblings = byParent.get(key)
    if (siblings) siblings.push(folder)
    else byParent.set(key, [folder])
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.name.localeCompare(b.name))
  }
  const out: MoveTarget[] = []
  const walk = (parentId: string | null, depth: number, trail: string[], seen: Set<string>) => {
    for (const folder of byParent.get(parentId) ?? []) {
      if (seen.has(folder.id)) continue // safety net against a cyclic parent chain
      out.push({ id: folder.id, name: folder.name, depth, parentPath: trail.join(' / ') })
      walk(folder.id, depth + 1, [...trail, folder.name], new Set(seen).add(folder.id))
    }
  }
  walk(null, 0, [], new Set())
  return out
}

/**
 * The folders `folderId` may move into, in tree order: every folder except
 * itself and its descendants (a move there would create a cycle).
 */
export function moveTargets(folders: readonly FolderNode[], folderId: string): MoveTarget[] {
  const excluded = selfAndDescendants(folders, folderId)
  return treeOrder(folders).filter((target) => !excluded.has(target.id))
}

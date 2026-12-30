/** @fileoverview Folder data for the folder screens (t_37fc5ece).
 *
 * One query (`['folders']`, every page of GET /folders through `folderApi`)
 * feeds the FoldersPage, the sidebar FolderTree and the resource form's folder
 * select, so a folder created, renamed or deleted on one of them shows on the
 * others without a reload. Each mutation re-reads the folder list from the
 * server rather than patching the cache by hand: the server decides what a
 * delete does to the subfolders (they move to the root, BE-003d).
 *
 * Calls go through `useSessionRequest` (401 → refresh once → retry). Folders
 * carry non-secret metadata only (AR-2): names may be shown and cached.
 */

import { useCallback } from 'react'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useSession } from '../auth/SessionProvider'
import { useSessionRequest } from '../auth/useSessionRequest'
import { ApiError } from '../api/errors'
import {
  createFolder,
  deleteFolder,
  listFolders,
  updateFolder,
  type CreateFolderParams,
  type FolderRecord,
} from '../api/folders'

/** Shared cache key of the folder list. */
export const FOLDERS_QUERY_KEY = ['folders'] as const

/** User-facing texts of the folder screens (also used by the tests). */
export const FOLDER_MESSAGES = {
  loadFailed: 'Could not load the folders.',
  empty: 'No folders yet. Create one above.',
  nameRequired: 'Enter a folder name.',
  createFailed: 'Could not create the folder.',
  renameFailed: 'Could not rename the folder.',
  moveFailed: 'Could not move the folder.',
  deleteFailed: 'Could not delete the folder.',
  confirmDelete: (name: string) =>
    `Delete the folder "${name}"? Its resources and subfolders move to the vault root; nothing else is deleted.`,
} as const

/** The API's own message when it gave one, else `fallback`. */
export function folderErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.message && !error.message.startsWith('Request failed')) {
    return error.message
  }
  return fallback
}

/** Every folder of the vault (`['folders']`). */
export function useFoldersQuery() {
  const { accessToken } = useSession()
  const sessionRequest = useSessionRequest()
  return useQuery<FolderRecord[]>({
    queryKey: FOLDERS_QUERY_KEY,
    queryFn: () => sessionRequest((client) => listFolders(client)),
    enabled: accessToken !== null,
    refetchInterval: false,
  })
}

/**
 * After a folder write: re-read the folder list (page, sidebar, form) and the
 * vault's folder-name lookup. `resources` too after a delete — the server
 * moved the folder's resources to the root.
 */
async function refreshAfterWrite(queryClient: QueryClient, { resources = false } = {}) {
  const tasks = [
    queryClient.invalidateQueries({ queryKey: FOLDERS_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: ['vault-lookup', '/folders'] }),
  ]
  if (resources) {
    tasks.push(queryClient.invalidateQueries({ queryKey: ['resources'] }))
    tasks.push(queryClient.invalidateQueries({ queryKey: ['resource-form', 'resource'] }))
  }
  await Promise.allSettled(tasks)
}

/** Create / rename / move / delete, each followed by a re-read of the list. */
export function useFolderMutations() {
  const queryClient = useQueryClient()
  const sessionRequest = useSessionRequest()

  const create = useMutation({
    mutationFn: (params: CreateFolderParams) =>
      sessionRequest((client) => createFolder(client, params)),
    onSettled: () => refreshAfterWrite(queryClient),
  })
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      sessionRequest((client) => updateFolder(client, id, { name })),
    onSettled: () => refreshAfterWrite(queryClient),
  })
  const move = useMutation({
    mutationFn: ({ id, parentId }: { id: string; parentId: string | null }) =>
      sessionRequest((client) => updateFolder(client, id, { parentId })),
    onSettled: () => refreshAfterWrite(queryClient),
  })
  const remove = useMutation({
    mutationFn: (id: string) => sessionRequest((client) => deleteFolder(client, id)),
    onSettled: () => refreshAfterWrite(queryClient, { resources: true }),
  })

  /** Ask before deleting; true when the user confirmed. */
  const confirmDelete = useCallback(
    (name: string) => window.confirm(FOLDER_MESSAGES.confirmDelete(name)),
    [],
  )

  return { create, rename, move, remove, confirmDelete }
}

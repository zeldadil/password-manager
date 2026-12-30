/** @fileoverview Folder data for the folder screens (t_37fc5ece).
 *
 * One query (`['folders']`, every page of GET /folders through `folderApi`)
 * feeds the FoldersPage and the sidebar FolderTree, so a folder created,
 * renamed or deleted on one shows on the other without a reload; the resource
 * form keeps its own folder query, invalidated by the same writes. Each
 * mutation re-reads the folder lists from the server rather than patching the
 * cache by hand: the server decides what a delete does to the subfolders (they
 * move to the root, BE-003d).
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

/** Shared cache key of the folder list (Folders screen + sidebar tree). */
export const FOLDERS_QUERY_KEY = ['folders'] as const

/**
 * The resource form's own folder list: read when the form mounts, so a folder
 * created since sign-in (another tab, the API) is offered there. Invalidated by
 * every folder write below.
 */
export const RESOURCE_FORM_FOLDERS_KEY = ['resource-form', 'folders'] as const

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

/**
 * Every folder of the vault (`['folders']`). The shell's sidebar reads it with
 * the app's cache policy; the Folders screen passes `fresh` so each visit
 * re-reads the server in the background (a folder created elsewhere — another
 * tab, the API — shows up; the cached list is shown meanwhile).
 */
export function useFoldersQuery({ fresh = false }: { fresh?: boolean } = {}) {
  const { accessToken } = useSession()
  const sessionRequest = useSessionRequest()
  return useQuery<FolderRecord[]>({
    queryKey: FOLDERS_QUERY_KEY,
    queryFn: () => sessionRequest((client) => listFolders(client)),
    enabled: accessToken !== null,
    refetchOnMount: fresh ? 'always' : true,
    refetchInterval: false,
  })
}

/**
 * After a folder write: re-read the folder lists (page + sidebar, the resource
 * form) and the vault's folder-name lookup. `resources` too after a delete —
 * the server moved the folder's resources to the root.
 */
async function refreshAfterWrite(queryClient: QueryClient, { resources = false } = {}) {
  const tasks = [
    queryClient.invalidateQueries({ queryKey: FOLDERS_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: RESOURCE_FORM_FOLDERS_KEY }),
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

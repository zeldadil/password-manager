/** @fileoverview The app shell fed with live vault data (t_37fc5ece).
 *
 * `AppShell` stays presentational (its folders / handlers are props, which the
 * layout tests use); this wrapper is what the route table mounts. It loads the
 * folders through the shared `['folders']` query and turns the sidebar
 * FolderTree's create / rename / move / delete into folder API calls. A failed
 * call is announced in the sidebar; the tree always shows the server's list.
 *
 * Tags (t_d52ceca9): the sidebar TagsList shows every tag (`useAllTagsQuery`);
 * a click opens the vault filtered by that tag (`/vault?tag=<id>`), a click on
 * the active tag clears the filter. The highlight follows the URL, so it only
 * shows on /vault, where the filter applies.
 */

import { useCallback, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { toFolderNode } from '../../api/folders'
import {
  FOLDER_MESSAGES,
  folderErrorMessage,
  useFolderMutations,
  useFoldersQuery,
} from '../../hooks/useFolders'
import {
  TAG_FILTER_PARAM,
  parseTagFilter,
  useAllTagsQuery,
  vaultTagFilterPath,
} from '../../hooks/useTags'
import AppShell, { type AppShellProps } from './AppShell'

export default function ConnectedAppShell(props: Pick<AppShellProps, 'appName' | 'userName'>) {
  const { data } = useFoldersQuery()
  const { create, rename, move, remove, confirmDelete } = useFolderMutations()
  const [folderError, setFolderError] = useState<string | null>(null)

  const folders = useMemo(() => (data ?? []).map(toFolderNode), [data])

  const { data: tagData } = useAllTagsQuery()
  const tags = useMemo(
    () => (tagData ?? []).map((tag) => ({ id: tag.id, name: tag.name })),
    [tagData],
  )
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const activeTagId =
    pathname === '/vault' ? parseTagFilter(new URLSearchParams(search).get(TAG_FILTER_PARAM)) : null
  const onFilterTag = useCallback(
    (tagId: string | null) => {
      void navigate(vaultTagFilterPath(tagId))
    },
    [navigate],
  )

  /** Run one folder write; a failure is shown in the sidebar until the next write. */
  const run = useCallback(<T,>(write: Promise<T>, fallback: string) => {
    setFolderError(null)
    write.catch((error: unknown) => setFolderError(folderErrorMessage(error, fallback)))
  }, [])

  const onAddSubfolder = useCallback(
    (parentId: string | null, name: string) =>
      run(create.mutateAsync({ name, parentId }), FOLDER_MESSAGES.createFailed),
    [create, run],
  )
  const onRenameFolderConfirm = useCallback(
    (id: string, name: string) =>
      run(rename.mutateAsync({ id, name }), FOLDER_MESSAGES.renameFailed),
    [rename, run],
  )
  const onMoveFolder = useCallback(
    (id: string, parentId: string | null) => {
      const current = folders.find((f) => f.id === id)
      if (current && current.parentId === parentId) return
      run(move.mutateAsync({ id, parentId }), FOLDER_MESSAGES.moveFailed)
    },
    [folders, move, run],
  )
  /**
   * "Move…" dialog (t_76129850): the dialog shows a failure itself and stays
   * open, so the promise is returned as-is instead of going through `run`.
   */
  const onMoveFolderConfirm = useCallback(
    (id: string, parentId: string | null) => {
      setFolderError(null)
      return move.mutateAsync({ id, parentId })
    },
    [move],
  )
  const onDeleteFolder = useCallback(
    (id: string) => {
      const name = folders.find((f) => f.id === id)?.name ?? ''
      if (!confirmDelete(name)) return
      run(remove.mutateAsync(id), FOLDER_MESSAGES.deleteFailed)
    },
    [folders, remove, confirmDelete, run],
  )

  return (
    <AppShell
      {...props}
      folders={folders}
      tags={tags}
      activeTagId={activeTagId}
      onFilterTag={onFilterTag}
      folderError={folderError}
      onAddSubfolder={onAddSubfolder}
      onRenameFolderConfirm={onRenameFolderConfirm}
      onMoveFolder={onMoveFolder}
      onMoveFolderConfirm={onMoveFolderConfirm}
      onDeleteFolder={onDeleteFolder}
    />
  )
}

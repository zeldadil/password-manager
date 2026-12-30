/** @fileoverview The app shell fed with live vault data (t_37fc5ece).
 *
 * `AppShell` stays presentational (its folders / handlers are props, which the
 * layout tests use); this wrapper is what the route table mounts. It loads the
 * folders through the shared `['folders']` query and turns the sidebar
 * FolderTree's create / rename / move / delete into folder API calls. A failed
 * call is announced in the sidebar; the tree always shows the server's list.
 */

import { useCallback, useMemo, useState } from 'react'
import { toFolderNode } from '../../api/folders'
import {
  FOLDER_MESSAGES,
  folderErrorMessage,
  useFolderMutations,
  useFoldersQuery,
} from '../../hooks/useFolders'
import AppShell, { type AppShellProps } from './AppShell'

export default function ConnectedAppShell(props: Pick<AppShellProps, 'appName' | 'userName'>) {
  const { data } = useFoldersQuery()
  const { create, rename, move, remove, confirmDelete } = useFolderMutations()
  const [folderError, setFolderError] = useState<string | null>(null)

  const folders = useMemo(() => (data ?? []).map(toFolderNode), [data])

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
      folderError={folderError}
      onAddSubfolder={onAddSubfolder}
      onRenameFolderConfirm={onRenameFolderConfirm}
      onMoveFolder={onMoveFolder}
      onDeleteFolder={onDeleteFolder}
    />
  )
}

/** @fileoverview Folder management screen (t_37fc5ece).
 *
 * Lists every folder of the vault (tree paths, from the shared `['folders']`
 * query that also feeds the sidebar tree and the resource form), creates a
 * folder at the root or under a chosen parent, renames one in place and
 * deletes one after a confirmation. Every write goes to the folder API and is
 * followed by a re-read of the list, so the screen always shows the server's
 * state — e.g. after a delete, the subfolders the server moved to the root.
 *
 * "Move…" opens the destination dialog shared with the sidebar tree
 * (t_76129850): vault root or any folder except the folder itself and its
 * descendants; the move PATCHes `parentId`, and a failure stays in the dialog.
 *
 * Moving a resource into a folder is done from the resource form (its Folder
 * select PATCHes `folderId`); the vault list then shows the folder name.
 */

import { useCallback, useId, useMemo, useState, type FormEvent } from 'react'
import { folderPaths, toFolderNode } from '../api/folders'
import MoveFolderDialog from '../components/layout/MoveFolderDialog'
import type { FolderNode } from '../components/layout/types'
import {
  FOLDER_MESSAGES,
  folderErrorMessage,
  useFolderMutations,
  useFoldersQuery,
} from '../hooks/useFolders'
import './FoldersPage.css'

interface RenameState {
  id: string
  /** Name before the edit (labels the field). */
  original: string
  value: string
  error: string | null
}

export default function FoldersPage() {
  const uid = `folders-${useId().replace(/:/g, '')}`
  const folders = useFoldersQuery({ fresh: true })
  const { create, rename, move, remove, confirmDelete } = useFolderMutations()

  const [name, setName] = useState('')
  const [parentId, setParentId] = useState<string>('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<RenameState | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  /** Folder whose "Move…" destination dialog is open. */
  const [moving, setMoving] = useState<FolderNode | null>(null)

  const paths = useMemo(() => folderPaths(folders.data ?? []), [folders.data])
  const names = useMemo(
    () => new Map((folders.data ?? []).map((f) => [f.id, f.name])),
    [folders.data],
  )
  const nodes = useMemo(() => (folders.data ?? []).map(toFolderNode), [folders.data])
  const closeMove = useCallback(() => setMoving(null), [])
  const confirmMove = useCallback(
    (parentId: string | null) => {
      if (!moving) return Promise.resolve()
      return move.mutateAsync({ id: moving.id, parentId })
    },
    [moving, move],
  )

  const handleCreate = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      const trimmed = name.trim()
      setCreateError(null)
      if (trimmed === '') {
        setNameError(FOLDER_MESSAGES.nameRequired)
        return
      }
      setNameError(null)
      try {
        await create.mutateAsync({ name: trimmed, parentId: parentId === '' ? null : parentId })
        setName('')
        setParentId('')
      } catch (error) {
        setCreateError(folderErrorMessage(error, FOLDER_MESSAGES.createFailed))
      }
    },
    [name, parentId, create],
  )

  const handleRename = useCallback(
    async (e: FormEvent) => {
      e.preventDefault()
      if (!renaming) return
      const trimmed = renaming.value.trim()
      if (trimmed === '') {
        setRenaming({ ...renaming, error: FOLDER_MESSAGES.nameRequired })
        return
      }
      if (trimmed === renaming.original) {
        setRenaming(null)
        return
      }
      try {
        await rename.mutateAsync({ id: renaming.id, name: trimmed })
        setRenaming(null)
      } catch (error) {
        setRenaming({ ...renaming, error: folderErrorMessage(error, FOLDER_MESSAGES.renameFailed) })
      }
    },
    [renaming, rename],
  )

  const handleDelete = useCallback(
    async (id: string, folderName: string) => {
      if (!confirmDelete(folderName)) return
      setListError(null)
      try {
        await remove.mutateAsync(id)
      } catch (error) {
        setListError(folderErrorMessage(error, FOLDER_MESSAGES.deleteFailed))
      }
    },
    [remove, confirmDelete],
  )

  return (
    <div className="folders-page">
      <h1 className="folders-page__heading">Folders</h1>

      <section className="folders-page__section" aria-labelledby={`${uid}-create`}>
        <h2 id={`${uid}-create`} className="folders-page__title">
          Create folder
        </h2>
        <form className="folders-page__create" onSubmit={handleCreate} noValidate>
          <div className="folders-page__field">
            <label htmlFor={`${uid}-name`}>Folder name</label>
            <input
              id={`${uid}-name`}
              type="text"
              className="folders-page__input"
              value={name}
              maxLength={255}
              autoComplete="off"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? `${uid}-name-error` : undefined}
              onChange={(e) => setName(e.target.value)}
            />
            {nameError ? (
              <p id={`${uid}-name-error`} className="folders-page__field-error">
                {nameError}
              </p>
            ) : null}
          </div>
          <div className="folders-page__field">
            <label htmlFor={`${uid}-parent`}>Parent folder</label>
            <select
              id={`${uid}-parent`}
              className="folders-page__input"
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
            >
              <option value="">None (vault root)</option>
              {paths.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
          {createError ? (
            <p className="folders-page__error" role="alert">
              {createError}
            </p>
          ) : null}
          <div>
            <button
              type="submit"
              className="folders-page__button folders-page__button--primary"
              disabled={create.isPending}
            >
              {create.isPending ? 'Creating…' : 'Create folder'}
            </button>
          </div>
        </form>
      </section>

      <section className="folders-page__section" aria-labelledby={`${uid}-list`}>
        <h2 id={`${uid}-list`} className="folders-page__title">
          Your folders{folders.data ? ` (${folders.data.length})` : ''}
        </h2>
        {folders.isLoading ? (
          <p className="folders-page__muted" role="status">
            Loading folders…
          </p>
        ) : null}
        {folders.isError ? (
          <div className="folders-page__error" role="alert">
            <p>{FOLDER_MESSAGES.loadFailed}</p>
            <button
              type="button"
              className="folders-page__button"
              onClick={() => {
                folders.refetch().catch(() => {})
              }}
            >
              Retry loading folders
            </button>
          </div>
        ) : null}
        {listError ? (
          <p className="folders-page__error" role="alert">
            {listError}
          </p>
        ) : null}
        {folders.isSuccess && paths.length === 0 ? (
          <p className="folders-page__muted">{FOLDER_MESSAGES.empty}</p>
        ) : null}
        {folders.isSuccess && paths.length > 0 ? (
          <ul className="folders-page__list" aria-label="Your folders">
            {paths.map((p) => {
              const folderName = names.get(p.id) ?? ''
              return (
                <li key={p.id} className="folders-page__item">
                  {renaming?.id === p.id ? (
                    <form className="folders-page__rename" onSubmit={handleRename} noValidate>
                      <label htmlFor={`${uid}-rename`} className="folders-page__sr-only">
                        New name for {renaming.original}
                      </label>
                      <input
                        id={`${uid}-rename`}
                        type="text"
                        className="folders-page__input"
                        value={renaming.value}
                        maxLength={255}
                        autoComplete="off"
                        // Focus follows the user's Rename click.
                        autoFocus
                        aria-invalid={renaming.error ? true : undefined}
                        aria-describedby={renaming.error ? `${uid}-rename-error` : undefined}
                        onChange={(e) =>
                          setRenaming({ ...renaming, value: e.target.value, error: null })
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') setRenaming(null)
                        }}
                      />
                      <button
                        type="submit"
                        className="folders-page__button folders-page__button--primary"
                        disabled={rename.isPending}
                      >
                        Save name
                      </button>
                      <button
                        type="button"
                        className="folders-page__button"
                        onClick={() => setRenaming(null)}
                      >
                        Cancel
                      </button>
                      {renaming.error ? (
                        <p
                          id={`${uid}-rename-error`}
                          className="folders-page__field-error"
                          role="alert"
                        >
                          {renaming.error}
                        </p>
                      ) : null}
                    </form>
                  ) : (
                    <>
                      <span className="folders-page__path">{p.label}</span>
                      <span className="folders-page__actions">
                        <button
                          type="button"
                          className="folders-page__button"
                          aria-label={`Rename folder ${folderName}`}
                          onClick={() =>
                            setRenaming({
                              id: p.id,
                              original: folderName,
                              value: folderName,
                              error: null,
                            })
                          }
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          className="folders-page__button"
                          aria-label={`Move folder ${folderName}`}
                          onClick={() => {
                            const node = nodes.find((n) => n.id === p.id)
                            if (node) setMoving(node)
                          }}
                        >
                          Move…
                        </button>
                        <button
                          type="button"
                          className="folders-page__button folders-page__button--danger"
                          aria-label={`Delete folder ${folderName}`}
                          disabled={remove.isPending && remove.variables === p.id}
                          onClick={() => {
                            void handleDelete(p.id, folderName)
                          }}
                        >
                          Delete
                        </button>
                      </span>
                    </>
                  )}
                </li>
              )
            })}
          </ul>
        ) : null}
      </section>

      {moving ? (
        <MoveFolderDialog
          folders={nodes}
          folder={moving}
          onConfirm={confirmMove}
          onClose={closeMove}
        />
      ) : null}
    </div>
  )
}

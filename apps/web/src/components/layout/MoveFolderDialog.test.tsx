/**
 * "Move…" destination dialog (t_76129850, decision t_60cc8404): modal, radio
 * group of destinations (vault root + folders in tree order) without the
 * folder itself or its descendants; keyboard only and single click; an API
 * error stays inside the dialog.
 */
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../api/errors'
import MoveFolderDialog from './MoveFolderDialog'
import { moveTargets, selfAndDescendants } from './moveTargets'
import type { FolderNode } from './types'

// Work ─┬─ Projects ── Archive ── Old
//       └─ Admin
// Personal ── Health
const folders: FolderNode[] = [
  { id: 'work', name: 'Work', parentId: null },
  { id: 'projects', name: 'Projects', parentId: 'work' },
  { id: 'archive', name: 'Archive', parentId: 'projects' },
  { id: 'old', name: 'Old', parentId: 'archive' },
  { id: 'admin', name: 'Admin', parentId: 'work' },
  { id: 'personal', name: 'Personal', parentId: null },
  { id: 'health', name: 'Health', parentId: 'personal' },
]
const byId = (id: string) => folders.find((f) => f.id === id) as FolderNode

describe('moveTargets / selfAndDescendants', () => {
  it('excludes the folder itself and every descendant, at any depth', () => {
    expect([...selfAndDescendants(folders, 'projects')].sort()).toEqual([
      'archive',
      'old',
      'projects',
    ])
    expect(moveTargets(folders, 'projects').map((t) => t.id)).toEqual([
      'personal',
      'health',
      'work',
      'admin',
    ])
  })

  it('lists every other folder in tree order (siblings by name) with depth and ancestor path', () => {
    expect(moveTargets(folders, 'health')).toEqual([
      { id: 'personal', name: 'Personal', depth: 0, parentPath: '' },
      { id: 'work', name: 'Work', depth: 0, parentPath: '' },
      { id: 'admin', name: 'Admin', depth: 1, parentPath: 'Work' },
      { id: 'projects', name: 'Projects', depth: 1, parentPath: 'Work' },
      { id: 'archive', name: 'Archive', depth: 2, parentPath: 'Work / Projects' },
      { id: 'old', name: 'Old', depth: 3, parentPath: 'Work / Projects / Archive' },
    ])
  })

  it('moving a root folder leaves only the other branches', () => {
    expect(moveTargets(folders, 'work').map((t) => t.id)).toEqual(['personal', 'health'])
  })

  it('survives a cyclic parent chain', () => {
    const cyclic: FolderNode[] = [
      { id: 'a', name: 'A', parentId: 'b' },
      { id: 'b', name: 'B', parentId: 'a' },
      { id: 'c', name: 'C', parentId: null },
    ]
    expect([...selfAndDescendants(cyclic, 'a')].sort()).toEqual(['a', 'b'])
    expect(moveTargets(cyclic, 'c')).toEqual([])
  })
})

/** Renders the dialog behind an opener button, as the Folders screen does. */
function renderDialog(
  folder: FolderNode,
  onConfirm: (parentId: string | null) => Promise<unknown> | void = vi.fn(),
) {
  const onClose = vi.fn()
  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open move
        </button>
        <button type="button">Behind the dialog</button>
        {open ? (
          <MoveFolderDialog
            folders={folders}
            folder={folder}
            onConfirm={onConfirm}
            onClose={() => {
              onClose()
              setOpen(false)
            }}
          />
        ) : null}
      </>
    )
  }
  const user = userEvent.setup()
  render(<Harness />)
  return { user, onClose, opener: screen.getByRole('button', { name: 'Open move' }) }
}

async function openWith(user: ReturnType<typeof userEvent.setup>, opener: HTMLElement) {
  await user.click(opener)
  return screen.getByRole('dialog', { name: /Move folder/ })
}

describe('MoveFolderDialog', () => {
  it('is a modal radio group: vault root + allowed folders, current location checked and marked', async () => {
    const { user, opener } = renderDialog(byId('projects'))
    const dialog = await openWith(user, opener)
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleName('Move folder “Projects”')

    const group = within(dialog).getByRole('group', { name: 'Destination' })
    const radios = within(group).getAllByRole('radio')
    // Accessible names carry the full path; the visual indent shows the tree.
    expect(radios.map((r) => r.getAttribute('value'))).toEqual([
      '',
      'personal',
      'health',
      'work',
      'admin',
    ])
    expect(within(group).getByRole('radio', { name: 'Vault root' })).not.toBeChecked()
    expect(within(group).getByRole('radio', { name: 'Personal / Health' })).toBeInTheDocument()
    expect(within(group).getByRole('radio', { name: /^Work \(current location\)$/ })).toBeChecked()
    // The folder itself and its descendants are not offered.
    for (const excluded of ['Projects', 'Archive', 'Old']) {
      expect(within(group).queryByRole('radio', { name: new RegExp(excluded) })).toBeNull()
    }
    // Nothing to do until another destination is chosen.
    expect(within(dialog).getByRole('button', { name: 'Move' })).toBeDisabled()
  })

  it('a root folder has the vault root as its current location', async () => {
    const { user, opener } = renderDialog(byId('personal'))
    const dialog = await openWith(user, opener)
    expect(
      within(dialog).getByRole('radio', { name: 'Vault root (current location)' }),
    ).toBeChecked()
    expect(within(dialog).queryByRole('radio', { name: /Health/ })).toBeNull()
  })

  it('keyboard only: focus on the current location, arrows choose, Enter moves, focus returns to the opener', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const { user, onClose, opener } = renderDialog(byId('projects'), onConfirm)
    opener.focus()
    await user.keyboard('{Enter}')
    const dialog = screen.getByRole('dialog', { name: /Move folder/ })
    expect(document.activeElement).toBe(
      within(dialog).getByRole('radio', { name: 'Work (current location)' }),
    )

    await user.keyboard('{ArrowDown}') // Work → Admin
    expect(within(dialog).getByRole('radio', { name: 'Work / Admin' })).toBeChecked()
    await user.keyboard('{Enter}') // implicit submission of the form

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith('admin')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(opener)
  })

  it('keyboard only: Tab reaches Move, the vault root is chosen with the arrows', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const { user, opener } = renderDialog(byId('archive'), onConfirm)
    opener.focus()
    await user.keyboard('{Enter}')
    const dialog = screen.getByRole('dialog', { name: /Move folder/ })
    // Archive sits in Projects (last option): up five times reaches Vault root.
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}')
    expect(within(dialog).getByRole('radio', { name: 'Vault root' })).toBeChecked()
    await user.tab() // Cancel
    await user.tab() // Move
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Move' }))
    await user.keyboard(' ')
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(null))
  })

  it('single click: one click on a destination, one on Move — no drag', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    const { user, onClose, opener } = renderDialog(byId('health'), onConfirm)
    const dialog = await openWith(user, opener)
    await user.click(within(dialog).getByText('Archive'))
    expect(within(dialog).getByRole('radio', { name: 'Work / Projects / Archive' })).toBeChecked()
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onConfirm).toHaveBeenCalledWith('archive')
  })

  it('an API error is shown inside the dialog, which stays open; another try can succeed', async () => {
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiError({
          message: 'Folder move would create a cycle.',
          kind: 'http',
          httpStatus: 409,
        }),
      )
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(undefined)
    const { user, onClose, opener } = renderDialog(byId('health'), onConfirm)
    const dialog = await openWith(user, opener)
    await user.click(within(dialog).getByRole('radio', { name: 'Work' }))
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Folder move would create a cycle.',
    )
    // Field primitive (t_66e49b6d): the failure describes the destination group.
    expect(within(dialog).getByRole('group', { name: 'Destination' })).toHaveAccessibleDescription(
      'Folder move would create a cycle.',
    )
    expect(screen.getByRole('dialog')).toBe(dialog)
    expect(onClose).not.toHaveBeenCalled()

    // No API message → generic text; the button is usable again.
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))
    await waitFor(() =>
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Could not move the folder.'),
    )
    expect(onClose).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(onConfirm).toHaveBeenCalledTimes(3)
  })

  it('disables Move while the request runs', async () => {
    let resolve: () => void = () => {}
    const onConfirm = vi.fn(() => new Promise<void>((r) => (resolve = r)))
    const { user, opener } = renderDialog(byId('health'), onConfirm)
    const dialog = await openWith(user, opener)
    await user.click(within(dialog).getByRole('radio', { name: 'Work' }))
    await user.click(within(dialog).getByRole('button', { name: 'Move' }))
    expect(within(dialog).getByRole('button', { name: 'Moving…' })).toBeDisabled()
    resolve()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('Escape cancels without moving and gives focus back to the opener', async () => {
    const onConfirm = vi.fn()
    const { user, onClose, opener } = renderDialog(byId('projects'), onConfirm)
    const dialog = await openWith(user, opener)
    await user.click(within(dialog).getByRole('radio', { name: 'Vault root' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener)
  })

  it('Cancel and a backdrop click close without moving; a click inside does not', async () => {
    const onConfirm = vi.fn()
    const { user, onClose, opener } = renderDialog(byId('projects'), onConfirm)
    let dialog = await openWith(user, opener)
    await user.click(within(dialog).getByText('Destination'))
    expect(onClose).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    dialog = await openWith(user, opener)
    await user.click(dialog) // the overlay itself
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('traps Tab and Shift+Tab inside the dialog (the radio group is one stop)', async () => {
    const { user, opener } = renderDialog(byId('projects'))
    const dialog = await openWith(user, opener)
    await user.click(within(dialog).getByRole('radio', { name: 'Vault root' }))
    const root = within(dialog).getByRole('radio', { name: 'Vault root' })
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
    const move = within(dialog).getByRole('button', { name: 'Move' })
    const forward = [cancel, move, root, cancel, move, root]
    for (const expected of forward) {
      await user.tab()
      expect(document.activeElement).toBe(expected)
    }
    for (const expected of [move, cancel, root, move]) {
      await user.tab({ shift: true })
      expect(document.activeElement).toBe(expected)
    }
  })
})

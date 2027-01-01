/** @license
 * Unit tests for DeleteResourceDialog (t_21e1cd4b): the confirmation names the
 * entry, starts on Cancel, traps Tab, cancels on Escape / Cancel / backdrop,
 * and shows a failed delete inside the dialog without closing it.
 *
 * AR-4: synthetic data only.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/errors'
import { DELETE_MESSAGES } from '../api/resourceDelete'
import { formatViolations, runAxe } from '../a11y/axe'
import DeleteResourceDialog from './DeleteResourceDialog'

beforeEach(() => {
  // axe's document-title rule: the app sets one per route (RouteFocusManager).
  document.title = 'Delete dialog test'
})

interface HarnessProps {
  onConfirm?: () => Promise<unknown>
  onCancel?: () => void
  name?: string
}

/** The page behind: an opener button, the dialog once opened. */
function Harness({ onConfirm = async () => {}, onCancel = () => {}, name = 'Mail' }: HarnessProps) {
  const [open, setOpen] = useState(false)
  return (
    <main>
      <h1>Page</h1>
      <button type="button" onClick={() => setOpen(true)}>
        Open delete
      </button>
      {open ? (
        <DeleteResourceDialog
          resourceName={name}
          onConfirm={onConfirm}
          onCancel={() => {
            onCancel()
            setOpen(false)
          }}
        />
      ) : null}
    </main>
  )
}

async function open(props: HarnessProps = {}) {
  const user = userEvent.setup()
  render(<Harness {...props} />)
  await user.click(screen.getByRole('button', { name: 'Open delete' }))
  const dialog = screen.getByRole('alertdialog')
  return { user, dialog }
}

function deferred() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('DeleteResourceDialog — content', () => {
  it('is a modal alertdialog named after the entry, described by what happens', async () => {
    const { dialog } = await open({ name: 'Bank — main' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAccessibleName('Delete “Bank — main”?')
    expect(dialog).toHaveAccessibleDescription(
      'The entry “Bank — main” and its password will be removed from your vault. You cannot undo this from the web app.',
    )
    const d = within(dialog)
    expect(d.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
    const del = d.getByRole('button', { name: 'Delete' })
    // Danger style from the primitives (theme tokens), not a local colour.
    expect(del).toHaveClass('btn', 'btn--danger')
  })

  it('opens with the focus on Cancel (a stray Enter cancels)', async () => {
    const onConfirm = vi.fn(async () => {})
    const onCancel = vi.fn()
    const { user, dialog } = await open({ onConfirm, onCancel })
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('has no axe violation, and none with an error shown', async () => {
    const { user, dialog } = await open({
      onConfirm: async () => {
        throw new ApiError({ message: 'x', kind: 'http', httpStatus: 403 })
      },
    })
    let results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
    expect(results.incomplete.map((r) => r.id)).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await within(dialog).findByRole('alert')
    results = await runAxe()
    expect(results.violations, formatViolations(results)).toEqual([])
    expect(results.incomplete.map((r) => r.id)).toEqual([])
  })
})

describe('DeleteResourceDialog — cancel', () => {
  it('Escape cancels without confirming, and the focus returns to the opener', async () => {
    const onConfirm = vi.fn(async () => {})
    const onCancel = vi.fn()
    const { user } = await open({ onConfirm, onCancel })
    await user.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open delete' })).toHaveFocus()
  })

  it('Escape does not reach document listeners behind (the detail window)', async () => {
    const behind = vi.fn()
    document.addEventListener('keydown', behind)
    try {
      const { user } = await open()
      await user.keyboard('{Escape}')
      expect(behind).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', behind)
    }
  })

  it('Cancel cancels', async () => {
    const onConfirm = vi.fn(async () => {})
    const onCancel = vi.fn()
    const { user, dialog } = await open({ onConfirm, onCancel })
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('a click on the backdrop cancels; a click inside does not', async () => {
    const onCancel = vi.fn()
    const { dialog } = await open({ onCancel })
    fireEvent.mouseDown(within(dialog).getByRole('heading'))
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.mouseDown(dialog.parentElement as HTMLElement)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('DeleteResourceDialog — focus trap', () => {
  it('Tab and Shift+Tab cycle between Cancel and Delete', async () => {
    const { user, dialog } = await open()
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' })
    const del = within(dialog).getByRole('button', { name: 'Delete' })
    expect(cancel).toHaveFocus()
    await user.tab()
    expect(del).toHaveFocus()
    await user.tab()
    expect(cancel).toHaveFocus()
    await user.tab({ shift: true })
    expect(del).toHaveFocus()
    await user.tab({ shift: true })
    expect(cancel).toHaveFocus()
  })

  it('Tab from the dialog box itself (after a click on its text) stays inside', async () => {
    const { user, dialog } = await open()
    act(() => dialog.focus())
    await user.tab()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    act(() => dialog.focus())
    await user.tab({ shift: true })
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toHaveFocus()
  })
})

describe('DeleteResourceDialog — confirm', () => {
  it('Delete calls onConfirm once; while it runs both buttons are disabled and Escape is ignored', async () => {
    const pending = deferred()
    const onConfirm = vi.fn(() => pending.promise)
    const onCancel = vi.fn()
    const { user, dialog } = await open({ onConfirm, onCancel })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(within(dialog).getByRole('status')).toHaveTextContent('Deleting…')
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Deleting…' })).toBeDisabled()
    expect(dialog).toHaveAttribute('aria-busy', 'true')
    // The focus stays in the dialog, not on the body.
    expect(dialog).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onCancel).not.toHaveBeenCalled()
    // Tab with every button disabled keeps the focus on the dialog.
    await user.tab()
    expect(dialog).toHaveFocus()
    await act(async () => pending.resolve())
  })

  it.each([
    [403, DELETE_MESSAGES.forbidden('Mail')],
    [404, DELETE_MESSAGES.gone('Mail')],
    [500, DELETE_MESSAGES.unconfirmed('Mail')],
  ])('a %i stays open with its message, then a retry may succeed', async (status, message) => {
    const onConfirm = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new ApiError({ message: 'x', kind: 'http', httpStatus: status }))
      .mockResolvedValueOnce(undefined)
    const { user, dialog } = await open({ onConfirm })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('alertdialog')).toBe(dialog)
    // Back on Delete (it was disabled while the request ran).
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Delete' })).toHaveFocus(),
    )
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull())
  })

  it('a network failure says the outcome is unknown', async () => {
    const { user, dialog } = await open({
      onConfirm: async () => {
        throw new ApiError({ message: 'x', kind: 'network' })
      },
    })
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      DELETE_MESSAGES.unconfirmed('Mail'),
    )
  })
})

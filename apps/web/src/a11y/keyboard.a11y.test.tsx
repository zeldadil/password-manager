/**
 * FE-003l (t_a79d6edc) — keyboard accessibility across the whole vault.
 *
 * WCAG 2.1.1 Keyboard, 2.1.2 No Keyboard Trap, 2.4.3 Focus Order, 2.4.7 Focus
 * Visible (the focus target exists), 4.1.2 Name, Role, Value — measured by
 * driving the real route table with `user-event` (real Tab / Shift+Tab / Enter /
 * Space / Arrow keys / Escape), against a populated vault (`./fakeVault`).
 *
 * 1. **Tab sequence sweep** — on every screen of the route table, Tab from the
 *    top of the document reaches every tab stop exactly once, in DOM order
 *    (no positive tabindex, nothing skipped, no trap), Shift+Tab walks the same
 *    sequence back, every stop has an accessible name, and every composite
 *    widget (the folder tree) exposes exactly one tab stop (roving tabindex).
 * 2. **Vault journey** — search, open the detail modal from a row with Enter
 *    and Space, operate it, close it, open a resource, filter by tag: keyboard
 *    only.
 * 3. **Folder tree** — the WAI-ARIA tree pattern: arrow keys, Home/End,
 *    expand/collapse, Shift+F10 / ContextMenu opens the folder actions.
 * 4. **Modal focus trap** — every modal surface (resource detail, create/rename
 *    folder) takes focus on open, keeps Tab and Shift+Tab inside, closes on
 *    Escape and gives focus back to the control that opened it; the folder
 *    actions menu moves real DOM focus with the arrow keys.
 *
 * Boundary: jsdom loads no stylesheet, so "visible" focus, contrast and target
 * size are not graded here — see `contrast.a11y.test.ts` (token contrast,
 * focus-indicator contrast) and tests/e2e/web/a11y-axe.spec.ts (rendered axe in
 * three engines).
 */

import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RouteObject } from 'react-router'
import { buildRoutes } from '../routes'
import ConnectedAppShell from '../components/layout/ConnectedAppShell'
import { createFakeVault, renderVault, type FakeVault } from './fakeVault'
import { active, describeEl, nameOf, tabbables } from './focus'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Paths of the screens mounted inside the authenticated shell, from the route table. */
function shellPaths(list: readonly RouteObject[]): string[] {
  const out: string[] = []
  for (const route of list) {
    const element = route.element as { type?: unknown } | undefined
    if (element?.type === ConnectedAppShell) {
      out.push(...(route.children ?? []).map((child) => child.path as string))
    } else if (route.children) {
      out.push(...shellPaths(route.children))
    }
  }
  return out
}

const PRE_AUTH = ['/login', '/register', '/unlock'] as const

/** Concrete instance of each shell route + what proves it rendered with data. */
const SHELL: Record<string, { path: string; ready: () => Promise<unknown> }> = {
  '/vault': { path: '/vault', ready: () => screen.findByRole('button', { name: 'View Mail' }) },
  '/resources/new': {
    path: '/resources/new',
    ready: () => screen.findByRole('heading', { level: 1, name: 'New resource' }),
  },
  '/resources/:id': {
    path: '/resources/3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f',
    // Edit mode loads the metadata; it never decrypts the password for display.
    ready: () => screen.findByDisplayValue('mail-user'),
  },
  '/folders': {
    path: '/folders',
    ready: () => within(screen.getByRole('main')).findAllByText(/Projects/),
  },
  '/tags': {
    path: '/tags',
    ready: () => within(screen.getByRole('main')).findAllByText('finance'),
  },
  '/settings': { path: '/settings', ready: () => screen.findByRole('heading', { level: 1 }) },
  '/settings/change-password': {
    path: '/settings/change-password',
    ready: () => screen.findByRole('heading', { level: 1 }),
  },
  '/generator': { path: '/generator', ready: () => screen.findByRole('heading', { level: 1 }) },
  '/import': {
    path: '/import',
    ready: () => screen.findByLabelText('CSV file exported from Firefox or Chrome'),
  },
}

async function settle() {
  // Let pending queries resolve so the sequence is measured on the final DOM.
  await waitFor(() => expect(screen.queryAllByText(/^Loading/)).toEqual([]))
}

/** Tab through the whole document and back, asserting the sequence contract. */
async function sweepTabSequence(user: ReturnType<typeof renderVault>['user']) {
  const positive = Array.from(document.querySelectorAll<HTMLElement>('[tabindex]')).filter(
    (el) => el.tabIndex > 0,
  )
  expect(positive.map(describeEl), 'positive tabindex reorders the sequence').toEqual([])

  const expected = tabbables()
  expect(expected.length).toBeGreaterThanOrEqual(3)

  active()?.blur()
  expect(active()).toBe(document.body)
  const forward: HTMLElement[] = []
  for (let i = 0; i < expected.length; i++) {
    await user.tab()
    forward.push(active() as HTMLElement)
  }
  expect(forward.map(describeEl)).toEqual(expected.map(describeEl))
  expect(forward).toEqual(expected)

  // WCAG 2.4.1: the skip link is the first stop on every screen.
  expect(describeEl(forward[0])).toBe('a "Skip to main content"')

  // 4.1.2: every stop announces a name.
  const unnamed = forward.filter((el) => nameOf(el) === '')
  expect(
    unnamed.map((el) => el.outerHTML.slice(0, 120)),
    'tab stops without a name',
  ).toEqual([])

  // 2.1.2: Shift+Tab walks the same stops back (no trap in either direction).
  const backward: HTMLElement[] = []
  for (let i = 0; i < expected.length - 1; i++) {
    await user.tab({ shift: true })
    backward.push(active() as HTMLElement)
  }
  expect(backward.map(describeEl)).toEqual(expected.slice(0, -1).reverse().map(describeEl))

  // Composite widgets are one tab stop each (roving tabindex), and that stop
  // is one of their items — otherwise their items are unreachable by keyboard.
  for (const tree of document.querySelectorAll('[role="tree"]')) {
    const stops = tabbables(tree)
    expect(stops.map(describeEl), `${describeEl(tree)} must expose one tab stop`).toHaveLength(1)
    expect(stops[0].getAttribute('role')).toBe('treeitem')
  }
}

describe('Tab sequence — every screen of the route table', () => {
  it('covers every shell route the route table declares', () => {
    expect(Object.keys(SHELL).sort()).toEqual(shellPaths(buildRoutes()).sort())
  })

  it.each(Object.keys(SHELL))('%s', async (pattern) => {
    const vault = await createFakeVault()
    const { user } = renderVault(vault, SHELL[pattern].path)
    await SHELL[pattern].ready()
    await screen.findByRole('tree', { name: 'Folders' })
    await settle()

    await sweepTabSequence(user)
    expect(vault.unexpectedRequests).toEqual([])
  })

  it.each(PRE_AUTH)('%s (signed out)', async (path) => {
    const vault = await createFakeVault()
    const { user } = renderVault(vault, path, { signedIn: false })
    await screen.findByRole('heading', { level: 1 })

    await sweepTabSequence(user)
    expect(vault.unexpectedRequests).toEqual([])
  })
})

async function vaultReady(vault: FakeVault, path = '/vault') {
  const utils = renderVault(vault, path)
  await screen.findByRole('button', { name: 'View Mail' })
  await screen.findByRole('tree', { name: 'Folders' })
  await settle()
  return utils
}

/** Press Tab until `target` has focus (fails after a full cycle). */
async function tabTo(user: ReturnType<typeof renderVault>['user'], target: HTMLElement) {
  const limit = tabbables().length + 1
  for (let i = 0; i < limit && active() !== target; i++) await user.tab()
  expect(describeEl(active())).toBe(describeEl(target))
}

/** Tab and Shift+Tab stay inside `dialog` for two full cycles, visiting every stop. */
async function expectFocusTrapped(
  user: ReturnType<typeof renderVault>['user'],
  dialog: HTMLElement,
) {
  const inside = tabbables(dialog)
  expect(inside.length).toBeGreaterThan(1)
  expect(dialog.contains(active()), 'focus starts inside the dialog').toBe(true)
  for (const shift of [false, true]) {
    const seen = new Set<HTMLElement>()
    for (let i = 0; i < inside.length * 2; i++) {
      await user.tab({ shift })
      expect(
        dialog.contains(active()),
        `${shift ? 'Shift+' : ''}Tab #${i + 1} left the dialog for ${describeEl(active())}`,
      ).toBe(true)
      seen.add(active() as HTMLElement)
    }
    expect([...seen].map(describeEl).sort()).toEqual(inside.map(describeEl).sort())
  }
}

describe('vault journey — keyboard only', () => {
  it('searches, then opens the detail modal from a row with Enter and with Space', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, screen.getByRole('searchbox', { name: 'Search' }))
    await user.keyboard('Bank')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'View Mail' })).not.toBeInTheDocument(),
    )
    // The filtered row is reachable and operable.
    const viewBank = screen.getByRole('button', { name: 'View Bank' })
    await tabTo(user, viewBank)
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Bank' })
    expect(active()).toBe(within(dialog).getByRole('button', { name: 'Close' }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(active()).toBe(viewBank)

    await user.keyboard(' ')
    expect(await screen.findByRole('dialog', { name: 'Bank' })).toBeInTheDocument()
  })

  it('reveals and hides the password from the keyboard, inside the modal', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, screen.getByRole('button', { name: 'View Mail' }))
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Mail' })
    await tabTo(user, within(dialog).getByRole('button', { name: 'Reveal password' }))
    await user.keyboard('{Enter}')
    expect(await within(dialog).findByText('Synth-pw-mail-8m2x')).toBeInTheDocument()
    // Focus is not dropped to <body> when Reveal is swapped for Hide.
    const hide = within(dialog).getByRole('button', { name: 'Hide password' })
    expect(dialog.contains(active())).toBe(true)
    await tabTo(user, hide)
    await user.keyboard(' ')
    await waitFor(() => expect(dialog).not.toHaveTextContent('Synth-pw-mail-8m2x'))
    expect(dialog.contains(active())).toBe(true)
  })

  it('opens a resource with Enter and moves focus to the new page', async () => {
    const vault = await createFakeVault()
    const { user, router } = await vaultReady(vault)

    await tabTo(user, screen.getByRole('link', { name: 'Open Mail' }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/resources\//))
    expect(active()).toBe(screen.getByRole('main'))
    expect(document.title).toBe('Edit resource · Password Manager')
  })

  it('filters by tag from the sidebar and clears the filter, keeping focus in place', async () => {
    const vault = await createFakeVault()
    const { user, router } = await vaultReady(vault)

    const finance = within(screen.getByRole('list', { name: 'Filter by tag' })).getByRole(
      'button',
      { name: 'finance' },
    )
    await tabTo(user, finance)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(router.state.location.search).toContain('tag='))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'View Mail' })).not.toBeInTheDocument(),
    )
    expect(finance).toHaveAttribute('aria-pressed', 'true')

    await tabTo(user, screen.getByRole('button', { name: 'Clear tag filter' }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(router.state.location.search).toBe(''))
    expect(active()).toBe(screen.getByRole('searchbox', { name: 'Search' }))
  })

  it('reaches every primary navigation entry and lands focus on <main> after each', async () => {
    const vault = await createFakeVault()
    const { user, router } = await vaultReady(vault)
    const nav = screen.getByRole('navigation', { name: 'Primary' })

    for (const [label, path] of [
      ['Folders', '/folders'],
      ['Tags', '/tags'],
      ['Generator', '/generator'],
      ['Settings', '/settings'],
      ['Vault', '/vault'],
    ] as const) {
      await tabTo(user, within(nav).getByRole('link', { name: label }))
      await user.keyboard('{Enter}')
      await waitFor(() => expect(router.state.location.pathname).toBe(path))
      expect(describeEl(active()), `focus after opening ${label}`).toBe('main ""')
      expect(within(nav).getByRole('link', { name: label })).toHaveAttribute('aria-current', 'page')
    }
  })
})

describe('sidebar folder tree — WAI-ARIA tree keyboard pattern', () => {
  function treeitem(name: string) {
    return within(screen.getByRole('tree', { name: 'Folders' })).getByRole('treeitem', { name })
  }

  it('is one tab stop; arrows, Home and End move focus; Right/Left expand and collapse', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, treeitem('Work'))
    expect(treeitem('Work')).toHaveAttribute('aria-expanded', 'false')

    await user.keyboard('{ArrowDown}')
    expect(active()).toBe(treeitem('Personal'))
    await user.keyboard('{ArrowUp}')
    expect(active()).toBe(treeitem('Work'))

    // Right on a collapsed parent expands it; Right again enters the first child.
    await user.keyboard('{ArrowRight}')
    expect(treeitem('Work')).toHaveAttribute('aria-expanded', 'true')
    expect(active()).toBe(treeitem('Work'))
    await user.keyboard('{ArrowRight}')
    expect(active()).toBe(treeitem('Projects'))

    // Left on a child goes to its parent; Left on an expanded parent collapses it.
    await user.keyboard('{ArrowLeft}')
    expect(active()).toBe(treeitem('Work'))
    await user.keyboard('{ArrowLeft}')
    expect(treeitem('Work')).toHaveAttribute('aria-expanded', 'false')

    await user.keyboard('{End}')
    expect(active()).toBe(treeitem('Personal'))
    await user.keyboard('{Home}')
    expect(active()).toBe(treeitem('Work'))

    // Roving tabindex: the last focused item is the tree's single tab stop.
    await user.keyboard('{ArrowDown}')
    expect(tabbables(screen.getByRole('tree'))).toEqual([treeitem('Personal')])
  })

  it('Shift+F10 opens the folder actions menu; arrows move real focus; Escape returns to the folder', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, treeitem('Work'))
    await user.keyboard('{Shift>}{F10}{/Shift}')
    const menu = await screen.findByRole('menu', { name: 'Actions for Work' })
    const items = within(menu).getAllByRole('menuitem')
    expect(active()).toBe(items[0])

    await user.keyboard('{ArrowDown}')
    expect(active()).toBe(items[1])
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(active()).toBe(items[items.length - 1])
    await user.keyboard('{Home}')
    expect(active()).toBe(items[0])
    await user.keyboard('{End}')
    expect(active()).toBe(items[items.length - 1])

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(active()).toBe(treeitem('Work'))
  })

  it('the ContextMenu key opens the menu too, and Tab closes it back onto the folder', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, treeitem('Work'))
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{ContextMenu}')
    expect(await screen.findByRole('menu', { name: 'Actions for Personal' })).toBeInTheDocument()
    await user.tab()
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(active()).toBe(treeitem('Personal'))
    // ...and the tab sequence continues from there: no trap.
    await user.tab()
    expect(screen.getByRole('tree').contains(active())).toBe(false)
  })
})

describe('modal focus trap', () => {
  it('resource detail: focus on open, Tab/Shift+Tab trapped, Escape restores the opener', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    const view = screen.getByRole('button', { name: 'View Mail' })
    await tabTo(user, view)
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Mail' })
    await within(dialog).findByRole('button', { name: 'Reveal password' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')

    await expectFocusTrapped(user, dialog)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(active()).toBe(view)
  })

  it('rename folder (from the folder actions menu): trapped, Escape restores the folder', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, treeitem('Work'))
    await user.keyboard('{ArrowDown}')
    expect(active()).toBe(treeitem('Personal'))
    await user.keyboard('{Shift>}{F10}{/Shift}')
    await screen.findByRole('menu', { name: 'Actions for Personal' })
    await user.keyboard('{ArrowDown}{Enter}') // Rename…

    const dialog = await screen.findByRole('dialog', { name: 'Rename folder' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(active()).toBe(within(dialog).getByRole('textbox', { name: 'Name' }))

    await expectFocusTrapped(user, dialog)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(active()).toBe(treeitem('Personal'))
  })

  it('create subfolder: trapped, Cancel with the keyboard restores the folder', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, treeitem('Work'))
    await user.keyboard('{ContextMenu}')
    await screen.findByRole('menu', { name: 'Actions for Work' })
    await user.keyboard('{Enter}') // Create subfolder

    const dialog = await screen.findByRole('dialog', { name: 'Create subfolder' })
    await expectFocusTrapped(user, dialog)

    await tabTo(user, within(dialog).getByRole('button', { name: 'Cancel' }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(active()).toBe(treeitem('Work'))
  })

  it('move folder (t_76129850): focus on the current location, trapped, Escape restores the folder', async () => {
    const vault = await createFakeVault()
    const { user } = await vaultReady(vault)

    await tabTo(user, treeitem('Work'))
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Shift>}{F10}{/Shift}')
    await screen.findByRole('menu', { name: 'Actions for Personal' })
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}') // Move…

    const dialog = await screen.findByRole('dialog', { name: 'Move folder “Personal”' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(active()).toBe(
      within(dialog).getByRole('radio', { name: 'Vault root (current location)' }),
    )
    // Choose another destination so Move is enabled, then check the trap.
    await user.keyboard('{ArrowDown}')
    expect(within(dialog).getByRole('button', { name: 'Move' })).toBeEnabled()
    await expectFocusTrapped(user, dialog)

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(active()).toBe(treeitem('Personal'))
    expect(vault.unexpectedRequests).toEqual([])
  })

  function treeitem(name: string) {
    return within(screen.getByRole('tree', { name: 'Folders' })).getByRole('treeitem', { name })
  }
})

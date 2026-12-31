/**
 * FE-003l (t_a79d6edc) — screen-reader labels, roles and states on a populated
 * vault.
 *
 * The FE-001k sweep (`routes.a11y.test.tsx`) grades every route without an API,
 * i.e. loading/error states. Rows, row actions, the folder tree, the tag filter,
 * the detail modal and the folder popups only exist with data, so this spec
 * grades them: axe-core (jsdom-evaluable rules; the harness in `./axe.ts`) on
 * every shell screen and on each interactive state, plus name/state contracts
 * axe has no rule for (WCAG 2.4.6 distinct control names, 4.1.2 states,
 * 4.1.3 status messages, and a secret never sent to a live region).
 *
 * A green axe run requires violations == [] AND incomplete == [], plus the
 * naming rules in `passes` — so a state that rendered no control cannot pass
 * vacuously.
 */

import { screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatViolations, runAxe } from './axe'
import { createFakeVault, renderVault } from './fakeVault'
import { nameOf } from './focus'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** Naming / ARIA rules every populated screen must actually pass (not just "not fail"). */
const NAMING_PASSES = ['button-name', 'link-name', 'aria-allowed-attr', 'aria-valid-attr-value']

async function expectAxeClean(state: string, extraPasses: readonly string[] = []) {
  const results = await runAxe()
  expect(formatViolations(results), state).toBe('')
  expect(
    results.incomplete.map((r) => r.id),
    `${state}: axe could not decide`,
  ).toEqual([])
  const passed = results.passes.map((r) => r.id)
  for (const rule of [...NAMING_PASSES, ...extraPasses]) {
    expect(passed, `${state}: ${rule} did not pass`).toContain(rule)
  }
}

async function settle() {
  await waitFor(() => expect(screen.queryAllByText(/^Loading/)).toEqual([]))
}

const SCREENS: ReadonlyArray<{ path: string; ready: () => Promise<unknown>; passes?: string[] }> = [
  {
    path: '/vault',
    ready: () => screen.findByRole('button', { name: 'View Mail' }),
    passes: ['label'],
  },
  {
    path: '/resources/new',
    ready: () => screen.findByRole('heading', { level: 1, name: 'New resource' }),
    passes: ['label', 'select-name'],
  },
  {
    path: '/resources/3c9d8e7f-6a5b-4c3d-9e2f-1a0b9c8d7e6f',
    ready: () => screen.findByDisplayValue('mail-user'),
    passes: ['label'],
  },
  {
    path: '/folders',
    ready: () => within(screen.getByRole('main')).findAllByText(/Projects/),
    passes: ['label'],
  },
  { path: '/tags', ready: () => within(screen.getByRole('main')).findAllByText('finance') },
  { path: '/settings', ready: () => screen.findByRole('heading', { level: 1 }) },
  {
    path: '/settings/change-password',
    ready: () => screen.findByRole('heading', { level: 1 }),
    passes: ['label'],
  },
  {
    path: '/generator',
    ready: () => screen.findByRole('heading', { level: 1 }),
    passes: ['label'],
  },
]

describe('axe on populated screens (names, roles, states)', () => {
  it.each(SCREENS)('$path', async ({ path, ready, passes }) => {
    const vault = await createFakeVault()
    renderVault(vault, path)
    await ready()
    await screen.findByRole('tree', { name: 'Folders' })
    await screen.findByRole('list', { name: 'Filter by tag' })
    await settle()

    await expectAxeClean(path, passes)
    expect(vault.unexpectedRequests).toEqual([])
  })
})

async function vaultReady() {
  const vault = await createFakeVault()
  const utils = renderVault(vault, '/vault')
  await screen.findByRole('button', { name: 'View Mail' })
  await screen.findByRole('tree', { name: 'Folders' })
  await settle()
  return { vault, ...utils }
}

describe('axe on interactive states', () => {
  it('detail modal, masked then revealed', async () => {
    const { user } = await vaultReady()
    await user.click(screen.getByRole('button', { name: 'View Mail' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mail' })
    await within(dialog).findByRole('button', { name: 'Reveal password' })
    await expectAxeClean('detail modal, masked', ['aria-dialog-name'])

    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    await within(dialog).findByText('Synth-pw-mail-8m2x')
    await expectAxeClean('detail modal, revealed', ['aria-dialog-name'])
  })

  it('tag filter active', async () => {
    const { user } = await vaultReady()
    await user.click(screen.getByRole('button', { name: 'finance' }))
    await screen.findByRole('group', { name: 'Active tag filter' })
    await settle()
    await expectAxeClean('tag filter active')
  })

  it('folder tree expanded, then its actions menu open', async () => {
    const { user } = await vaultReady()
    await user.click(screen.getByRole('button', { name: 'Expand Work' }))
    await screen.findByRole('treeitem', { name: 'Projects' })
    await expectAxeClean('tree expanded', ['aria-required-children', 'aria-required-parent'])

    screen.getByRole('treeitem', { name: 'Projects' }).focus()
    await user.keyboard('{Shift>}{F10}{/Shift}')
    await screen.findByRole('menu', { name: 'Actions for Projects' })
    await expectAxeClean('folder actions menu open', ['aria-required-children'])
  })

  it('rename folder dialog open', async () => {
    const { user } = await vaultReady()
    screen.getByRole('treeitem', { name: 'Work' }).focus()
    await user.keyboard('{Shift>}{F10}{/Shift}{ArrowDown}{Enter}')
    await screen.findByRole('dialog', { name: 'Rename folder' })
    await expectAxeClean('rename dialog', ['aria-dialog-name', 'label'])
  })

  it('move folder dialog open (t_76129850)', async () => {
    const { user } = await vaultReady()
    screen.getByRole('treeitem', { name: 'Work' }).focus()
    await user.keyboard('{Shift>}{F10}{/Shift}{ArrowDown}{ArrowDown}{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Move folder “Work”' })
    expect(within(dialog).getByRole('group', { name: 'Destination' })).toBeInTheDocument()
    await expectAxeClean('move dialog', ['aria-dialog-name', 'label'])
  })
})

describe('name and state contracts axe has no rule for', () => {
  it('every control in the vault table has a distinct name that says which row it acts on', async () => {
    await vaultReady()
    const table = screen.getByRole('table')
    const controls = [
      ...within(table).getAllByRole('button'),
      ...within(table).getAllByRole('link'),
    ]
    const names = controls.map(nameOf)
    expect(names.sort()).toEqual(
      ['Edit Bank', 'Edit Mail', 'Open Bank', 'Open Mail', 'View Bank', 'View Mail'].sort(),
    )
    // The View buttons announce that they open a dialog.
    for (const view of within(table).getAllByRole('button', { name: /^View / })) {
      expect(view).toHaveAttribute('aria-haspopup', 'dialog')
    }
    // Column headers are real headers, so each cell is announced with its column.
    expect(within(table).getAllByRole('columnheader').map(nameOf)).toEqual([
      'Name',
      'Username',
      'URI',
      'Folder',
      'Tags',
      'Actions',
    ])
    expect(within(table).getByRole('list', { name: 'Tags for Mail' })).toHaveTextContent('email')
  })

  it('the folder tree exposes name, level and expanded state on each folder', async () => {
    const { user } = await vaultReady()
    const tree = screen.getByRole('tree', { name: 'Folders' })
    const work = within(tree).getByRole('treeitem', { name: 'Work' })
    const personal = within(tree).getByRole('treeitem', { name: 'Personal' })

    expect(work).toHaveAttribute('aria-level', '1')
    expect(work).toHaveAttribute('aria-expanded', 'false')
    // A leaf has no expanded state at all (not "collapsed").
    expect(personal).not.toHaveAttribute('aria-expanded')

    await user.click(within(tree).getByRole('button', { name: 'Expand Work' }))
    expect(work).toHaveAttribute('aria-expanded', 'true')
    const projects = within(tree).getByRole('treeitem', { name: 'Projects' })
    expect(projects).toHaveAttribute('aria-level', '2')
    expect(within(work).getByRole('group')).toContainElement(projects)
  })

  it('the tag filter buttons expose their on/off state, and the active filter is named', async () => {
    const { user } = await vaultReady()
    const filters = screen.getByRole('list', { name: 'Filter by tag' })
    const finance = within(filters).getByRole('button', { name: 'finance' })
    expect(finance).toHaveAttribute('aria-pressed', 'false')

    await user.click(finance)
    expect(finance).toHaveAttribute('aria-pressed', 'true')
    const active = await screen.findByRole('group', { name: 'Active tag filter' })
    expect(active).toHaveTextContent('Tag: finance')
    // The result count is announced politely, with the filter in it.
    await waitFor(() =>
      expect(screen.getByText(/resource(s)? tagged/)).toHaveTextContent(
        '1 resource tagged “finance”',
      ),
    )
    expect(screen.getByText(/resource(s)? tagged/)).toHaveAttribute('aria-live', 'polite')
  })

  it('the masked password is announced as hidden, and the revealed one is never announced', async () => {
    const { user } = await vaultReady()
    await user.click(screen.getByRole('button', { name: 'View Mail' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mail' })
    await within(dialog).findByRole('button', { name: 'Reveal password' })

    // Masked: the bullets are hidden from assistive technology, a text says so.
    expect(within(dialog).getByText('Password hidden')).toBeInTheDocument()
    const bullets = within(dialog).getByText('••••••••')
    expect(bullets).toHaveAttribute('aria-hidden', 'true')

    await user.click(within(dialog).getByRole('button', { name: 'Reveal password' }))
    const secret = await within(dialog).findByText('Synth-pw-mail-8m2x')
    // Read on demand only: no live region above it, so it is never spoken unprompted.
    expect(secret.closest('[aria-live], [role="status"], [role="alert"], [role="log"]')).toBeNull()
    expect(secret.closest('[translate="no"]')).not.toBeNull()

    // Copy feedback is a polite status message (WCAG 4.1.3), without the secret.
    vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    await user.click(within(dialog).getByRole('button', { name: 'Copy password' }))
    const notice = await within(dialog).findByText('Password copied.')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).not.toHaveTextContent('Synth-pw-mail-8m2x')
  })

  it('header controls: the theme toggle names its action without a contradictory pressed state', async () => {
    const { user } = await vaultReady()
    const toggle = screen.getByRole('button', { name: 'Switch to light mode' })
    expect(toggle).not.toHaveAttribute('aria-pressed')
    // WCAG 2.5.3 Label in Name: the visible text is part of the accessible name.
    expect(nameOf(toggle).toLowerCase()).toContain(toggle.textContent!.toLowerCase())
    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Switch to dark mode' })).toBe(toggle)

    const lock = screen.getByRole('button', { name: 'Lock vault' })
    expect(nameOf(lock).toLowerCase()).toContain(lock.textContent!.toLowerCase())
    const account = screen.getByRole('button', { name: 'Account' })
    expect(account).toHaveAttribute('aria-expanded', 'false')
  })

  it('landmarks are distinctly named, so a screen-reader user can tell them apart', async () => {
    await vaultReady()
    const navs = screen.getAllByRole('navigation').map(nameOf)
    expect(navs).toEqual(['Primary', 'Folders', 'Tags'])
    expect(nameOf(screen.getByRole('complementary'))).toBe('Vault navigation')
    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(screen.getAllByRole('banner')).toHaveLength(1)
  })
})

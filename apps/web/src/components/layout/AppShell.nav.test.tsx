import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import AppShell from './AppShell'
import { SIDEBAR_ID } from './Header'
import { SessionProvider } from '../../auth/SessionProvider'
import type { FolderNode, TagNode } from './types'

/**
 * Narrow-screen navigation (FE redesign 4/4, t_f64ea39f, criterion 2).
 *
 * Below 768px layout.css hides the sidebar unless the shell carries
 * `app-shell--nav-open`, and shows the header's "Navigation menu" toggle
 * (layout.css.test.ts pins those rules; jsdom applies no stylesheet). These
 * tests pin the behaviour behind the class: the disclosure wiring, where focus
 * goes, and every way the navigation collapses again — Escape, the toggle,
 * and any navigation, which stays client-side.
 */

const folders: FolderNode[] = [
  { id: 'work', name: 'Work', parentId: null },
  { id: 'eng', name: 'Engineering', parentId: 'work' },
]
const tags: TagNode[] = [{ id: 't1', name: 'Production' }]

function renderShell() {
  const router = createMemoryRouter(
    [
      {
        element: (
          <SessionProvider>
            <AppShell folders={folders} tags={tags} />
          </SessionProvider>
        ),
        children: [
          { path: '/vault', element: <h1>Vault content</h1> },
          { path: '/tags', element: <h1>Tags content</h1> },
        ],
      },
    ],
    { initialEntries: ['/vault'] },
  )
  const user = userEvent.setup()
  const utils = render(<RouterProvider router={router} />)
  const shell = utils.container.querySelector('.app-shell') as HTMLElement
  const toggle = () => screen.getByRole('button', { name: 'Navigation menu' })
  return { router, user, shell, toggle }
}

describe('AppShell — collapsible navigation (narrow screens)', () => {
  it('starts collapsed; the toggle is a disclosure controlling the sidebar', () => {
    const { shell, toggle } = renderShell()

    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(toggle()).toHaveAttribute('aria-controls', SIDEBAR_ID)
    expect(document.getElementById(SIDEBAR_ID)).toBe(screen.getByRole('complementary'))
    expect(shell).not.toHaveClass('app-shell--nav-open')
  })

  it('opens from the keyboard and moves focus to the first navigation entry', async () => {
    const { user, shell, toggle } = renderShell()

    toggle().focus()
    await user.keyboard('{Enter}')

    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(shell).toHaveClass('app-shell--nav-open')
    const primary = screen.getByRole('navigation', { name: 'Primary' })
    expect(document.activeElement).toBe(within(primary).getByRole('link', { name: 'Vault' }))
  })

  it('collapses on Escape from inside the navigation and gives focus back to the toggle', async () => {
    const { user, shell, toggle } = renderShell()

    await user.click(toggle())
    await user.tab() // further into the sidebar
    expect(screen.getByRole('complementary').contains(document.activeElement)).toBe(true)
    await user.keyboard('{Escape}')

    expect(shell).not.toHaveClass('app-shell--nav-open')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(document.activeElement).toBe(toggle())
  })

  it('collapses on Escape from the toggle itself', async () => {
    const { user, shell, toggle } = renderShell()

    await user.click(toggle())
    toggle().focus()
    await user.keyboard('{Escape}')

    expect(shell).not.toHaveClass('app-shell--nav-open')
  })

  it('ignores Escape outside the navigation', async () => {
    const { user, shell, toggle } = renderShell()

    await user.click(toggle())
    screen.getByRole('main').focus()
    await user.keyboard('{Escape}')

    expect(shell).toHaveClass('app-shell--nav-open')
  })

  it('leaves Escape to the folder actions menu: the menu closes, the navigation stays open', async () => {
    const { user, shell, toggle } = renderShell()

    await user.click(toggle())
    const work = screen.getByRole('treeitem', { name: 'Work' })
    act(() => work.focus()) // the tree tracks its focused item in state
    await user.keyboard('{Shift>}{F10}{/Shift}')
    expect(await screen.findByRole('menu')).toBeInTheDocument()

    await user.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(shell).toHaveClass('app-shell--nav-open')
  })

  it('collapses when the toggle is pressed again', async () => {
    const { user, shell, toggle } = renderShell()

    await user.click(toggle())
    await user.click(toggle())

    expect(shell).not.toHaveClass('app-shell--nav-open')
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  })

  it('collapses after a navigation, which stays client-side', async () => {
    const { user, router, shell, toggle } = renderShell()

    await user.click(toggle())
    await user.click(screen.getByRole('link', { name: 'Tags' }))

    expect(router.state.location.pathname).toBe('/tags')
    expect(screen.getByRole('heading', { name: 'Tags content' })).toBeInTheDocument()
    expect(shell).not.toHaveClass('app-shell--nav-open')
  })

  it('collapses after a tag filter changes the query string', async () => {
    const { user, router, shell, toggle } = renderShell()

    await user.click(toggle())
    // AppShell alone has no filter handler: drive the location the way
    // ConnectedAppShell's onFilterTag does.
    await act(() => router.navigate('/vault?tag=t1'))

    await waitFor(() => expect(shell).not.toHaveClass('app-shell--nav-open'))
  })
})

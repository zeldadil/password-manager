/**
 * Shell primary navigation (t_8654c4d8, criterion 1).
 *
 * Renders the production route table (signed in) and drives the sidebar's
 * primary nav: each of the five screens has a link with its accessible name, the
 * link of the current route carries aria-current="page", and a click swaps the
 * routed screen client-side. The expected list is written out here on purpose
 * (not imported from PrimaryNav): removing, renaming or re-pointing a link turns
 * this file red.
 */
import { createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { authenticatedTestSession } from '../../auth/testSession'
import { createQueryClient } from '../../queryClient'
import { buildRoutes } from '../../routes'

const EXPECTED_LINKS = [
  { name: 'Vault', path: '/vault', heading: 'Vault' },
  { name: 'Folders', path: '/folders', heading: 'Folders' },
  { name: 'Tags', path: '/tags', heading: 'Tags' },
  { name: 'Generator', path: '/generator', heading: 'Generator' },
  { name: 'Settings', path: '/settings', heading: 'Settings' },
] as const

function renderAt(path: string) {
  const router = createMemoryRouter(buildRoutes({ initialSession: authenticatedTestSession() }), {
    initialEntries: [path],
  })
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

const primaryNav = () => screen.getByRole('navigation', { name: 'Primary' })
const navLink = (name: string) => within(primaryNav()).getByRole('link', { name })

describe('PrimaryNav — shell links (t_8654c4d8)', () => {
  it('lists exactly the five shell screens, in order, with their accessible names and targets', () => {
    renderAt('/vault')

    const links = within(primaryNav()).getAllByRole('link')
    expect(links.map((a) => a.textContent)).toEqual(EXPECTED_LINKS.map((l) => l.name))
    for (const { name, path } of EXPECTED_LINKS) {
      expect(navLink(name).getAttribute('href')).toBe(path)
    }
  })

  it('sits in the sidebar (complementary landmark), as a labelled navigation landmark', () => {
    renderAt('/vault')

    expect(
      within(screen.getByRole('complementary')).getByRole('navigation', { name: 'Primary' }),
    ).toBe(primaryNav())
  })

  it.each(EXPECTED_LINKS)(
    'the $name link opens $path client-side and becomes the only active link',
    async ({ name, path, heading }) => {
      const user = userEvent.setup()
      // Start from another screen so every link is a real transition.
      const router = renderAt(path === '/vault' ? '/settings' : '/vault')

      await user.click(navLink(name))

      expect(router.state.location.pathname).toBe(path)
      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeTruthy()
      const current = within(primaryNav())
        .getAllByRole('link')
        .filter((a) => a.getAttribute('aria-current') === 'page')
      expect(current).toEqual([navLink(name)])
      expect(navLink(name).className).toContain('primary-nav__link--active')
    },
  )

  it('keeps Settings active on its sub-page (/settings/change-password)', () => {
    renderAt('/settings/change-password')

    expect(navLink('Settings').getAttribute('aria-current')).toBe('page')
    expect(navLink('Vault').getAttribute('aria-current')).toBeNull()
  })

  it('marks no link active on a screen it does not list (/resources/new)', () => {
    renderAt('/resources/new')

    for (const { name } of EXPECTED_LINKS) {
      expect(navLink(name).getAttribute('aria-current')).toBeNull()
    }
  })

  it('cancels the browser’s default navigation (no document load) on a plain click', () => {
    renderAt('/vault')

    for (const { name } of EXPECTED_LINKS) {
      const click = createEvent.click(navLink(name), { button: 0 })
      fireEvent(navLink(name), click)
      expect(click.defaultPrevented, `${name} link let the browser load a document`).toBe(true)
    }
  })
})

import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TopbarPortal from './TopbarPortal'
import { TopbarSlotContext } from './topbarSlot'
import { createFakeVault, renderVault } from '../../a11y/fakeVault'
import { monogram } from '../../pages/vaultMonogram'

/**
 * The topbar page slot (FE redesign 4/4, t_f64ea39f): the mockup's topbar
 * search, rendered by VaultPage into the shell header through a portal.
 */

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('TopbarPortal', () => {
  it('renders in place when no shell provides a slot', () => {
    const { container } = render(
      <div data-testid="page">
        <TopbarPortal>
          <span>slotted</span>
        </TopbarPortal>
      </div>,
    )
    expect(within(screen.getByTestId('page')).getByText('slotted')).toBeInTheDocument()
    expect(container.textContent).toBe('slotted')
  })

  it('renders nothing while the shell slot is not mounted yet', () => {
    const { container } = render(
      <TopbarSlotContext.Provider value={null}>
        <TopbarPortal>
          <span>slotted</span>
        </TopbarPortal>
      </TopbarSlotContext.Provider>,
    )
    expect(container.textContent).toBe('')
    expect(screen.queryByText('slotted')).toBeNull()
  })

  it('renders into the slot element when there is one', () => {
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    render(
      <div data-testid="page">
        <TopbarSlotContext.Provider value={slot}>
          <TopbarPortal>
            <span>slotted</span>
          </TopbarPortal>
        </TopbarSlotContext.Provider>
      </div>,
    )
    expect(slot.textContent).toBe('slotted')
    expect(within(screen.getByTestId('page')).queryByText('slotted')).toBeNull()
    slot.remove()
  })
})

describe('the vault search sits in the topbar', () => {
  it('on /vault, the searchbox is in the banner, not in the main content', async () => {
    const vault = await createFakeVault()
    renderVault(vault, '/vault')
    await screen.findByRole('button', { name: 'View Mail' })

    const banner = screen.getByRole('banner')
    expect(within(banner).getByRole('searchbox', { name: 'Search' })).toBeInTheDocument()
    expect(within(screen.getByRole('main')).queryByRole('searchbox')).toBeNull()
  })

  it('leaves the topbar slot empty on the other screens', async () => {
    const vault = await createFakeVault()
    renderVault(vault, '/generator')
    await screen.findByRole('heading', { level: 1 })

    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.querySelector('.app-header__page')?.childNodes).toHaveLength(0)
  })
})

describe('vault row monogram', () => {
  it('is the first letter or digit, upper-cased', () => {
    expect(monogram('mail')).toBe('M')
    expect(monogram('  — 2fa codes')).toBe('2')
    expect(monogram('élan')).toBe('É')
  })

  it('falls back to ? for a name with no letter or digit', () => {
    expect(monogram('')).toBe('?')
    expect(monogram('—!')).toBe('?')
  })
})

import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type Ref } from 'react'
import { Link } from 'react-router'
import { useThemeStore } from '../../stores/themeStore'
import { useSession } from '../../auth/SessionProvider'
import { LockIcon, MenuIcon, MoonIcon, SunIcon } from './icons'

/** id of the sidebar the narrow-screen navigation toggle discloses. */
export const SIDEBAR_ID = 'app-sidebar'

export interface HeaderProps {
  appName?: string
  userName?: string
  /**
   * Narrow screens (redesign 4/4, t_f64ea39f): the sidebar collapses behind a
   * toggle. Given by AppShell; without it (Header on its own) no toggle renders.
   * CSS shows the toggle only below the sidebar breakpoint.
   */
  onToggleNav?: () => void
  navOpen?: boolean
  navToggleRef?: Ref<HTMLButtonElement>
  /** Receives the topbar's page slot (see topbarSlot.ts). */
  pageSlotRef?: Ref<HTMLDivElement>
}

export default function Header({
  appName = 'Password Manager',
  userName,
  onToggleNav,
  navOpen = false,
  navToggleRef,
  pageSlotRef,
}: HeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const { theme, toggleTheme } = useThemeStore()
  const { lock, signOut } = useSession()

  const handleLock = async () => {
    await lock()
  }

  // Sign out ends the session: tokens and the in-memory vault key are dropped
  // (FE-OPB-1, t_2d3834a5), then the user lands on /login.
  const handleSignOut = async () => {
    setMenuOpen(false)
    await signOut()
  }

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'Escape' && menuOpen) {
      event.preventDefault()
      setMenuOpen(false)
      toggleRef.current?.focus()
    }
  }

  const themeAction = `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`

  return (
    <header className="app-header">
      <div className="app-header__start">
        {onToggleNav ? (
          <button
            ref={navToggleRef}
            type="button"
            className="btn btn--ghost btn--icon app-header__nav-toggle"
            onClick={onToggleNav}
            // Disclosure pattern: a fixed name, the state in aria-expanded.
            aria-label="Navigation menu"
            aria-expanded={navOpen}
            aria-controls={SIDEBAR_ID}
          >
            <MenuIcon />
          </button>
        ) : null}
        <Link to="/vault" className="app-header__brand">
          <span className="app-header__brand-mark" aria-hidden="true">
            <LockIcon size={16} />
          </span>
          <span className="app-header__brand-name">{appName}</span>
        </Link>
      </div>

      {/* The page slot: VaultPage portals its search bar here (topbarSlot.ts). */}
      <div ref={pageSlotRef} className="app-header__page" />

      <div className="app-header__actions">
        <button
          type="button"
          className="btn btn--ghost app-header__lock"
          onClick={handleLock}
          aria-label="Lock vault"
          title="Lock vault"
        >
          <LockIcon />
          <span className="app-header__label">Lock</span>
        </button>

        <button
          type="button"
          className="btn btn--ghost btn--icon app-header__theme-toggle"
          onClick={toggleTheme}
          // The name says what a press does ("Switch to light mode") and changes
          // with the theme, so no aria-pressed as well: "Switch to light mode,
          // pressed" contradicts itself (APG button pattern; t_a79d6edc).
          aria-label={themeAction}
          title={themeAction}
        >
          {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
        </button>

        <div className="app-header__user">
          <button
            ref={toggleRef}
            type="button"
            className="btn btn--ghost app-header__user-toggle"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? 'user-menu' : undefined}
            onClick={() => setMenuOpen((open) => !open)}
            onKeyDown={handleMenuKeyDown}
          >
            <span className="app-header__avatar" aria-hidden="true">
              {(userName ?? 'Account').charAt(0).toUpperCase()}
            </span>
            <span className="app-header__user-name">{userName ?? 'Account'}</span>
          </button>
          {menuOpen && (
            <div id="user-menu" className="app-header__menu">
              <Link
                to="/settings"
                className="app-header__menu-item"
                onClick={() => setMenuOpen(false)}
              >
                Settings
              </Link>
              <button type="button" className="app-header__menu-item" onClick={handleSignOut}>
                Sign out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  )
}

import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Link } from 'react-router'
import { useThemeStore } from '../../stores/themeStore'
import { useSession } from '../../auth/SessionProvider'

export interface HeaderProps {
  appName?: string
  userName?: string
}

export default function Header({ appName = 'Password Manager', userName }: HeaderProps) {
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

  return (
    <header className="app-header">
      <Link to="/vault" className="app-header__brand">
        {appName}
      </Link>

      <div className="app-header__actions">
        <button
          type="button"
          className="app-header__lock"
          onClick={handleLock}
          aria-label="Lock vault"
          title="Lock vault"
        >
          Lock
        </button>

        <button
          type="button"
          className="app-header__theme-toggle"
          onClick={toggleTheme}
          // The name says what a press does ("Switch to light mode") and changes
          // with the theme, so no aria-pressed as well: "Switch to light mode,
          // pressed" contradicts itself (APG button pattern; t_a79d6edc).
          aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
        >
          {theme === 'dark' ? 'Light' : 'Dark'}
        </button>

        <div className="app-header__user">
          <button
            ref={toggleRef}
            type="button"
            className="app-header__user-toggle"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? 'user-menu' : undefined}
            onClick={() => setMenuOpen((open) => !open)}
            onKeyDown={handleMenuKeyDown}
          >
            {userName ?? 'Account'}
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

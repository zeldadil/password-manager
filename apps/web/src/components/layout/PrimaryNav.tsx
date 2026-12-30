import { NavLink } from 'react-router'

/**
 * Primary navigation of the authenticated shell (t_8654c4d8).
 *
 * Every entry is a React Router `NavLink`: a click is a client-side navigation
 * (`history.pushState`), never a document load. That matters for SEC-001 — the
 * access token and the vault key live in memory only, so a full page load (typed
 * URL, plain `<a href>`) would drop the session and send the user back to /login.
 *
 * `NavLink` marks the link of the current route with `aria-current="page"` (the
 * accessible active state) and the `primary-nav__link--active` class (the visual
 * one). `/settings` stays active on its sub-pages (`/settings/change-password`).
 */
export const PRIMARY_NAV_ITEMS = [
  { to: '/vault', label: 'Vault' },
  { to: '/folders', label: 'Folders' },
  { to: '/tags', label: 'Tags' },
  { to: '/generator', label: 'Generator' },
  { to: '/settings', label: 'Settings' },
] as const

export default function PrimaryNav() {
  return (
    <nav className="primary-nav" aria-label="Primary">
      <ul className="primary-nav__list">
        {PRIMARY_NAV_ITEMS.map(({ to, label }) => (
          <li key={to} className="primary-nav__item">
            <NavLink
              to={to}
              className={({ isActive }) =>
                isActive ? 'primary-nav__link primary-nav__link--active' : 'primary-nav__link'
              }
            >
              {label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  )
}

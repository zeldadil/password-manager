import { Navigate, Outlet } from 'react-router'
import { useSession } from './SessionProvider'

/**
 * Session route guard (t_a96da1c1).
 *
 * Layout route that wraps every authenticated screen. With no active in-memory
 * session it redirects to /login with `replace`, so the rejected path never
 * stays in history and Back cannot re-enter it. With a session it renders the
 * matched child route (the AppShell and its screens).
 *
 * This is UX only: the backend enforces authentication on every request, so the
 * guard decides what the user sees, never what they are allowed to read.
 */
export default function RequireAuth() {
  const { active } = useSession()

  if (!active) {
    return <Navigate to="/login" replace />
  }

  return <Outlet />
}

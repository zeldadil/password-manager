import { Navigate, type RouteObject } from 'react-router'
import A11yLayout from './a11y/A11yLayout'
import RequireAuth from './auth/RequireAuth'
import type { SessionState } from './auth/SessionProvider'
import ConnectedAppShell from './components/layout/ConnectedAppShell'
import ChangePasswordPage from './pages/ChangePasswordPage'
import FoldersPage from './pages/FoldersPage'
import GeneratorPage from './pages/GeneratorPage'
import ImportPage from './pages/ImportPage'
import LoginPage from './pages/LoginPage'
import NewResourcePage from './pages/NewResourcePage'
import RegisterPage from './pages/RegisterPage'
import ResourcePage from './pages/ResourcePage'
import SettingsPage from './pages/SettingsPage'
import TagsPage from './pages/TagsPage'
import UnlockPage from './pages/UnlockPage'
import VaultPage from './pages/VaultPage'

export interface BuildRoutesOptions {
  /**
   * Seed for the in-memory session. Production never passes it (the app starts
   * with no session); tests use it to render authenticated screens without
   * driving the unlock flow.
   */
  initialSession?: SessionState
}

// Single source of truth for the app's route table. Auxiliary routes (`/` and the
// `*` catch-all) redirect to /login so unknown paths fail closed — the app never
// renders a screen for a route it does not own.
//
// Every screen is nested under the A11yLayout root route, which mounts the
// accessibility baseline (skip link + route focus/announcement manager) and the
// session provider once. Authenticated screens sit behind the RequireAuth
// session guard (t_a96da1c1), which redirects to /login when no session is
// active, and render inside the AppShell layout route (header + sidebar + main).
// Login, Register and Unlock are standalone pre-auth screens and stay outside the guard
// and the shell but still inside the A11yLayout.
export function buildRoutes({ initialSession }: BuildRoutesOptions = {}): RouteObject[] {
  return [
    {
      element: <A11yLayout initialSession={initialSession} />,
      children: [
        { path: '/', element: <Navigate to="/login" replace /> },
        { path: '/login', element: <LoginPage /> },
        { path: '/register', element: <RegisterPage /> },
        { path: '/unlock', element: <UnlockPage /> },
        {
          element: <RequireAuth />,
          children: [
            {
              // The shell with live data: sidebar folders from the folder API (t_37fc5ece).
              element: <ConnectedAppShell />,
              children: [
                { path: '/vault', element: <VaultPage /> },
                { path: '/resources/new', element: <NewResourcePage /> },
                { path: '/resources/:id', element: <ResourcePage /> },
                { path: '/folders', element: <FoldersPage /> },
                { path: '/tags', element: <TagsPage /> },
                { path: '/settings', element: <SettingsPage /> },
                { path: '/settings/change-password', element: <ChangePasswordPage /> },
                { path: '/import', element: <ImportPage /> },
                { path: '/generator', element: <GeneratorPage /> },
              ],
            },
          ],
        },
        { path: '*', element: <Navigate to="/login" replace /> },
      ],
    },
  ]
}

export const routes: RouteObject[] = buildRoutes()

import { useEffect, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router'
import { useThemeStore } from '../../stores/themeStore'
import { MAIN_CONTENT_ID } from '../../a11y/RouteFocusManager'
import Header, { SIDEBAR_ID } from './Header'
import Sidebar from './Sidebar'
import AutoLockBanner from '../AutoLockBanner'
import { useSession } from '../../auth/SessionProvider'
import { TopbarSlotContext } from './topbarSlot'
import type { SidebarProps } from './Sidebar'
import type { FolderNode, TagNode } from './types'
import './layout.css'

/** The sidebar's folder / tag callbacks and state, passed through as-is. */
type FolderHandlers = Pick<
  SidebarProps,
  | 'onAddSubfolder'
  | 'onRenameFolderConfirm'
  | 'onMoveFolder'
  | 'onMoveFolderConfirm'
  | 'onDeleteFolder'
  | 'folderError'
  | 'activeTagId'
  | 'onFilterTag'
>

export interface AppShellProps extends FolderHandlers {
  appName?: string
  userName?: string
  folders?: readonly FolderNode[]
  tags?: readonly TagNode[]
}

/**
 * Keyboard and dialog surfaces inside the sidebar that handle Escape
 * themselves (folder actions menu, folder name / move dialogs): Escape there
 * is theirs, it must not also collapse the navigation.
 */
const OWN_ESCAPE = '[role="dialog"], [role="menu"]'

export default function AppShell({
  appName,
  userName,
  folders,
  tags,
  ...folderHandlers
}: AppShellProps) {
  const theme = useThemeStore((s) => s.theme)
  const { active } = useSession()

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme

    let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.name = 'color-scheme'
      document.head.appendChild(meta)
    }
    meta.content = theme === 'dark' ? 'dark' : 'light'
  }, [theme])

  // Narrow screens (redesign 4/4, t_f64ea39f): the sidebar is collapsed behind
  // the header's "Navigation menu" toggle (layout.css shows the toggle and
  // hides the sidebar below the breakpoint; on wide screens this state has no
  // visible effect). The navigation is open for the location it was opened
  // at: any navigation — a nav link, a tag filter, back/forward — collapses it
  // again, with no effect to run.
  const { pathname, search } = useLocation()
  const here = `${pathname}${search}`
  const [openAt, setOpenAt] = useState<string | null>(null)
  const navOpen = openAt === here
  const navToggleRef = useRef<HTMLButtonElement>(null)

  const toggleNav = () => setOpenAt(navOpen ? null : here)

  // Opening moves focus to the first entry of the navigation; Escape from the
  // navigation (or its toggle) collapses it and gives focus back to the toggle.
  useEffect(() => {
    if (!navOpen) return
    document.getElementById(SIDEBAR_ID)?.querySelector<HTMLElement>('a[href]')?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      const inNav =
        target !== null &&
        (target === navToggleRef.current ||
          (document.getElementById(SIDEBAR_ID)?.contains(target) ?? false))
      if (!inNav || target?.closest(OWN_ESCAPE)) return
      setOpenAt(null)
      navToggleRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [navOpen])

  // The topbar's page slot (topbarSlot.ts): state, so that the pages portalling
  // into it re-render once it is mounted.
  const [pageSlot, setPageSlot] = useState<HTMLDivElement | null>(null)

  return (
    <TopbarSlotContext.Provider value={pageSlot}>
      <div className={navOpen ? 'app-shell app-shell--nav-open' : 'app-shell'}>
        <Header
          appName={appName}
          userName={userName}
          onToggleNav={toggleNav}
          navOpen={navOpen}
          navToggleRef={navToggleRef}
          pageSlotRef={setPageSlot}
        />
        <Sidebar folders={folders} tags={tags} {...folderHandlers} />
        <main id={MAIN_CONTENT_ID} tabIndex={-1} className="app-main">
          {active && <AutoLockBanner />}
          <Outlet />
        </main>
      </div>
    </TopbarSlotContext.Provider>
  )
}

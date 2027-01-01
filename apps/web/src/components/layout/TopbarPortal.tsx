import { useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { TopbarSlotContext } from './topbarSlot'

/**
 * Renders `children` in the shell topbar's page slot (see `topbarSlot.ts`), or
 * in place when there is no shell.
 */
export default function TopbarPortal({ children }: { children: ReactNode }) {
  const slot = useContext(TopbarSlotContext)
  if (slot === undefined) return <>{children}</>
  if (slot === null) return null
  return createPortal(children, slot)
}

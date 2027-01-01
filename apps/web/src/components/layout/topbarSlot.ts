import { createContext } from 'react'

/**
 * The topbar's page slot (FE redesign 4/4, t_f64ea39f).
 *
 * The approved mockup puts the vault search in the topbar, but the search
 * state (term, debounce, the query it drives, the focus target of "Clear tag
 * filter") belongs to VaultPage. Rather than lifting that state into the
 * shell, the shell exposes an empty element in its header and VaultPage
 * renders its search bar into it through a React portal (`TopbarPortal`):
 * the React tree — state, refs, context, event handlers — stays VaultPage's,
 * only the DOM position moves.
 *
 * Context value:
 *  - `undefined`: no shell above (a page rendered on its own, as in the unit
 *    tests) — the content renders in place;
 *  - `null`: inside the shell, whose slot element is not mounted yet (first
 *    commit) — nothing renders until it is;
 *  - an element: the slot to portal into.
 */
export const TopbarSlotContext = createContext<HTMLElement | null | undefined>(undefined)

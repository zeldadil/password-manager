/**
 * Focus helpers for the FE-003l keyboard specs (t_a79d6edc). Test-only.
 *
 * jsdom loads no stylesheet, so "tabbable" is decided from the DOM alone: the
 * natively focusable elements plus `[tabindex]`, minus disabled controls,
 * negative tabindex, and anything hidden from everyone (`hidden`, `inert`,
 * `aria-hidden`). That is the sequence a keyboard user gets, minus whatever CSS
 * would hide — the browser-level axe run (tests/e2e/web/a11y-axe.spec.ts)
 * covers rendered appearance.
 */

import { computeAccessibleName } from 'dom-accessibility-api'

const FOCUSABLE =
  'a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable=""], [contenteditable="true"]'

/** Can a keyboard user reach `el` with Tab? */
export function isTabbable(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false
  if (!el.matches(FOCUSABLE)) return false
  if (el.matches(':disabled')) return false
  if (el instanceof HTMLInputElement && el.type === 'hidden') return false
  if (el.tabIndex < 0) return false
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  return true
}

/**
 * A radio group is one tab stop (HTML sequential focus navigation): the checked
 * radio, or the first one of the group when none is checked. Arrow keys move
 * inside the group.
 */
function isRadioGroupStop(el: HTMLElement): boolean {
  if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return true
  const scope: ParentNode = el.form ?? el.ownerDocument
  const group = Array.from(
    scope.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(el.name)}"]`),
  ).filter((radio) => radio.form === el.form && isTabbable(radio))
  const checked = group.find((radio) => radio.checked)
  return el === (checked ?? group[0])
}

/** Tab stops inside `root`, in sequential focus order (no positive tabindex is allowed). */
export function tabbables(root: ParentNode = document.body): HTMLElement[] {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter(isTabbable).filter(isRadioGroupStop)
}

/** The accessible name, as a screen reader computes it. */
export function nameOf(el: Element): string {
  return computeAccessibleName(el).trim()
}

/** `button "View Mail"` — readable in expect() diffs. */
export function describeEl(el: Element | null): string {
  if (!el) return '<nothing>'
  if (el === document.body) return '<body>'
  const role = el.getAttribute('role') ?? el.tagName.toLowerCase()
  return `${role} "${nameOf(el)}"`
}

export function active(): HTMLElement | null {
  return document.activeElement as HTMLElement | null
}

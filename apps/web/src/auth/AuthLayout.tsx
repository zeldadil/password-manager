import type { ReactNode, RefObject } from 'react'
import { MAIN_CONTENT_ID } from '../a11y/RouteFocusManager'
import './auth.css'

/**
 * Frame shared by the pre-auth screens (/login, /register, /unlock) — FE
 * redesign 3/4 (t_c712af2c), after the approved mockup
 * (design/ui-redesign-2026-12/redesign-mockup.html): a centred card holding the
 * brand mark, the page heading and its subtitle, the form, then a footer line.
 *
 * Presentation only: the forms (MasterPasswordForm, RegisterPage) keep their
 * state, handlers and ids, and pass their content in as children.
 */

export interface AuthLayoutProps {
  /** Page-specific class prefix (`login`, `unlock`, `register`): keeps the existing selectors. */
  variant: 'login' | 'unlock' | 'register'
  heading: string
  subtitle?: string | null
  /** The `<main>` element, for the forms that move focus to it. */
  mainRef?: RefObject<HTMLElement>
  /** Line under the card's form (e.g. the link to the other pre-auth screen). */
  footer?: ReactNode
  children: ReactNode
}

/** The lock glyph of the brand mark (decorative: the heading names the page). */
function BrandMark() {
  return (
    <span className="auth-brand__mark" aria-hidden="true">
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        focusable="false"
      >
        <rect x="4" y="10" width="16" height="11" rx="3" />
        <path d="M8 10V7a4 4 0 0 1 8 0v3" />
      </svg>
    </span>
  )
}

export default function AuthLayout({
  variant,
  heading,
  subtitle,
  mainRef,
  footer,
  children,
}: AuthLayoutProps) {
  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className={`auth-page ${variant}-page`}
      ref={mainRef}
      aria-live="polite"
    >
      <div className="card card--overlay auth-card">
        <div className="auth-brand">
          <BrandMark />
          <div className="auth-brand__text">
            <h1 className={`auth-brand__title ${variant}-heading`}>{heading}</h1>
            {subtitle ? (
              <p className={`auth-brand__subtitle ${variant}-subtitle`}>{subtitle}</p>
            ) : null}
          </div>
        </div>
        {children}
        {footer ? <p className={`auth-foot ${variant}-alt`}>{footer}</p> : null}
      </div>
    </main>
  )
}

/**
 * Where the keys come from, in one line (mockup's "secure note"). True for the
 * pm-v1 flow: the master password is only used in the browser to derive keys
 * (ADR-008 A §2–§3) and is never sent.
 */
export function AuthSecureNote() {
  return (
    <p className="auth-note">
      <svg
        className="auth-note__icon"
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z" />
      </svg>
      <span>Your master password never leaves this device: your keys are derived locally.</span>
    </p>
  )
}

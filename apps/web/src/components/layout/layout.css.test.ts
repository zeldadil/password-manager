/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Shell stylesheet contract (FE redesign 4/4, t_f64ea39f).
 *
 * jsdom applies no stylesheet, so the narrow-screen behaviour the AppShell
 * tests drive through `app-shell--nav-open` is only real if layout.css maps
 * that class to the right rules. This file pins them, plus the motion rule the
 * card sets (CSS transitions of colours only; index.css ends them under
 * prefers-reduced-motion). The rendered result is graded in browsers by
 * tests/e2e/web/shell-responsive.spec.ts (360 px) and visual.spec.ts.
 */

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

interface Rule {
  selector: string
  decls: Record<string, string>
}

function parseRules(css: string): Rule[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim().replace(/\s+/g, ' '),
    decls: Object.fromEntries(
      m[2]
        .split(';')
        .map((d) => d.split(/:(.*)/s).map((s) => s.trim().replace(/\s+/g, ' ')))
        .filter(([prop, value]) => prop && value),
    ),
  }))
}

/** The body of `@media <query> { … }` (one level of nesting). */
function mediaBody(css: string, query: string): string {
  const start = css.indexOf(`@media ${query}`)
  if (start < 0) return ''
  let i = css.indexOf('{', start) + 1
  const from = i
  for (let depth = 1; i < css.length && depth > 0; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}') depth--
  }
  return css.slice(from, i - 1)
}

/** Top-level rules only (media blocks removed). */
function topLevel(css: string): Rule[] {
  let out = css
  for (;;) {
    const at = out.indexOf('@media')
    if (at < 0) break
    const body = mediaBody(
      out.slice(at),
      out
        .slice(at)
        .match(/@media ([^{]+)/)![1]
        .trim(),
    )
    const end = out.indexOf(body, at) + body.length + 1
    out = out.slice(0, at) + out.slice(end)
  }
  return parseRules(out)
}

const LAYOUT = read('layout.css')
const NARROW = parseRules(mediaBody(LAYOUT, '(max-width: 768px)'))
const WIDE = topLevel(LAYOUT)
const find = (rules: Rule[], selector: string) => rules.find((r) => r.selector === selector)

describe('layout.css — collapsible sidebar', () => {
  it('parses both the wide rules and the narrow media block (vacuity guard)', () => {
    expect(WIDE.length).toBeGreaterThan(40)
    expect(NARROW.length).toBeGreaterThan(5)
  })

  it('wide screens: the sidebar is a grid column and the toggle is hidden', () => {
    expect(find(WIDE, '.app-sidebar')?.decls['grid-area']).toBe('sidebar')
    expect(find(WIDE, '.app-sidebar')?.decls.display).toBe('flex')
    expect(find(WIDE, '.app-header .app-header__nav-toggle')?.decls.display).toBe('none')
  })

  it('narrow screens: collapsed unless open, the toggle shown, the sidebar in its own row', () => {
    expect(find(NARROW, '.app-sidebar')?.decls.display).toBe('none')
    expect(find(NARROW, '.app-shell--nav-open .app-sidebar')?.decls.display).toBe('flex')
    expect(find(NARROW, '.app-header .app-header__nav-toggle')?.decls.display).toBe('inline-flex')
    expect(find(NARROW, '.app-shell')?.decls['grid-template-areas']).toBe(
      "'header' 'sidebar' 'main'",
    )
  })

  it('the toggle rules outrank the .btn primitive (two classes)', () => {
    for (const rules of [WIDE, NARROW]) {
      expect(find(rules, '.app-header__nav-toggle'), 'single-class rule loses to .btn').toBe(
        undefined,
      )
    }
  })
})

const MOTION_FILES = ['layout.css', '../../pages/VaultPage.css', '../ResourceDetailModal.css']
const COLOUR_PROPS = new Set(['background-color', 'border-color', 'color'])

describe('shell stylesheets — motion', () => {
  it.each(MOTION_FILES)('%s: transitions animate colours only, nothing moves', (file) => {
    const findings: string[] = []
    for (const { selector, decls } of parseRules(read(file))) {
      if (decls.animation || decls['animation-name']) findings.push(`${selector} animates`)
      if (decls.transform) findings.push(`${selector} transforms`)
      for (const part of (decls.transition ?? '').split(',').filter(Boolean)) {
        const prop = part.trim().split(' ')[0]
        if (!COLOUR_PROPS.has(prop)) findings.push(`${selector} transitions ${prop}`)
      }
    }
    expect(findings).toEqual([])
  })

  it('the motion scan can fail (non-vacuity control)', () => {
    const rules = parseRules('.a { transition: transform 1s; } .b { animation: x 1s; }')
    expect(rules.map((r) => r.decls.transition ?? r.decls.animation)).toEqual([
      'transform 1s',
      'x 1s',
    ])
  })
})

describe('generated content carries no text of its own', () => {
  it('the row monogram is the data attribute, the tag dot and the accent bar are empty', () => {
    const vault = parseRules(read('../../pages/VaultPage.css'))
    expect(find(vault, '.vault-monogram::before')?.decls.content).toBe('attr(data-initial)')
    expect(find(WIDE, '.tags-list__tag::after')?.decls.content).toBe("''")
    expect(
      find(WIDE, '.primary-nav__link--active::before, .tags-list__tag--active::before')?.decls
        .content,
    ).toBe("''")
  })
})

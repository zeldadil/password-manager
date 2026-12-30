/// <reference types="node" />
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Button colour contract (t_2a31a1f1).
 *
 * A `<button>` with no CSS rule is drawn with the browser's default button
 * colours. Those differ by engine, and under `color-scheme: dark` WebKit's
 * default (e.g. #ffffff on #c0c0c0, 1.81:1) fails WCAG 1.4.3 — found by the
 * QA-002d browser axe sweep on the header theme toggle and the generator's
 * Regenerate button. FE-001d also requires every colour to come from the theme
 * tokens in `theme.css`.
 *
 * So every `<button>` in the app must carry at least one static class whose
 * base rule (no pseudo-class, no descendant) sets both `color` and a
 * background from the theme tokens. jsdom cannot measure contrast
 * (`color-contrast` is browser-only, see `a11y/axe.ts`); the real ratio is
 * graded by `tests/e2e/web/a11y-axe.spec.ts` in all three engines. This test
 * stops the cause — an unstyled button — from coming back on any screen,
 * including those the e2e sweep does not reach.
 */

const srcDir = dirname(fileURLToPath(import.meta.url))

function files(ext: RegExp): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (ext.test(entry)) out.push(full)
    }
  }
  walk(srcDir)
  return out
}

/** Base-state declarations per class: `.foo { … }` and `.a, .foo { … }` only. */
function baseDeclarationsByClass(): Map<string, Set<string>> {
  const byClass = new Map<string, Set<string>>()
  for (const file of files(/\.css$/)) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const props = [...block[2].matchAll(/(^|;)\s*([a-z-]+)\s*:/g)].map((m) => m[2])
      for (const selector of block[1].split(',').map((s) => s.trim())) {
        const simple = /^\.([A-Za-z0-9_-]+)$/.exec(selector)
        if (!simple) continue
        const set = byClass.get(simple[1]) ?? new Set<string>()
        props.forEach((p) => set.add(p))
        byClass.set(simple[1], set)
      }
    }
  }
  return byClass
}

/** Static class names of a className attribute (template expressions dropped). */
function staticClasses(attrs: string): string[] {
  const m = /className=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(attrs)
  if (!m) return []
  const raw = (m[1] ?? m[2]).replace(/\$\{[^}]*\}/g, ' ')
  return raw.split(/\s+/).filter((c) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(c))
}

interface ButtonSite {
  where: string
  classes: string[]
}

function buttons(): ButtonSite[] {
  const out: ButtonSite[] = []
  for (const file of files(/\.tsx$/)) {
    if (/\.test\.tsx$/.test(file)) continue
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(/<button\b([^>]*?)>/g)) {
      const line = src.slice(0, m.index).split('\n').length
      out.push({ where: `${relative(srcDir, file)}:${line}`, classes: staticClasses(m[1]) })
    }
  }
  return out
}

describe('button colour contract (t_2a31a1f1)', () => {
  const sites = buttons()
  const decls = baseDeclarationsByClass()

  it('finds the buttons it guards (scanner sanity)', () => {
    expect(sites.length).toBeGreaterThan(30)
    expect(sites.some((s) => s.where.startsWith('components/layout/Header.tsx'))).toBe(true)
    expect(sites.some((s) => s.where.startsWith('components/PasswordGeneratorPanel.tsx'))).toBe(
      true,
    )
  })

  it('every <button> has a class whose base rule sets color and background', () => {
    const unstyled = sites
      .filter((site) => {
        const props = new Set(site.classes.flatMap((c) => [...(decls.get(c) ?? [])]))
        const hasBackground = props.has('background') || props.has('background-color')
        return !(props.has('color') && hasBackground)
      })
      .map((s) => `${s.where} [${s.classes.join(' ') || 'no className'}]`)
    expect(unstyled).toEqual([])
  })

  it('the rule rejects an unstyled button (negative control)', () => {
    expect(staticClasses('type="button" onClick={x}')).toEqual([])
    expect(staticClasses('className={`${p}-button`}')).toEqual([])
    expect(staticClasses('className={`auth-button ${p}-button`}')).toEqual(['auth-button'])
    // A class that only sets layout is not enough.
    expect(decls.get('generator-actions')?.has('color') ?? false).toBe(false)
  })
})

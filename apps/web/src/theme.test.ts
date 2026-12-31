/// <reference types="node" />
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** Theme contract tests (FE-001d). */

const srcDir = dirname(fileURLToPath(import.meta.url))

const TOKENS = [
  '--foreground',
  '--muted-foreground',
  '--accent',
  '--border',
  '--card',
  '--background',
] as const

const DARK: Record<(typeof TOKENS)[number], string> = {
  '--foreground': '#e6edf3',
  '--muted-foreground': '#7d8590',
  '--accent': '#4a84fe',
  '--border': '#30363d',
  '--card': '#161b22',
  '--background': '#0d1117',
}

const LIGHT: Record<(typeof TOKENS)[number], string> = {
  '--foreground': '#1f2328',
  '--muted-foreground': '#656d76',
  '--accent': '#0053fd',
  '--border': '#d0d7de',
  '--card': '#f6f8fa',
  '--background': '#ffffff',
}

function readThemeCss(): string {
  return readFileSync(join(srcDir, 'theme.css'), 'utf8')
}

function sourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) {
        walk(full)
      } else if (/\.(ts|tsx|css)$/.test(entry)) {
        out.push(full)
      }
    }
  }
  walk(srcDir)
  return out
}

/** Match full rgba/hsla/oklch/oklab function calls (with args up to `)`)
 *  and hex literals. Color keywords deliberately excluded in .ts/.tsx
 *  (false positives on prose like "unrecoverable"/"redirect"/"required"). */
/*  The `g` flag is required: every match in a file is checked, not only the
 *  first one (t_6ef406f5 — an allowed shadow earlier in layout.css used to
 *  hide a hardcoded rgb fallback further down). */
const HARDCODED_COLOR = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])|\b(?:rgba?|hsla?|oklch|oklab)\([^)]*\)/gi

/** CSS box-shadow / overlay definitions legitimately use translucent black:
 * rgba(0, 0, 0, <alpha>) is the only allowed hardcoded colour. */
function isShadowOverlay(s: string): boolean {
  return /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*[\d.]+\s*\)$/.test(s)
}

/** Every hardcoded colour in `content` that is not an allowed shadow overlay,
 * with its 1-based line number. */
function hardcodedColors(content: string): { line: number; value: string }[] {
  const out: { line: number; value: string }[] = []
  for (const m of content.matchAll(HARDCODED_COLOR)) {
    if (isShadowOverlay(m[0])) continue
    const line = content.slice(0, m.index).split('\n').length
    out.push({ line, value: m[0] })
  }
  return out
}

describe('theme system', () => {
  it('defines every token with the Hermes dark palette as the default', () => {
    const css = readThemeCss()
    expect(css).toContain('color-scheme: dark')
    for (const token of TOKENS) {
      expect(css, `dark default for ${token}`).toContain(`${token}: ${DARK[token]}`)
    }
  })

  it('provides a light variant via <html data-theme="light">', () => {
    const css = readThemeCss()
    expect(css).toContain("[data-theme='light']")
    for (const token of TOKENS) {
      expect(css, `light value for ${token}`).toContain(`${token}: ${LIGHT[token]}`)
    }
  })

  it('keeps every component and stylesheet free of hardcoded colors', () => {
    const violations: string[] = []
    for (const file of sourceFiles()) {
      const rel = relative(srcDir, file)
      if (rel === 'theme.css' || /\.(test|spec)\.(ts|tsx)$/.test(rel)) continue
      const content = readFileSync(file, 'utf8')
      for (const { line, value } of hardcodedColors(content)) {
        violations.push(`${rel}:${line} "${value}"`)
      }
    }
    expect(violations, 'hardcoded colors — use a theme token instead').toEqual([])
  })

  it('checks every colour in a file, not only the first one', () => {
    // Non-vacuity control (t_6ef406f5): an allowed shadow first must not hide
    // a later violation, and every violation is reported.
    const css = [
      '.a { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15); }',
      '.b { box-shadow: 0 0 0 2px rgba(var(--accent-rgb, 99, 102, 241), 0.25); }',
      '.c { color: #fff; background: hsl(0 0% 10%); }',
      '.d { box-shadow: 0 0 4px rgba(0, 0, 0, 0.4); }',
    ].join('\n')
    expect(hardcodedColors(css)).toEqual([
      { line: 2, value: 'rgba(var(--accent-rgb, 99, 102, 241)' },
      { line: 3, value: '#fff' },
      { line: 3, value: 'hsl(0 0% 10%)' },
    ])
    expect(hardcodedColors('.e { box-shadow: 0 0 2px rgba(0, 0, 0, 0.3); }')).toEqual([])
  })
})

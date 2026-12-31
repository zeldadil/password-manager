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

/*
 * Design scales (FE redesign 1/4, t_65a28799), taken from the approved mockup
 * (design/ui-redesign-2026-12/redesign-mockup.html). They do not depend on the
 * theme, so they live in the dark (default) block only. Type sizes are in rem
 * (the mockup's px at the default 16px root) so text follows the user's
 * browser font size (WCAG 1.4.4).
 */
const SCALES: Record<string, string> = {
  '--space-1': '4px',
  '--space-2': '8px',
  '--space-3': '12px',
  '--space-4': '16px',
  '--space-5': '24px',
  '--space-6': '32px',
  '--space-7': '48px',
  '--radius-sm': '6px',
  '--radius-md': '10px',
  '--radius-lg': '14px',
  '--radius-xl': '20px',
  '--radius-full': '999px',
  '--text-xs': '0.75rem',
  '--text-sm': '0.8125rem',
  '--text-md': '0.875rem',
  '--text-lg': '1rem',
  '--text-xl': '1.25rem',
  '--text-2xl': '1.75rem',
}

/** Status colours and control boundary, per theme (t_65a28799). */
const DARK_ADDED: Record<string, string> = {
  '--success': '#3fb950',
  '--warning': '#d29922',
  '--control-border': '#6e7681',
}
const LIGHT_ADDED: Record<string, string> = {
  '--success': '#1a7f37',
  '--warning': '#9a6700',
  '--control-border': '#818b98',
}

const SHADOWS = ['--shadow-1', '--shadow-2', '--shadow-3'] as const

function readThemeCss(): string {
  return readFileSync(join(srcDir, 'theme.css'), 'utf8')
}

/** Declarations of one theme block, comments removed: `{ '--token': 'value' }`. */
function themeBlock(theme: 'dark' | 'light'): Record<string, string> {
  const css = readThemeCss().replace(/\/\*[\s\S]*?\*\//g, '')
  const selector =
    theme === 'dark' ? /:root\s*\{([^}]*)\}/ : /:root\[data-theme='light'\]\s*\{([^}]*)\}/
  const body = selector.exec(css)?.[1] ?? ''
  return Object.fromEntries(
    [...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [
      m[1],
      m[2].trim().replace(/\s+/g, ' '),
    ]),
  )
}

const SPACE_PX: Record<string, string> = {
  '4px': '--space-1',
  '8px': '--space-2',
  '12px': '--space-3',
  '16px': '--space-4',
  '24px': '--space-5',
  '32px': '--space-6',
  '48px': '--space-7',
}
const TEXT_REM = Object.fromEntries(
  Object.entries(SCALES)
    .filter(([token]) => token.startsWith('--text-'))
    .map(([token, value]) => [value, token]),
)

/**
 * A hard-coded value in a stylesheet that has an exact token: a spacing step in
 * padding/margin/gap/offsets, the 6px radius, a type-scale font size, the mono
 * font stack. Off-scale values (e.g. 6px padding, 4px radius) are not tokens
 * yet — moving them onto the scale is a visual change, left to cards 2–4.
 */
function untokenizedValues(css: string): string[] {
  const out: string[] = []
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of clean.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)) {
    const [, prop, raw] = m
    const value = raw.trim()
    if (
      /^(padding|margin|gap|row-gap|column-gap|top|right|bottom|left|inset)(-[a-z]+)*$/.test(prop)
    ) {
      for (const px of value.match(/(?<![\w.-])\d+px\b/g) ?? []) {
        if (SPACE_PX[px]) out.push(`${prop}: ${value} (${px} → ${SPACE_PX[px]})`)
      }
    } else if (prop === 'border-radius' && value === '6px') {
      out.push(`${prop}: ${value} (→ --radius-sm)`)
    } else if (prop === 'font-size' && TEXT_REM[value]) {
      out.push(`${prop}: ${value} (→ ${TEXT_REM[value]})`)
    } else if (prop === 'font-family' && /^ui-monospace/.test(value)) {
      out.push(`${prop}: ${value} (→ --font-mono)`)
    }
  }
  return out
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

  it('defines the spacing, radius and type scales and the font stacks (t_65a28799)', () => {
    const dark = themeBlock('dark')
    for (const [token, value] of Object.entries(SCALES)) {
      expect(dark[token], token).toBe(value)
    }
    expect(dark['--font-sans']).toMatch(/^system-ui,/)
    expect(dark['--font-mono']).toMatch(/^ui-monospace,.*monospace$/)
  })

  it('defines success, warning and --control-border in both themes (t_65a28799)', () => {
    const dark = themeBlock('dark')
    const light = themeBlock('light')
    for (const [token, value] of Object.entries(DARK_ADDED)) expect(dark[token], token).toBe(value)
    for (const [token, value] of Object.entries(LIGHT_ADDED))
      expect(light[token], token).toBe(value)
  })

  it('defines an elevation scale for each theme (t_65a28799)', () => {
    for (const theme of ['dark', 'light'] as const) {
      const block = themeBlock(theme)
      for (const token of SHADOWS) {
        expect(block[token], `${token} (${theme})`).toMatch(/^0 \d+px \d+px rgba\(/)
      }
    }
  })

  it('every var(--token) used in src/ is defined in theme.css', () => {
    const defined = new Set([
      ...Object.keys(themeBlock('dark')),
      ...Object.keys(themeBlock('light')),
    ])
    const missing: string[] = []
    for (const file of sourceFiles()) {
      const rel = relative(srcDir, file)
      if (rel === 'theme.css' || /\.(test|spec)\.(ts|tsx)$/.test(rel)) continue
      for (const m of readFileSync(file, 'utf8').matchAll(/var\((--[a-z0-9-]+)/g)) {
        if (!defined.has(m[1])) missing.push(`${rel} ${m[1]}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('stylesheets use the token wherever one has the exact value (t_65a28799)', () => {
    const left: string[] = []
    for (const file of sourceFiles()) {
      const rel = relative(srcDir, file)
      if (rel === 'theme.css' || !rel.endsWith('.css')) continue
      for (const v of untokenizedValues(readFileSync(file, 'utf8'))) left.push(`${rel} ${v}`)
    }
    expect(left).toEqual([])
  })

  it('the token-use check can fail (non-vacuity control)', () => {
    expect(
      untokenizedValues(
        [
          '.a { padding: 6px 12px; margin: 0 0 -1px; top: calc(100% + 4px); }',
          '.b { border-radius: 6px; font-size: 0.875rem; font-family: ui-monospace, monospace; }',
          '.c { padding: var(--space-2); border-radius: 4px; font-size: 0.9rem; width: 16px; }',
        ].join('\n'),
      ),
    ).toEqual([
      'padding: 6px 12px (12px → --space-3)',
      'top: calc(100% + 4px) (4px → --space-1)',
      'border-radius: 6px (→ --radius-sm)',
      'font-size: 0.875rem (→ --text-md)',
      'font-family: ui-monospace, monospace (→ --font-mono)',
    ])
  })

  it('ends every transition and animation at once under prefers-reduced-motion (t_65a28799)', () => {
    const css = readFileSync(join(srcDir, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const block =
      /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?\})\s*\}/.exec(css)?.[1] ?? ''
    expect(block).toMatch(/\*,\s*\*::before,\s*\*::after\s*\{/)
    expect(block).toContain('transition-duration: 1ms !important')
    expect(block).toContain('animation-duration: 1ms !important')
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

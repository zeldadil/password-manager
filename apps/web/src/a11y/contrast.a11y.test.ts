/// <reference types="node" />
/**
 * FE-003l (t_a79d6edc) — colour contrast of every colour pairing the stylesheets
 * declare, in both themes, including the states a page-load scan never renders.
 *
 * Why a static check next to the browser one: tests/e2e/web/a11y-axe.spec.ts runs
 * axe `color-contrast` on the rendered app in three engines, but only on what is
 * on screen at that moment — hover, :focus-visible, a pressed tag, an open menu
 * item are not. Every colour in `src/` is a theme token (theme.test.ts enforces
 * it), so each declared pairing can be resolved to two hex values per theme and
 * measured with the WCAG 2.x formula:
 *
 * - **Text (WCAG 1.4.3, 4.5:1)** — every rule that sets `color`: against its own
 *   `background` when the rule sets one, otherwise against BOTH page surfaces
 *   (`--background`, `--card`), since an inherited background is one of the two.
 *   `:disabled` rules are exempt (WCAG 1.4.3 exempts inactive components).
 * - **Focus indicators (WCAG 1.4.11 / 2.4.7, 3:1)** — every `outline`, and every
 *   `border-color` set in a `:focus` rule, against both surfaces; a rule that
 *   removes the outline (`outline: none | 0`) must have a `:focus` /
 *   `:focus-visible` rule for the same class that draws a replacement.
 * - **Control boundaries (WCAG 1.4.11, 3:1, t_65a28799)** — the border of an
 *   input, select or button drawn by its outline, against both surfaces; that
 *   is the `--control-border` token. `--border` stays for decorative frames.
 *
 * The checker is run against deliberately bad stylesheets first (`sensitivity`),
 * so a parser that matched nothing cannot report green.
 *
 * Boundary: font size/weight are not resolved, so every text pairing is held to
 * the normal-text 4.5:1 (stricter than large text's 3:1). Text over an accent
 * fill inherited from a parent rule is not modelled — the browser-level axe run
 * covers rendered pairings.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..')

type Theme = 'dark' | 'light'
type Tokens = Record<string, string>

const SURFACES = ['--background', '--card'] as const
const TEXT_MIN = 4.5
const NON_TEXT_MIN = 3

function themeTokens(): Record<Theme, Tokens> {
  const css = readFileSync(join(srcDir, 'theme.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (selector: RegExp): Tokens => {
    const body = selector.exec(css)?.[1] ?? ''
    return Object.fromEntries(
      [...body.matchAll(/(--[a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]),
    )
  }
  return {
    dark: block(/:root\s*\{([^}]*)\}/),
    light: block(/:root\[data-theme='light'\]\s*\{([^}]*)\}/),
  }
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/**
 * Programmatic focus targets (tabindex="-1", never in the tab sequence) whose
 * outline may be removed: focus lands there so screen readers start reading the
 * new page (RouteFocusManager, the skip link) — it is not a control a sighted
 * keyboard user operates, and a ring around the whole content region is noise.
 */
const PROGRAMMATIC_FOCUS_TARGETS: readonly string[] = ['#main-content:focus']

interface Rule {
  file: string
  selector: string
  decls: Record<string, string>
}

function parseRules(file: string, css: string): Rule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    file,
    selector: m[1].trim().replace(/\s+/g, ' '),
    decls: Object.fromEntries(
      m[2]
        .split(';')
        .map((d) => d.split(/:(.*)/s).map((s) => s.trim()))
        .filter(([prop, value]) => prop && value)
        .map(([prop, value]) => [prop, value]),
    ),
  }))
}

const tokenOf = (value: string | undefined) =>
  value ? /var\((--[a-z-]+)\)/.exec(value)?.[1] : undefined

interface Finding {
  where: string
  theme: Theme
  pair: string
  ratio: number
  min: number
}

interface Report {
  findings: Finding[]
  /** Distinct pairings measured, for the vacuity guard. */
  measured: number
  undefinedTokens: string[]
  outlineRemovedWithoutReplacement: string[]
}

/**
 * Controls whose border is their visible boundary (WCAG 1.4.11, 3:1 — the
 * `--control-border` token, t_65a28799). A class is a control when any rule
 * gives it `cursor: pointer` or `font: inherit` (form controls do not inherit
 * the font, so the stylesheets set it on exactly those), and a BEM modifier
 * (`.block--mod`) belongs to its block. Rules on bare `input` / `select` /
 * `textarea` elements, and classes named `…-input` / `…-output` / `…__input`,
 * are controls too. Decorative frames (cards, tables, fieldsets, badges) keep
 * `--border` and are not measured.
 */
const lastCompound = (part: string) =>
  part
    .trim()
    .split(/[\s>+~]+/)
    .pop() ?? ''
const blockOf = (cls: string) => cls.replace(/--[\w-]+$/, '')

function controlClassSet(rules: readonly Rule[]): Set<string> {
  const out = new Set<string>()
  for (const rule of rules) {
    if (rule.decls.cursor !== 'pointer' && rule.decls.font !== 'inherit') continue
    for (const part of rule.selector.split(',')) {
      const cls = /\.[\w-]+/.exec(lastCompound(part))?.[0]
      if (cls) out.add(blockOf(cls))
    }
  }
  return out
}

function isControl(rule: Rule, controlClasses: ReadonlySet<string>): boolean {
  return rule.selector.split(',').some((part) => {
    const last = lastCompound(part)
    if (/^(input|select|textarea)\b/.test(last)) return true
    const cls = /\.[\w-]+/.exec(last)?.[0]
    if (cls !== undefined && /[-_](input|output)$/.test(cls)) return true
    return cls !== undefined && controlClasses.has(blockOf(cls))
  })
}

function checkStylesheets(rules: readonly Rule[], themes: Record<Theme, Tokens>): Report {
  const findings: Finding[] = []
  const undefinedTokens = new Set<string>()
  const controlClasses = controlClassSet(rules)
  let measured = 0

  const measure = (where: string, fg: string, bgs: readonly string[], min: number) => {
    for (const theme of ['dark', 'light'] as const) {
      for (const bg of bgs) {
        const a = themes[theme][fg]
        const b = themes[theme][bg]
        if (!a) undefinedTokens.add(`${fg} (${theme})`)
        if (!b) undefinedTokens.add(`${bg} (${theme})`)
        if (!a || !b) continue
        measured++
        const ratio = contrast(a, b)
        if (ratio < min) findings.push({ where, theme, pair: `${fg} on ${bg}`, ratio, min })
      }
    }
  }

  for (const rule of rules) {
    const where = `${rule.file} ${rule.selector}`
    const bg = tokenOf(rule.decls['background-color'] ?? rule.decls.background)
    const fg = tokenOf(rule.decls.color)
    if (fg && !rule.selector.includes(':disabled'))
      measure(where, fg, bg ? [bg] : SURFACES, TEXT_MIN)

    const outline = tokenOf(rule.decls.outline ?? rule.decls['outline-color'])
    if (outline) measure(`${where} (outline)`, outline, SURFACES, NON_TEXT_MIN)
    const focusBorder = rule.selector.includes(':focus')
      ? tokenOf(rule.decls['border-color'])
      : undefined
    if (focusBorder) measure(`${where} (focus border)`, focusBorder, SURFACES, NON_TEXT_MIN)
    else if (isControl(rule, controlClasses)) {
      const boundary = tokenOf(rule.decls.border ?? rule.decls['border-color'])
      if (boundary) measure(`${where} (control border)`, boundary, SURFACES, NON_TEXT_MIN)
    }
  }

  // outline: none | 0 needs a drawn replacement in a :focus rule of the same class.
  const outlineRemovedWithoutReplacement: string[] = []
  for (const rule of rules) {
    if (!/^(none|0)$/.test(rule.decls.outline ?? '')) continue
    if (PROGRAMMATIC_FOCUS_TARGETS.includes(rule.selector)) continue
    const cls = /\.[\w-]+/.exec(rule.selector)?.[0]
    const replaced = rules.some(
      (other) =>
        cls !== undefined &&
        other.selector.includes(cls) &&
        /:focus(-visible)?/.test(other.selector) &&
        (tokenOf(other.decls.outline) !== undefined ||
          tokenOf(other.decls['border-color']) !== undefined),
    )
    if (!replaced) outlineRemovedWithoutReplacement.push(`${rule.file} ${rule.selector}`)
  }

  return {
    findings,
    measured,
    undefinedTokens: [...undefinedTokens].sort(),
    outlineRemovedWithoutReplacement,
  }
}

function stylesheets(): Rule[] {
  const out: Rule[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) walk(full)
      else if (entry.endsWith('.css') && entry !== 'theme.css') {
        out.push(...parseRules(relative(srcDir, full), readFileSync(full, 'utf8')))
      }
    }
  }
  walk(srcDir)
  return out
}

const fmt = (f: Finding) => `${f.where} [${f.theme}] ${f.pair}: ${f.ratio.toFixed(2)} < ${f.min}`

describe('colour contrast — every declared pairing, both themes', () => {
  const themes = themeTokens()
  const rules = stylesheets()

  it('reads both palettes from theme.css', () => {
    for (const theme of ['dark', 'light'] as const) {
      for (const token of [
        '--foreground',
        '--muted-foreground',
        '--accent',
        '--danger',
        '--success',
        '--warning',
        '--control-border',
        ...SURFACES,
      ]) {
        expect(themes[theme][token], `${token} (${theme})`).toMatch(/^#[0-9a-fA-F]{6}$/)
      }
    }
  })

  it('--control-border reaches 3:1 against --background and --card, both themes (WCAG 1.4.11)', () => {
    // The pair the redesign card names explicitly (t_65a28799, ex t_49d62cbf);
    // the figures are written next to the token in theme.css.
    const ratios = (['dark', 'light'] as const).flatMap((theme) =>
      SURFACES.map((bg) => ({
        theme,
        bg,
        ratio: contrast(themes[theme]['--control-border'], themes[theme][bg]),
      })),
    )
    expect(ratios).toHaveLength(4)
    for (const { theme, bg, ratio } of ratios) {
      expect(ratio, `--control-border on ${bg} (${theme})`).toBeGreaterThanOrEqual(NON_TEXT_MIN)
    }
  })

  it('--success and --warning are legible as text on both surfaces, both themes (4.5:1)', () => {
    for (const theme of ['dark', 'light'] as const) {
      for (const token of ['--success', '--warning']) {
        for (const bg of SURFACES) {
          expect(
            contrast(themes[theme][token], themes[theme][bg]),
            `${token} on ${bg} (${theme})`,
          ).toBeGreaterThanOrEqual(TEXT_MIN)
        }
      }
    }
  })

  it('every text colour meets 4.5:1 and every focus indicator 3:1', () => {
    const report = checkStylesheets(rules, themes)
    expect(report.undefinedTokens, 'tokens used but not defined in a theme').toEqual([])
    expect(report.findings.map(fmt)).toEqual([])
    // Vacuity guard: the parser found the app's stylesheets and measured them.
    expect(rules.length).toBeGreaterThan(100)
    expect(report.measured).toBeGreaterThan(200)
  })

  it('never removes the focus outline without drawing a replacement', () => {
    expect(checkStylesheets(rules, themes).outlineRemovedWithoutReplacement).toEqual([])
  })

  it('the WCAG formula matches known reference values', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2)
    expect(contrast('#ffffff', '#ffffff')).toBe(1)
  })
})

describe('colour contrast — sensitivity (the checker can fail)', () => {
  const themes = themeTokens()
  const check = (css: string) => checkStylesheets(parseRules('probe.css', css), themes)

  it('flags low-contrast text on its own background, in each theme', () => {
    const report = check('.probe { color: var(--muted-foreground); background: var(--accent); }')
    expect(report.findings.map((f) => f.theme).sort()).toEqual(['dark', 'light'])
  })

  it('flags text that fails on one of the two inherited surfaces', () => {
    // --border as a text colour: ~1.5:1 on both surfaces.
    expect(check('.probe { color: var(--border); }').findings).toHaveLength(4)
  })

  it('flags a focus outline below 3:1', () => {
    const report = check('.probe:focus-visible { outline: 2px solid var(--border); }')
    expect(report.findings.map((f) => f.min)).toEqual([3, 3, 3, 3])
  })

  it('flags an outline removed with no :focus replacement, and accepts one with', () => {
    expect(check('.probe { outline: none; }').outlineRemovedWithoutReplacement).toEqual([
      'probe.css .probe',
    ])
    expect(
      check('.probe { outline: none; } .probe:focus { border-color: var(--accent); }')
        .outlineRemovedWithoutReplacement,
    ).toEqual([])
  })

  it('flags a token the themes do not define', () => {
    expect(check('.probe { color: var(--nope); }').undefinedTokens).toEqual([
      '--nope (dark)',
      '--nope (light)',
    ])
  })

  it('exempts disabled controls only', () => {
    expect(check('.probe:disabled { color: var(--border); }').findings).toEqual([])
  })

  it('flags a control whose border is below 3:1, including its BEM modifiers', () => {
    // --border is the decorative separator token (~1.4–1.6:1): fine on a card,
    // not as the only boundary of an input or a button.
    const css = [
      '.probe-button { font: inherit; border: 1px solid var(--border); }',
      '.probe-button--alt { border-color: var(--border); }',
      '.probe-form select { border: 1px solid var(--border); }',
      '.probe-output { border: 1px solid var(--border); }',
    ].join('\n')
    expect(check(css).findings.map((f) => f.where)).toEqual([
      ...Array(4).fill('probe.css .probe-button (control border)'),
      ...Array(4).fill('probe.css .probe-button--alt (control border)'),
      ...Array(4).fill('probe.css .probe-form select (control border)'),
      ...Array(4).fill('probe.css .probe-output (control border)'),
    ])
  })

  it('accepts --control-border on controls and --border on decorative frames', () => {
    const css = [
      '.probe-input { font: inherit; border: 1px solid var(--control-border); }',
      '.probe-link { cursor: pointer; border: 1px solid transparent; }',
      '.probe-card { padding: 8px; border: 1px solid var(--border); }',
    ].join('\n')
    expect(check(css).findings).toEqual([])
  })
})

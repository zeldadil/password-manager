/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * UI primitives — FE redesign 2/4 (t_66e49b6d).
 *
 * 1. The sheet (primitives.css) offers what the card asks for: buttons
 *    (primary, secondary, danger, ghost) with hover / focus-visible / disabled
 *    states, the field (label, control, hint, error), the badge and the card.
 * 2. It is built on the tokens of redesign 1/4 only: every colour, shadow,
 *    radius, type size and spacing step is a `var(--…)` that theme.css defines.
 * 3. Accessibility it can guarantee statically: the focus ring reaches 3:1 on
 *    both surfaces in both themes, every button and control is at least 24 px
 *    (WCAG 2.5.8), and transitions animate colours only.
 * 4. The screens the card names (resource form + generator, search, Tags,
 *    Folders, the dialogs) use the primitives: every button is a `.btn`, every
 *    text control an `.input`, and every `.field__error` is the
 *    aria-describedby target of a control.
 *
 * Every scanner is first run on deliberately bad input (`sensitivity`), so a
 * parser that matched nothing cannot report green.
 */

const srcDir = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(srcDir, rel), 'utf8')

interface Rule {
  selector: string
  decls: Record<string, string>
}

function parseRules(css: string): Rule[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim().replace(/\s+/g, ' '),
    decls: Object.fromEntries(
      m[2]
        .split(';')
        .map((d) => d.split(/:(.*)/s).map((s) => s.trim().replace(/\s+/g, ' ')))
        .filter(([prop, value]) => prop && value),
    ),
  }))
}

const SHEET = parseRules(read('primitives.css'))
const rule = (selector: string) => SHEET.find((r) => r.selector === selector)

// ── Tokens ─────────────────────────────────────────────────────────────────

function themeTokens(): Record<'dark' | 'light', Record<string, string>> {
  const css = read('theme.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (re: RegExp) =>
    Object.fromEntries(
      [...(re.exec(css)?.[1] ?? '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [
        m[1],
        m[2].trim(),
      ]),
    )
  const dark = block(/:root\s*\{([^}]*)\}/)
  return { dark, light: { ...dark, ...block(/:root\[data-theme='light'\]\s*\{([^}]*)\}/) } }
}

const KEYWORDS = new Set(['transparent', 'none', 'inherit', '0', 'currentColor'])

/**
 * Declarations that must come from a token, and the token family each one
 * takes. Lengths with no token (2px / 6px padding, 1px borders, min sizes)
 * are allowed as literals, as theme.css says.
 */
function untokenized(rules: readonly Rule[]): string[] {
  const out: string[] = []
  for (const { selector, decls } of rules) {
    for (const [prop, value] of Object.entries(decls)) {
      const where = `${selector} { ${prop}: ${value} }`
      if (['color', 'background-color', 'border-color', 'accent-color'].includes(prop)) {
        if (!KEYWORDS.has(value) && !/^var\(--[a-z0-9-]+\)$/.test(value)) out.push(where)
      } else if (prop === 'box-shadow') {
        if (!/^var\(--shadow-\d\)$/.test(value)) out.push(where)
      } else if (prop === 'border-radius') {
        if (!/^var\(--radius-[a-z]+\)$/.test(value)) out.push(where)
      } else if (prop === 'font-size') {
        if (!/^var\(--text-[a-z0-9]+\)$/.test(value)) out.push(where)
      } else if (prop === 'gap') {
        if (!/^var\(--space-\d\)$/.test(value)) out.push(where)
      } else if (prop === 'outline' || prop === 'border') {
        if (value !== '0' && value !== 'none' && !/var\(--[a-z-]+\)$/.test(value)) out.push(where)
      } else if (prop === 'font-family') {
        if (!/^var\(--font-[a-z]+\)$/.test(value)) out.push(where)
      }
    }
  }
  return out
}

// ── Contrast (WCAG 2.x) ────────────────────────────────────────────────────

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

// ── Target size ────────────────────────────────────────────────────────────

/** Rules of a target class whose min-width / min-height is below 24px. */
function undersized(rules: readonly Rule[], targets: RegExp): string[] {
  const out: string[] = []
  for (const { selector, decls } of rules) {
    if (!targets.test(selector) || /[\s>]/.test(selector)) continue
    for (const prop of ['min-height', 'min-width', 'height', 'width']) {
      const px = /^(\d+)px$/.exec(decls[prop] ?? '')
      if (px && Number(px[1]) < 24) out.push(`${selector} { ${prop}: ${decls[prop]} }`)
    }
  }
  return out
}

// ── Motion ─────────────────────────────────────────────────────────────────

const ANIMATABLE = new Set(['background-color', 'border-color', 'color'])

function motionFindings(rules: readonly Rule[]): string[] {
  const out: string[] = []
  for (const { selector, decls } of rules) {
    if (decls.animation || decls['animation-name']) out.push(`${selector} animates`)
    if (decls.transform) out.push(`${selector} transforms`)
    if (decls.transition) {
      for (const part of decls.transition.split(',')) {
        const prop = part.trim().split(' ')[0]
        if (!ANIMATABLE.has(prop)) out.push(`${selector} transitions ${prop}`)
      }
    }
  }
  return out
}

// ── Adoption scan (JSX) ────────────────────────────────────────────────────

/** The screens redesigns 2/4, 3/4 (auth, t_c712af2c) and 4/4 (shell, t_f64ea39f) move onto the primitives. */
const ADOPTERS = [
  'components/ResourceForm.tsx',
  'components/PasswordGeneratorPanel.tsx',
  'components/ResourceDetailModal.tsx',
  'components/layout/FolderNameDialog.tsx',
  'components/layout/MoveFolderDialog.tsx',
  'pages/TagsPage.tsx',
  'pages/FoldersPage.tsx',
  'pages/VaultPage.tsx',
  'auth/MasterPasswordForm.tsx',
  'pages/RegisterPage.tsx',
  'components/layout/Header.tsx',
  'components/layout/TagsList.tsx',
  'components/SaveNotices.tsx',
  'pages/ImportPage.tsx',
  'components/ImportStoppedNotice.tsx',
] as const

/**
 * Buttons that are not `.btn`, each for a stated reason:
 *  - the Tags page's resource disclosure is a full-width list row, not a button
 *    shape;
 *  - the account menu's entries and the sidebar's tag filters are navigation
 *    rows (full width, no boundary), drawn by layout.css like the primary nav
 *    links next to them.
 */
const NOT_BTN: Record<string, readonly string[]> = {
  'pages/TagsPage.tsx': ['tags-resource-header'],
  'components/layout/Header.tsx': ['app-header__menu-item'],
  'components/layout/TagsList.tsx': ['tags-list__tag'],
}

/** `.field__error` elements that are not a control's description, and why. */
const STANDALONE_ERRORS: Record<string, readonly string[]> = {
  // A save failure for the whole form (role="alert"), not one field's.
  'components/ResourceForm.tsx': ['resource-form__form-error'],
}

interface Tag {
  name: string
  attrs: Record<string, string>
  line: number
}

/**
 * Opening JSX tags named `names`, with their attributes (raw values: `"…"` or
 * the `{…}` expression). A small scanner rather than a regex: attribute
 * expressions nest braces and hold `>` (arrow functions).
 */
function tags(src: string, names: readonly string[]): Tag[] {
  const out: Tag[] = []
  const open = new RegExp(`<(${names.join('|')})(?=[\\s/>])`, 'g')
  for (const m of src.matchAll(open)) {
    let i = (m.index ?? 0) + m[0].length
    const attrs: Record<string, string> = {}
    while (i < src.length) {
      while (/\s/.test(src[i])) i++
      // JSX allows comments between attributes.
      if (src.startsWith('//', i)) {
        i = src.indexOf('\n', i)
        continue
      }
      if (src.startsWith('/*', i)) {
        i = src.indexOf('*/', i) + 2
        continue
      }
      if (src[i] === '>' || src.startsWith('/>', i)) break
      const name = /^[A-Za-z][\w-]*/.exec(src.slice(i))?.[0]
      if (!name) break
      i += name.length
      if (src[i] !== '=') {
        attrs[name] = 'true'
        continue
      }
      i++
      const start = i
      if (src[i] === '"') {
        i = src.indexOf('"', i + 1) + 1
      } else if (src[i] === '{') {
        let depth = 0
        let quote: string | null = null
        for (; i < src.length; i++) {
          const c = src[i]
          if (quote) {
            if (c === quote && src[i - 1] !== '\\') quote = null
          } else if (c === '"' || c === "'" || c === '`') quote = c
          else if (c === '{') depth++
          else if (c === '}' && --depth === 0) {
            i++
            break
          }
        }
      }
      attrs[name] = src.slice(start, i)
    }
    out.push({ name: m[1], attrs, line: src.slice(0, m.index).split('\n').length })
  }
  return out
}

/** Static class names of a className attribute (template expressions dropped). */
function classes(t: Tag): string[] {
  const raw = t.attrs.className ?? ''
  const text = raw.startsWith('"') ? raw.slice(1, -1) : (/^\{`([^`]*)`\}$/.exec(raw)?.[1] ?? '')
  return text
    .replace(/\$\{[^}]*\}/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** The id an element declares, as it appears in source (literal text or expression). */
function idNeedle(t: Tag): string | undefined {
  const raw = t.attrs.id
  if (!raw) return undefined
  return raw.startsWith('"') ? raw.slice(1, -1) : raw.slice(1, -1).trim()
}

function adoptionFindings(file: string, src: string): string[] {
  const out: string[] = []
  for (const t of tags(src, ['button'])) {
    const cls = classes(t)
    if (cls.includes('btn')) continue
    if (cls.some((c) => NOT_BTN[file]?.includes(c))) continue
    out.push(`${file}:${t.line} <button> without .btn [${cls.join(' ')}]`)
  }
  for (const t of tags(src, ['input', 'select', 'textarea'])) {
    const type = /^"([a-z]+)"$/.exec(t.attrs.type ?? '')?.[1]
    if (
      t.name === 'input' &&
      ['checkbox', 'radio', 'color', 'range', 'hidden'].includes(type ?? '')
    )
      continue
    if (!classes(t).includes('input')) out.push(`${file}:${t.line} <${t.name}> without .input`)
  }
  const describedBy = tags(src, ['input', 'select', 'textarea', 'fieldset', 'button'])
    .map((t) => t.attrs['aria-describedby'])
    .filter((v): v is string => v !== undefined)
  for (const t of tags(src, ['p', 'span', 'div'])) {
    const cls = classes(t)
    if (!cls.includes('field__error')) continue
    if (cls.some((c) => STANDALONE_ERRORS[file]?.includes(c))) continue
    const needle = idNeedle(t)
    if (!needle) {
      out.push(`${file}:${t.line} .field__error without an id`)
    } else if (!describedBy.some((ref) => ref.includes(needle))) {
      out.push(`${file}:${t.line} .field__error ${needle} is no control's description`)
    }
  }
  return out
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('primitives.css — what the sheet offers (t_66e49b6d)', () => {
  it('parses the sheet (vacuity guard)', () => {
    expect(SHEET.length).toBeGreaterThan(25)
  })

  it('has a primary, secondary (base), danger and ghost button', () => {
    for (const s of ['.btn', '.btn--primary', '.btn--danger', '.btn--ghost']) {
      expect(rule(s)?.decls.color, `${s} color`).toMatch(/^var\(--/)
      expect(rule(s)?.decls['background-color'], `${s} background`).toBeDefined()
    }
    // The secondary (base) button is drawn by the control boundary token.
    expect(rule('.btn')?.decls.border).toBe('1px solid var(--control-border)')
  })

  it('every button variant has a hover state, and the base has focus-visible and disabled', () => {
    for (const s of ['.btn', '.btn--primary', '.btn--danger', '.btn--ghost']) {
      expect(rule(`${s}:hover:not(:disabled)`), `${s} hover`).toBeDefined()
    }
    expect(rule('.btn:focus-visible')?.decls).toMatchObject({
      outline: '2px solid var(--accent)',
    })
    expect(rule('.btn:disabled')?.decls).toMatchObject({ cursor: 'not-allowed' })
  })

  it('has the field: label, control, hint, error, plus the invalid and focus states', () => {
    for (const s of ['.field', '.field__label', '.field__hint', '.field__error', '.input']) {
      expect(rule(s), s).toBeDefined()
    }
    expect(rule('.field')?.decls['flex-direction']).toBe('column') // label above
    expect(rule('.field__error')?.decls.color).toBe('var(--danger)')
    expect(rule('.field__hint')?.decls.color).toBe('var(--muted-foreground)')
    expect(rule('.input')?.decls.border).toBe('1px solid var(--control-border)')
    expect(rule(".input[aria-invalid='true']")?.decls['border-color']).toBe('var(--danger)')
    expect(rule('.input:focus-visible')?.decls.outline).toBe('2px solid var(--accent)')
    expect(rule('.input:disabled')?.decls.cursor).toBe('not-allowed')
  })

  it('has the badge and the card (with its dialog variant)', () => {
    expect(rule('.badge')?.decls['border-radius']).toBe('var(--radius-full)')
    expect(rule('.card')?.decls['box-shadow']).toBe('var(--shadow-1)')
    expect(rule('.card--overlay')?.decls['box-shadow']).toBe('var(--shadow-3)')
  })
})

describe('primitives.css — built on the redesign 1/4 tokens only', () => {
  const tokens = themeTokens()

  it('every colour, shadow, radius, type size, gap and font is a token', () => {
    expect(untokenized(SHEET)).toEqual([])
  })

  it('every token it uses is defined in theme.css, in both themes', () => {
    const used = new Set(
      [...read('primitives.css').matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]),
    )
    expect(used.size).toBeGreaterThan(15)
    for (const token of used) {
      expect(tokens.dark[token], `${token} (dark)`).toBeDefined()
      expect(tokens.light[token], `${token} (light)`).toBeDefined()
    }
  })
})

describe('primitives.css — accessibility it guarantees', () => {
  const tokens = themeTokens()

  it('every focus ring reaches 3:1 on --background and --card, both themes (WCAG 2.4.7 / 1.4.11)', () => {
    const rings = SHEET.filter((r) => r.selector.includes(':focus-visible'))
    expect(rings.length).toBeGreaterThanOrEqual(2)
    for (const { selector, decls } of rings) {
      const token = /var\((--[a-z-]+)\)/.exec(decls.outline ?? '')?.[1]
      expect(token, `${selector} draws an outline`).toBeDefined()
      expect(decls.outline).toMatch(/^2px solid /)
      for (const theme of ['dark', 'light'] as const) {
        for (const bg of ['--background', '--card']) {
          const ratio = contrast(tokens[theme][token as string], tokens[theme][bg])
          expect(ratio, `${selector} on ${bg} (${theme})`).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })

  it('buttons, inputs and checks are at least 24×24 px (WCAG 2.5.8)', () => {
    expect(rule('.btn')?.decls['min-height']).toBe('32px')
    expect(rule('.btn--sm')?.decls).toMatchObject({ 'min-height': '24px', 'min-width': '24px' })
    expect(rule('.btn--icon')?.decls).toMatchObject({ 'min-height': '24px', 'min-width': '24px' })
    expect(rule('.input')?.decls['min-height']).toBe('36px')
    expect(rule('.check')?.decls['min-height']).toBe('24px')
    expect(undersized(SHEET, /^\.(btn|input|check)\b/)).toEqual([])
  })

  it('transitions animate colours only, nothing moves (reduced motion is index.css)', () => {
    expect(SHEET.filter((r) => r.decls.transition).length).toBeGreaterThanOrEqual(2)
    expect(motionFindings(SHEET)).toEqual([])
  })
})

describe('the screens of redesign 2/4 use the primitives', () => {
  it.each(ADOPTERS)('%s', (file) => {
    const src = read(file)
    expect(tags(src, ['button']).length, 'buttons found').toBeGreaterThan(0)
    expect(adoptionFindings(file, src)).toEqual([])
  })

  it('every field error in these screens is linked (vacuity guard)', () => {
    const linked = ADOPTERS.flatMap((file) =>
      tags(read(file), ['p']).filter((t) => classes(t).includes('field__error')),
    )
    // ResourceForm name/password/folders/tags, generator ×3, Tags, Folders ×2, Move.
    expect(linked.length).toBeGreaterThanOrEqual(12)
  })
})

describe('sensitivity — each scanner can fail', () => {
  it('untokenized() flags literals and accepts tokens', () => {
    const bad = parseRules(
      [
        '.a { color: #fff; box-shadow: 0 1px 2px var(--x); border-radius: 6px; }',
        '.b { font-size: 14px; gap: 6px; outline: 2px solid; font-family: serif; }',
        '.c { color: var(--foreground); background-color: transparent; gap: var(--space-2); }',
      ].join('\n'),
    )
    expect(untokenized(bad)).toEqual([
      '.a { color: #fff }',
      '.a { box-shadow: 0 1px 2px var(--x) }',
      '.a { border-radius: 6px }',
      '.b { font-size: 14px }',
      '.b { gap: 6px }',
      '.b { outline: 2px solid }',
      '.b { font-family: serif }',
    ])
  })

  it('undersized() flags a target under 24 px', () => {
    const bad = parseRules(
      '.btn--x { min-height: 20px; } .btn { min-width: 32px; } .other { height: 4px; }',
    )
    expect(undersized(bad, /^\.(btn|input|check)\b/)).toEqual(['.btn--x { min-height: 20px }'])
  })

  it('motionFindings() flags layout transitions, transforms and animations', () => {
    const bad = parseRules(
      '.a { transition: width 1s, color 1s; } .b { transform: scale(0.98); } .c { animation: x 1s; }',
    )
    expect(motionFindings(bad)).toEqual(['.a transitions width', '.b transforms', '.c animates'])
  })

  it('adoptionFindings() flags an unstyled button, a bare input and an unlinked error', () => {
    const src = [
      '<button type="button" className="plain">x</button>',
      '<input id="a" type="text" />',
      '<input type="checkbox" />',
      '<p id={ids.err} className="field__error">bad</p>',
      '<p id="ok-err" className="field__error">fine</p>',
      '<input className="input" aria-describedby="ok-err" />',
      '<p className="field__error">no id</p>',
    ].join('\n')
    expect(adoptionFindings('probe.tsx', src)).toEqual([
      'probe.tsx:1 <button> without .btn [plain]',
      'probe.tsx:2 <input> without .input',
      "probe.tsx:4 .field__error ids.err is no control's description",
      'probe.tsx:7 .field__error without an id',
    ])
  })

  it('adoptionFindings() reads JSX attributes holding nested braces', () => {
    const src =
      '<input\n  className="input"\n  onChange={(e) => { if (x) { set(e.target.value) } }}\n  // a comment\n  aria-describedby={err ? `${uid}-err` : undefined}\n/>\n<p id={`${uid}-err`} className="field__error">x</p>'
    expect(adoptionFindings('probe.tsx', src)).toEqual([])
    // …and the same error, once no control points at it, is reported.
    expect(adoptionFindings('probe.tsx', src.replace('aria-describedby', 'data-x'))).toEqual([
      "probe.tsx:7 .field__error `${uid}-err` is no control's description",
    ])
  })
})

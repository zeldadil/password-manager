/** @fileoverview Unit tests for PasswordGeneratorPanel (FE-003f, t_b6251876).
 *
 * Length, character sets, passphrase mode, entropy display, "Fill form" callback,
 * validation edge cases, no persistence/logging of the generated value, axe.
 */

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatViolations, runAxe } from '../a11y/axe'
import { EFF_LARGE_WORDLIST } from '../generator/effLargeWordlist'
import { alphabetFor } from '../generator/generator'
import { PasswordGeneratorPanel } from './PasswordGeneratorPanel'

function output(mode: 'password' | 'passphrase' = 'password'): HTMLInputElement {
  return screen.getByLabelText(`Generated ${mode}`) as HTMLInputElement
}

function entropyText(): string {
  return screen.getByTestId('generator-entropy').textContent ?? ''
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

describe('PasswordGeneratorPanel — password mode', () => {
  it('generates a 20-character password from all four sets by default', () => {
    render(<PasswordGeneratorPanel />)
    const v = output().value
    expect(v).toHaveLength(20)
    const alphabet = new Set(alphabetFor(['lowercase', 'uppercase', 'digits', 'symbols']))
    for (const ch of v) expect(alphabet.has(ch)).toBe(true)
    for (const name of [/lowercase/i, /uppercase/i, /digits/i, /symbols/i]) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked()
    }
  })

  it('shows entropy = length × log2(alphabet) and a strength label', () => {
    render(<PasswordGeneratorPanel />)
    expect(entropyText()).toContain(`${(20 * Math.log2(94)).toFixed(1)} bits`)
    expect(entropyText()).toMatch(/Very strong/)
  })

  it('follows the length field', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    const length = screen.getByLabelText('Length')
    await user.clear(length)
    await user.type(length, '64')
    expect(output().value).toHaveLength(64)
    expect(entropyText()).toContain(`${(64 * Math.log2(94)).toFixed(1)} bits`)
  })

  it('restricts output to the selected character sets', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    await user.click(screen.getByRole('checkbox', { name: /lowercase/i }))
    await user.click(screen.getByRole('checkbox', { name: /uppercase/i }))
    await user.click(screen.getByRole('checkbox', { name: /symbols/i }))
    expect(output().value).toMatch(/^[0-9]{20}$/)
    expect(entropyText()).toContain(`${(20 * Math.log2(10)).toFixed(1)} bits`)
    expect(entropyText()).toMatch(/Fair/)
  })

  it('requires at least one character set', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel onFill={vi.fn()} />)
    for (const name of [/lowercase/i, /uppercase/i, /digits/i, /symbols/i]) {
      await user.click(screen.getByRole('checkbox', { name }))
    }
    expect(screen.getByRole('alert')).toHaveTextContent('Select at least one character set.')
    expect(screen.getByRole('group', { name: 'Character sets' })).toHaveAccessibleDescription(
      'Select at least one character set.',
    )
    expect(output().value).toBe('')
    expect(entropyText()).toContain('0.0 bits')
    expect(screen.getByRole('button', { name: 'Fill form' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeDisabled()
  })

  it.each([
    ['7', true],
    ['8', false],
    ['128', false],
    ['129', true],
    ['', true],
  ])('length %j → error shown: %s', async (raw, isError) => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    const length = screen.getByLabelText('Length')
    await user.clear(length)
    if (raw) await user.type(length, raw)
    if (isError) {
      expect(screen.getByRole('alert')).toHaveTextContent('between 8 and 128')
      expect(length).toHaveAttribute('aria-invalid', 'true')
      expect(length).toHaveAccessibleDescription(/between 8 and 128/)
      expect(output().value).toBe('')
    } else {
      expect(screen.queryByRole('alert')).toBeNull()
      expect(output().value).toHaveLength(Number(raw))
    }
  })

  it('Regenerate produces a new value', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    const first = output().value
    await user.click(screen.getByRole('button', { name: 'Regenerate' }))
    // 20 chars over 94 symbols: a collision has probability ~2^-131.
    expect(output().value).not.toBe(first)
    expect(output().value).toHaveLength(20)
  })
})

describe('PasswordGeneratorPanel — passphrase mode', () => {
  it('generates 6 EFF words with the chosen separator and shows words × log2(7776)', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    await user.click(screen.getByRole('radio', { name: 'Passphrase' }))
    // Default separator is '-'; list words may contain '-' themselves ("t-shirt"),
    // so the exact word check is done below with the space separator.
    expect(output('passphrase').value).toMatch(/^[a-z]+(-[a-z]+){5,}$/)
    expect(entropyText()).toContain(`${(6 * Math.log2(7776)).toFixed(1)} bits`)

    const list = new Set(EFF_LARGE_WORDLIST)
    await user.selectOptions(screen.getByLabelText('Separator'), 'Space')
    const parts = output('passphrase').value.split(' ')
    expect(parts).toHaveLength(6)
    for (const w of parts) expect(list.has(w)).toBe(true)

    const count = screen.getByLabelText('Number of words')
    await user.clear(count)
    await user.type(count, '10')
    expect(output('passphrase').value.split(' ')).toHaveLength(10)
    expect(entropyText()).toContain(`${(10 * Math.log2(7776)).toFixed(1)} bits`)
  })

  it('rejects a word count outside 3..20', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    await user.click(screen.getByRole('radio', { name: 'Passphrase' }))
    const count = screen.getByLabelText('Number of words')
    await user.clear(count)
    await user.type(count, '2')
    expect(screen.getByRole('alert')).toHaveTextContent('between 3 and 20')
    expect(output('passphrase').value).toBe('')
  })

  it('credits the EFF wordlist', async () => {
    const user = userEvent.setup()
    render(<PasswordGeneratorPanel />)
    await user.click(screen.getByRole('radio', { name: 'Passphrase' }))
    expect(screen.getByRole('link', { name: 'EFF large wordlist' })).toHaveAttribute(
      'href',
      'https://www.eff.org/dice',
    )
  })
})

describe('PasswordGeneratorPanel — Fill form', () => {
  it('passes exactly the displayed value to onFill', async () => {
    const user = userEvent.setup()
    const onFill = vi.fn()
    render(<PasswordGeneratorPanel onFill={onFill} />)
    const shown = output().value
    await user.click(screen.getByRole('button', { name: 'Fill form' }))
    expect(onFill).toHaveBeenCalledTimes(1)
    expect(onFill).toHaveBeenCalledWith(shown)
  })

  it('passes a passphrase in passphrase mode', async () => {
    const user = userEvent.setup()
    const onFill = vi.fn()
    render(<PasswordGeneratorPanel onFill={onFill} />)
    await user.click(screen.getByRole('radio', { name: 'Passphrase' }))
    const shown = output('passphrase').value
    await user.click(screen.getByRole('button', { name: 'Fill form' }))
    expect(onFill).toHaveBeenCalledWith(shown)
  })

  it('is disabled when no onFill callback is supplied', () => {
    render(<PasswordGeneratorPanel />)
    expect(screen.getByRole('button', { name: 'Fill form' })).toBeDisabled()
  })
})

describe('PasswordGeneratorPanel — secret hygiene', () => {
  it('never writes the value to storage or the console', async () => {
    const user = userEvent.setup()
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m),
    )
    render(<PasswordGeneratorPanel onFill={() => {}} />)
    await user.click(screen.getByRole('button', { name: 'Regenerate' }))
    await user.click(screen.getByRole('radio', { name: 'Passphrase' }))
    await user.click(screen.getByRole('button', { name: 'Fill form' }))
    expect(setItem).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    for (const spy of logs) expect(spy).not.toHaveBeenCalled()
  })

  it('marks the output read-only and opts out of autocomplete/spellcheck', () => {
    render(<PasswordGeneratorPanel />)
    const out = output()
    expect(out).toHaveAttribute('readonly')
    expect(out).toHaveAttribute('autocomplete', 'off')
    expect(out).toHaveAttribute('spellcheck', 'false')
  })
})

describe('PasswordGeneratorPanel — accessibility', () => {
  it('has no axe violations or undecided checks in either mode or in the error state', async () => {
    const user = userEvent.setup()
    const { container } = render(<PasswordGeneratorPanel onFill={vi.fn()} />)
    const check = async () => {
      const results = await runAxe({}, container)
      expect(results.violations, formatViolations(results)).toEqual([])
      expect(results.incomplete.map((r) => r.id)).toEqual([])
    }
    await check()

    await user.click(screen.getByRole('checkbox', { name: /lowercase/i }))
    await user.clear(screen.getByLabelText('Length'))
    await check()

    await user.click(screen.getByRole('radio', { name: 'Passphrase' }))
    await check()
  })
})

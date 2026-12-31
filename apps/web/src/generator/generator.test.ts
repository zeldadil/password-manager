/** @fileoverview Unit tests for the password generator core (FE-003f, t_b6251876).
 *
 * Covers: unbiased rejection sampling over crypto.getRandomValues, character
 * distribution over 10,000 draws, passphrase mode, entropy maths, option
 * validation edge cases, and the absence of Math.random.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EFF_LARGE_WORDLIST } from './effLargeWordlist'
import {
  CHARACTER_CLASSES,
  MAX_LENGTH,
  MAX_WORDS,
  MIN_LENGTH,
  MIN_WORDS,
  alphabetFor,
  entropyBits,
  generate,
  generatePassphrase,
  generatePassword,
  randomIndex,
  strengthLabel,
  validateOptions,
  type CharacterClass,
} from './generator'

const ALL_CLASSES: CharacterClass[] = ['lowercase', 'uppercase', 'digits', 'symbols']

afterEach(() => {
  vi.restoreAllMocks()
})

describe('randomIndex', () => {
  it('draws from crypto.getRandomValues', () => {
    const spy = vi.spyOn(globalThis.crypto, 'getRandomValues')
    randomIndex(10)
    expect(spy).toHaveBeenCalled()
  })

  it('returns integers in [0, n)', () => {
    for (let i = 0; i < 2000; i++) {
      const v = randomIndex(7)
      expect(Number.isInteger(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(7)
    }
  })

  it('rejects values in the biased tail instead of reducing them modulo n', () => {
    // n = 3: 2^32 % 3 = 1, so the largest accepted value is 2^32 - 2.
    // Feed 0xFFFFFFFF (must be rejected) and then 5 (5 % 3 = 2).
    const queue = [0xffffffff, 5]
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(
      <T extends ArrayBufferView | null>(arr: T): T => {
        ;(arr as unknown as Uint32Array)[0] = queue.shift() as number
        return arr
      },
    )
    expect(randomIndex(3)).toBe(2)
    expect(queue).toHaveLength(0)
  })

  it('rejects non-positive or non-integer bounds', () => {
    expect(() => randomIndex(0)).toThrow(RangeError)
    expect(() => randomIndex(-1)).toThrow(RangeError)
    expect(() => randomIndex(2.5)).toThrow(RangeError)
    expect(() => randomIndex(2 ** 33)).toThrow(RangeError)
  })

  it('returns 0 for n = 1', () => {
    expect(randomIndex(1)).toBe(0)
  })
})

describe('alphabetFor', () => {
  it('concatenates the selected classes without duplicates', () => {
    const a = alphabetFor(ALL_CLASSES)
    expect(new Set(a).size).toBe(a.length)
    expect(a.length).toBe(ALL_CLASSES.reduce((n, c) => n + CHARACTER_CLASSES[c].chars.length, 0))
  })

  it('has the documented class sizes', () => {
    expect(CHARACTER_CLASSES.lowercase.chars).toHaveLength(26)
    expect(CHARACTER_CLASSES.uppercase.chars).toHaveLength(26)
    expect(CHARACTER_CLASSES.digits.chars).toHaveLength(10)
    expect(CHARACTER_CLASSES.symbols.chars.length).toBeGreaterThanOrEqual(20)
  })
})

describe('generatePassword — distribution', () => {
  it('never emits a character outside the alphabet and covers every class over 10,000 draws', () => {
    const alphabet = new Set(alphabetFor(ALL_CLASSES))
    const seen = new Set<string>()
    let total = 0
    // 10,000 characters drawn: 100 passwords × 100 characters.
    for (let i = 0; i < 100; i++) {
      const pw = generatePassword({ length: 100, classes: ALL_CLASSES })
      expect(pw).toHaveLength(100)
      for (const ch of pw) {
        expect(alphabet.has(ch)).toBe(true)
        seen.add(ch)
        total++
      }
    }
    expect(total).toBe(10_000)
    for (const cls of ALL_CLASSES) {
      const hit = [...CHARACTER_CLASSES[cls].chars].some((c) => seen.has(c))
      expect(hit, `class ${cls} represented`).toBe(true)
    }
    // With 10,000 draws over ~90 symbols every symbol is expected (~110 hits each).
    expect(seen.size).toBe(alphabet.size)
  })

  it('only uses the selected classes', () => {
    for (let i = 0; i < 50; i++) {
      expect(generatePassword({ length: 64, classes: ['digits'] })).toMatch(/^[0-9]{64}$/)
      expect(generatePassword({ length: 64, classes: ['lowercase', 'uppercase'] })).toMatch(
        /^[a-zA-Z]{64}$/,
      )
    }
  })

  it('is roughly uniform (no symbol wildly over-represented)', () => {
    const counts = new Map<string, number>()
    for (let i = 0; i < 100; i++) {
      for (const ch of generatePassword({ length: 128, classes: ['digits'] })) {
        counts.set(ch, (counts.get(ch) ?? 0) + 1)
      }
    }
    // 12,800 draws / 10 digits = 1,280 expected; allow a very wide ±25% band.
    for (const d of '0123456789') {
      const c = counts.get(d) ?? 0
      expect(c).toBeGreaterThan(960)
      expect(c).toBeLessThan(1600)
    }
  })
})

describe('generatePassword — edge cases', () => {
  it('accepts the 8 and 128 bounds', () => {
    expect(generatePassword({ length: MIN_LENGTH, classes: ['lowercase'] })).toHaveLength(8)
    expect(generatePassword({ length: MAX_LENGTH, classes: ['lowercase'] })).toHaveLength(128)
  })

  it('rejects lengths outside 8..128 and non-integers', () => {
    expect(() => generatePassword({ length: 7, classes: ['lowercase'] })).toThrow(RangeError)
    expect(() => generatePassword({ length: 129, classes: ['lowercase'] })).toThrow(RangeError)
    expect(() => generatePassword({ length: 12.5, classes: ['lowercase'] })).toThrow(RangeError)
    expect(() => generatePassword({ length: Number.NaN, classes: ['lowercase'] })).toThrow(
      RangeError,
    )
  })

  it('rejects an empty class selection', () => {
    expect(() => generatePassword({ length: 16, classes: [] })).toThrow(RangeError)
  })
})

describe('passphrase mode', () => {
  it('embeds the full EFF large wordlist (7,776 unique words)', () => {
    expect(EFF_LARGE_WORDLIST).toHaveLength(7776)
    expect(new Set(EFF_LARGE_WORDLIST).size).toBe(7776)
    for (const w of EFF_LARGE_WORDLIST) expect(w).toMatch(/^[a-z]+(-[a-z]+)?$/)
  })

  it('builds the requested number of list words with the separator', () => {
    const list = new Set(EFF_LARGE_WORDLIST)
    for (let i = 0; i < 200; i++) {
      const p = generatePassphrase({ words: 6, separator: ' ' })
      const parts = p.split(' ')
      expect(parts).toHaveLength(6)
      for (const w of parts) expect(list.has(w)).toBe(true)
    }
  })

  it('accepts the word-count bounds and rejects values outside them', () => {
    expect(generatePassphrase({ words: MIN_WORDS, separator: '.' }).split('.')).toHaveLength(
      MIN_WORDS,
    )
    expect(generatePassphrase({ words: MAX_WORDS, separator: '.' }).split('.')).toHaveLength(
      MAX_WORDS,
    )
    expect(() => generatePassphrase({ words: MIN_WORDS - 1, separator: '-' })).toThrow(RangeError)
    expect(() => generatePassphrase({ words: MAX_WORDS + 1, separator: '-' })).toThrow(RangeError)
  })

  it('draws words through rejection sampling (every index reachable)', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 500; i++) {
      for (const w of generatePassphrase({ words: 20, separator: ' ' }).split(' ')) seen.add(w)
    }
    // 10,000 draws over 7,776 words: expect thousands of distinct words.
    expect(seen.size).toBeGreaterThan(5000)
  })
})

describe('entropyBits', () => {
  it('is length × log2(alphabet) in password mode', () => {
    const size = alphabetFor(ALL_CLASSES).length
    expect(
      entropyBits({ mode: 'password', length: 20, classes: ALL_CLASSES, words: 6, separator: '-' }),
    ).toBeCloseTo(20 * Math.log2(size), 10)
    expect(
      entropyBits({ mode: 'password', length: 8, classes: ['digits'], words: 6, separator: '-' }),
    ).toBeCloseTo(8 * Math.log2(10), 10)
    expect(
      entropyBits({
        mode: 'password',
        length: 128,
        classes: ['lowercase'],
        words: 6,
        separator: '-',
      }),
    ).toBeCloseTo(128 * Math.log2(26), 10)
  })

  it('is words × log2(7776) in passphrase mode', () => {
    expect(
      entropyBits({ mode: 'passphrase', length: 20, classes: [], words: 6, separator: '-' }),
    ).toBeCloseTo(6 * Math.log2(7776), 10)
    expect(
      entropyBits({ mode: 'passphrase', length: 20, classes: [], words: 3, separator: '-' }),
    ).toBeCloseTo(3 * Math.log2(7776), 10)
  })

  it('is 0 for invalid options', () => {
    expect(
      entropyBits({ mode: 'password', length: 20, classes: [], words: 6, separator: '-' }),
    ).toBe(0)
    expect(
      entropyBits({ mode: 'password', length: 4, classes: ['digits'], words: 6, separator: '-' }),
    ).toBe(0)
  })
})

describe('entropyBits — the figure matches the output distribution (FE-003j, t_70373f4b)', () => {
  const base = { mode: 'password' as const, length: 20, words: 6, separator: '-' }

  /** Plug-in Shannon entropy (bits per symbol) of the characters of `text`. */
  function measuredBitsPerChar(text: string): number {
    const counts = new Map<string, number>()
    for (const ch of text) counts.set(ch, (counts.get(ch) ?? 0) + 1)
    let h = 0
    for (const n of counts.values()) {
      const p = n / text.length
      h -= p * Math.log2(p)
    }
    return h
  }

  it('the full alphabet is 94 printable ASCII characters (32 symbols), so 20 chars ≈ 131.1 bits', () => {
    expect(CHARACTER_CLASSES.symbols.chars).toHaveLength(32)
    expect(alphabetFor(ALL_CLASSES)).toHaveLength(94)
    expect(entropyBits({ ...base, classes: ALL_CLASSES })).toBeCloseTo(131.09, 2)
  })

  it('a class listed twice or in another order adds no entropy', () => {
    const digits = entropyBits({ ...base, classes: ['digits'] })
    expect(entropyBits({ ...base, classes: ['digits', 'digits'] })).toBe(digits)
    expect(entropyBits({ ...base, classes: ['symbols', 'lowercase'] })).toBe(
      entropyBits({ ...base, classes: ['lowercase', 'symbols'] }),
    )
    expect(entropyBits({ ...base, classes: ['lowercase', 'lowercase', 'uppercase'] })).toBeCloseTo(
      20 * Math.log2(52),
      10,
    )
  })

  it('grows by exactly log2(alphabet) per extra character, across the whole 8..128 range', () => {
    const perChar = Math.log2(alphabetFor(ALL_CLASSES).length)
    for (let length = MIN_LENGTH; length < MAX_LENGTH; length++) {
      const now = entropyBits({ ...base, length, classes: ALL_CLASSES })
      const next = entropyBits({ ...base, length: length + 1, classes: ALL_CLASSES })
      expect(next - now).toBeCloseTo(perChar, 10)
    }
  })

  it('is 0 just outside the bounds and for a non-integer length or word count', () => {
    for (const length of [MIN_LENGTH - 1, MAX_LENGTH + 1, 12.5]) {
      expect(entropyBits({ ...base, length, classes: ALL_CLASSES })).toBe(0)
    }
    for (const words of [MIN_WORDS - 1, MAX_WORDS + 1, 4.5]) {
      expect(entropyBits({ ...base, mode: 'passphrase', words, classes: [] })).toBe(0)
    }
  })

  it('a passphrase figure ignores the separator and the password-only options', () => {
    const ref = entropyBits({ ...base, mode: 'passphrase', classes: [] })
    for (const separator of ['-', ' ', '.', '_']) {
      expect(entropyBits({ ...base, mode: 'passphrase', separator, classes: [] })).toBe(ref)
    }
    // An invalid password length / no class does not zero a valid passphrase.
    expect(entropyBits({ ...base, mode: 'passphrase', length: 2, classes: [] })).toBe(ref)
    expect(ref).toBeCloseTo(77.55, 2)
  })

  it.each<[string, CharacterClass[]]>([
    ['digits', ['digits']],
    ['symbols', ['symbols']],
    ['all four sets', ALL_CLASSES],
  ])(
    'measured per-character entropy of real output matches log2(alphabet) (%s)',
    (_label, classes) => {
      const size = alphabetFor(classes).length
      // ~1,000 draws per symbol: the plug-in estimate sits within ~0.001 bit of
      // the true value; a generator that drops or favours symbols falls far outside.
      const draws = size * 1000
      let text = ''
      while (text.length < draws) text += generatePassword({ length: MAX_LENGTH, classes })
      const measured = measuredBitsPerChar(text.slice(0, draws))
      expect(measured).toBeGreaterThan(Math.log2(size) - 0.01)
      expect(measured).toBeLessThanOrEqual(Math.log2(size) + 1e-9)
    },
  )

  it('strength labels flip exactly at 50, 75 and 100 bits', () => {
    expect(strengthLabel(74.999)).toBe('Fair')
    expect(strengthLabel(99.999)).toBe('Strong')
    // 8 digits ≈ 26.6 bits is Weak; the 20-character default (≈131 bits) is Very strong.
    expect(strengthLabel(entropyBits({ ...base, length: 8, classes: ['digits'] }))).toBe('Weak')
    expect(strengthLabel(entropyBits({ ...base, classes: ALL_CLASSES }))).toBe('Very strong')
  })
})

describe('strengthLabel', () => {
  it('maps bits to labels at the documented thresholds', () => {
    expect(strengthLabel(0)).toBe('Weak')
    expect(strengthLabel(49.9)).toBe('Weak')
    expect(strengthLabel(50)).toBe('Fair')
    expect(strengthLabel(75)).toBe('Strong')
    expect(strengthLabel(100)).toBe('Very strong')
  })
})

describe('validateOptions / generate', () => {
  it('reports every problem', () => {
    expect(
      validateOptions({ mode: 'password', length: 5, classes: [], words: 6, separator: '-' }),
    ).toEqual({ length: expect.any(String), classes: expect.any(String) })
    expect(
      validateOptions({ mode: 'passphrase', length: 5, classes: [], words: 2, separator: '-' }),
    ).toEqual({ words: expect.any(String) })
    expect(
      validateOptions({
        mode: 'password',
        length: 16,
        classes: ['digits'],
        words: 6,
        separator: '-',
      }),
    ).toEqual({})
  })

  it('dispatches on mode', () => {
    expect(
      generate({ mode: 'password', length: 16, classes: ['digits'], words: 6, separator: '-' }),
    ).toMatch(/^[0-9]{16}$/)
    expect(
      generate({ mode: 'passphrase', length: 16, classes: [], words: 4, separator: '_' }).split(
        '_',
      ),
    ).toHaveLength(4)
  })
})

describe('no Math.random', () => {
  it('never calls Math.random while generating', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be used')
    })
    generatePassword({ length: 128, classes: ALL_CLASSES })
    generatePassphrase({ words: 20, separator: ' ' })
    randomIndex(1000)
    expect(spy).not.toHaveBeenCalled()
  })

  it('has no Math.random reference in the generator sources', () => {
    const dir = dirname(fileURLToPath(import.meta.url))
    const sources = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    expect(sources.length).toBeGreaterThan(0)
    for (const f of sources) {
      expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/Math\s*\.\s*random/)
    }
  })
})

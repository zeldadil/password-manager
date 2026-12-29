/**
 * Password / passphrase generator core (FE-003f, t_b6251876).
 *
 * Pure module: no React, no vault key, no storage, no logging. The only source
 * of randomness is `crypto.getRandomValues`, and every index is drawn by
 * rejection sampling so that no value is favoured by a modulo reduction.
 *
 * Characters are drawn uniformly and independently from the union of the
 * selected classes, so the entropy is exactly `length × log2(alphabet size)`
 * (no "at least one of each class" post-processing, which would make the
 * displayed figure an over-estimate). Passphrases draw words uniformly from
 * the embedded EFF large wordlist: `words × log2(7776)` bits.
 */

import { EFF_LARGE_WORDLIST } from './effLargeWordlist'

export type CharacterClass = 'lowercase' | 'uppercase' | 'digits' | 'symbols'
export type GeneratorMode = 'password' | 'passphrase'

export const CHARACTER_CLASSES: Readonly<Record<CharacterClass, { label: string; chars: string }>> =
  Object.freeze({
    lowercase: { label: 'Lowercase (a-z)', chars: 'abcdefghijklmnopqrstuvwxyz' },
    uppercase: { label: 'Uppercase (A-Z)', chars: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    digits: { label: 'Digits (0-9)', chars: '0123456789' },
    // The 32 printable ASCII punctuation characters.
    symbols: { label: 'Symbols (!@#…)', chars: '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~' },
  })

export const CLASS_ORDER: readonly CharacterClass[] = [
  'lowercase',
  'uppercase',
  'digits',
  'symbols',
]

export const MIN_LENGTH = 8
export const MAX_LENGTH = 128
export const DEFAULT_LENGTH = 20
export const MIN_WORDS = 3
export const MAX_WORDS = 20
export const DEFAULT_WORDS = 6
export const SEPARATORS: readonly string[] = ['-', ' ', '.', '_']

export interface GeneratorOptions {
  mode: GeneratorMode
  length: number
  classes: readonly CharacterClass[]
  words: number
  separator: string
}

export type OptionErrors = Partial<Record<'length' | 'classes' | 'words', string>>

const UINT32_RANGE = 2 ** 32

/**
 * Uniform integer in [0, n) from crypto.getRandomValues.
 *
 * Draws a 32-bit value and rejects it when it falls in the incomplete last
 * block (`>= 2^32 - (2^32 mod n)`), so `value % n` is exactly uniform.
 */
export function randomIndex(n: number): number {
  if (!Number.isInteger(n) || n < 1 || n > UINT32_RANGE) {
    throw new RangeError('randomIndex: n must be an integer in [1, 2^32]')
  }
  const limit = UINT32_RANGE - (UINT32_RANGE % n)
  const buf = new Uint32Array(1)
  for (;;) {
    globalThis.crypto.getRandomValues(buf)
    const v = buf[0]
    if (v < limit) return v % n
  }
}

export function alphabetFor(classes: readonly CharacterClass[]): string {
  return CLASS_ORDER.filter((c) => classes.includes(c))
    .map((c) => CHARACTER_CLASSES[c].chars)
    .join('')
}

function lengthError(length: number): string | undefined {
  if (!Number.isInteger(length) || length < MIN_LENGTH || length > MAX_LENGTH) {
    return `Length must be a whole number between ${MIN_LENGTH} and ${MAX_LENGTH}.`
  }
  return undefined
}

function wordsError(words: number): string | undefined {
  if (!Number.isInteger(words) || words < MIN_WORDS || words > MAX_WORDS) {
    return `Number of words must be a whole number between ${MIN_WORDS} and ${MAX_WORDS}.`
  }
  return undefined
}

export function validateOptions(opts: GeneratorOptions): OptionErrors {
  const errors: OptionErrors = {}
  if (opts.mode === 'password') {
    const l = lengthError(opts.length)
    if (l) errors.length = l
    if (alphabetFor(opts.classes).length === 0) {
      errors.classes = 'Select at least one character set.'
    }
  } else {
    const w = wordsError(opts.words)
    if (w) errors.words = w
  }
  return errors
}

export function generatePassword(opts: {
  length: number
  classes: readonly CharacterClass[]
}): string {
  const l = lengthError(opts.length)
  if (l) throw new RangeError(l)
  const alphabet = alphabetFor(opts.classes)
  if (alphabet.length === 0) throw new RangeError('Select at least one character set.')
  let out = ''
  for (let i = 0; i < opts.length; i++) out += alphabet[randomIndex(alphabet.length)]
  return out
}

export function generatePassphrase(opts: { words: number; separator: string }): string {
  const w = wordsError(opts.words)
  if (w) throw new RangeError(w)
  const picked: string[] = []
  for (let i = 0; i < opts.words; i++) {
    picked.push(EFF_LARGE_WORDLIST[randomIndex(EFF_LARGE_WORDLIST.length)])
  }
  return picked.join(opts.separator)
}

export function generate(opts: GeneratorOptions): string {
  return opts.mode === 'password'
    ? generatePassword({ length: opts.length, classes: opts.classes })
    : generatePassphrase({ words: opts.words, separator: opts.separator })
}

/** Entropy of the generator's output distribution, in bits (0 when options are invalid). */
export function entropyBits(opts: GeneratorOptions): number {
  if (Object.keys(validateOptions(opts)).length > 0) return 0
  if (opts.mode === 'password') return opts.length * Math.log2(alphabetFor(opts.classes).length)
  return opts.words * Math.log2(EFF_LARGE_WORDLIST.length)
}

export function strengthLabel(bits: number): 'Weak' | 'Fair' | 'Strong' | 'Very strong' {
  if (bits < 50) return 'Weak'
  if (bits < 75) return 'Fair'
  if (bits < 100) return 'Strong'
  return 'Very strong'
}

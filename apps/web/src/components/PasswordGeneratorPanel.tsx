/**
 * PasswordGeneratorPanel — FE-003f (t_b6251876).
 *
 * Length / character sets / passphrase mode / entropy display / "Fill form".
 *
 * Security: the generated value lives only in React state of this component.
 * It is never logged, never written to localStorage/sessionStorage, never sent
 * anywhere; the only way out is the `onFill(password)` callback supplied by the
 * caller (the resource form, FE-003e). It is dropped when the panel unmounts.
 */

import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import {
  CHARACTER_CLASSES,
  CLASS_ORDER,
  DEFAULT_LENGTH,
  DEFAULT_WORDS,
  MAX_LENGTH,
  MAX_WORDS,
  MIN_LENGTH,
  MIN_WORDS,
  SEPARATORS,
  entropyBits,
  generate,
  strengthLabel,
  validateOptions,
  type CharacterClass,
  type GeneratorMode,
  type GeneratorOptions,
} from '../generator/generator'
import './PasswordGeneratorPanel.css'

export interface PasswordGeneratorPanelProps {
  /** Receives the generated value when the user clicks "Fill form". */
  onFill?: (password: string) => void
}

const SEPARATOR_LABELS: Record<string, string> = {
  '-': 'Hyphen (-)',
  ' ': 'Space',
  '.': 'Period (.)',
  _: 'Underscore (_)',
}

function parseIntStrict(raw: string): number {
  return /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
}

export function PasswordGeneratorPanel({ onFill }: PasswordGeneratorPanelProps) {
  // React 18 ids look like ":r0:"; strip the colons so they are plain CSS-safe tokens.
  const id = `pwgen-${useId().replace(/:/g, '')}`
  const [mode, setMode] = useState<GeneratorMode>('password')
  const [lengthInput, setLengthInput] = useState(String(DEFAULT_LENGTH))
  const [wordsInput, setWordsInput] = useState(String(DEFAULT_WORDS))
  const [classes, setClasses] = useState<CharacterClass[]>([...CLASS_ORDER])
  const [separator, setSeparator] = useState('-')
  const [value, setValue] = useState('')

  const options: GeneratorOptions = useMemo(
    () => ({
      mode,
      length: parseIntStrict(lengthInput),
      classes,
      words: parseIntStrict(wordsInput),
      separator,
    }),
    [mode, lengthInput, classes, wordsInput, separator],
  )
  const errors = useMemo(() => validateOptions(options), [options])
  const valid = Object.keys(errors).length === 0
  const bits = entropyBits(options)

  const regenerate = useCallback(() => {
    setValue(valid ? generate(options) : '')
  }, [options, valid])

  // A fresh value for every change of options (and on mount).
  useEffect(() => {
    regenerate()
  }, [regenerate])

  const toggleClass = (cls: CharacterClass) => {
    setClasses((prev) => (prev.includes(cls) ? prev.filter((c) => c !== cls) : [...prev, cls]))
  }

  const lengthErrId = `${id}-length-error`
  const wordsErrId = `${id}-words-error`
  const classesErrId = `${id}-classes-error`

  return (
    <section className="card generator-panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="generator-title">
        Generate a password
      </h2>

      <fieldset className="generator-fieldset">
        <legend className="field__label">Type</legend>
        {(['password', 'passphrase'] as const).map((m) => (
          // The whole label is the target (≥ 24 px, WCAG 2.5.8); explicit
          // for/id as well, so jsdom's axe sees one label per input.
          <label key={m} className="check generator-inline" htmlFor={`${id}-mode-${m}`}>
            <input
              id={`${id}-mode-${m}`}
              type="radio"
              name={`${id}-mode`}
              value={m}
              checked={mode === m}
              onChange={() => setMode(m)}
            />
            {m === 'password' ? 'Password' : 'Passphrase'}
          </label>
        ))}
      </fieldset>

      {mode === 'password' ? (
        <>
          <div className="field generator-field">
            <label className="field__label" htmlFor={`${id}-length`}>
              Length
            </label>
            <div className="field__row">
              <input
                id={`${id}-length`}
                className="input generator-number"
                type="number"
                inputMode="numeric"
                min={MIN_LENGTH}
                max={MAX_LENGTH}
                step={1}
                value={lengthInput}
                onChange={(e) => setLengthInput(e.target.value)}
                aria-invalid={errors.length ? true : undefined}
                aria-describedby={errors.length ? lengthErrId : undefined}
              />
              <input
                id={`${id}-length-slider`}
                type="range"
                aria-label="Length slider"
                min={MIN_LENGTH}
                max={MAX_LENGTH}
                step={1}
                className="generator-slider"
                value={Number.isNaN(options.length) ? DEFAULT_LENGTH : options.length}
                onChange={(e) => setLengthInput(e.target.value)}
              />
            </div>
            {errors.length && (
              <p id={lengthErrId} role="alert" className="field__error">
                {errors.length}
              </p>
            )}
          </div>

          <fieldset
            className="generator-fieldset"
            aria-describedby={errors.classes ? classesErrId : undefined}
          >
            <legend className="field__label">Character sets</legend>
            {CLASS_ORDER.map((cls) => (
              <label key={cls} className="check generator-inline" htmlFor={`${id}-class-${cls}`}>
                <input
                  id={`${id}-class-${cls}`}
                  type="checkbox"
                  checked={classes.includes(cls)}
                  onChange={() => toggleClass(cls)}
                />
                {CHARACTER_CLASSES[cls].label}
              </label>
            ))}
            {errors.classes && (
              <p id={classesErrId} role="alert" className="field__error generator-error">
                {errors.classes}
              </p>
            )}
          </fieldset>
        </>
      ) : (
        <>
          <div className="field generator-field">
            <label className="field__label" htmlFor={`${id}-words`}>
              Number of words
            </label>
            <input
              id={`${id}-words`}
              className="input generator-number"
              type="number"
              inputMode="numeric"
              min={MIN_WORDS}
              max={MAX_WORDS}
              step={1}
              value={wordsInput}
              onChange={(e) => setWordsInput(e.target.value)}
              aria-invalid={errors.words ? true : undefined}
              aria-describedby={errors.words ? wordsErrId : undefined}
            />
            {errors.words && (
              <p id={wordsErrId} role="alert" className="field__error">
                {errors.words}
              </p>
            )}
          </div>
          <div className="field generator-field">
            <label className="field__label" htmlFor={`${id}-separator`}>
              Separator
            </label>
            <select
              id={`${id}-separator`}
              className="input generator-select"
              value={separator}
              onChange={(e) => setSeparator(e.target.value)}
            >
              {SEPARATORS.map((s) => (
                <option key={s} value={s}>
                  {SEPARATOR_LABELS[s] ?? s}
                </option>
              ))}
            </select>
          </div>
          <p className="generator-attribution">
            Words from the{' '}
            <a href="https://www.eff.org/dice" target="_blank" rel="noreferrer noopener">
              EFF large wordlist
            </a>{' '}
            (CC BY 3.0 US).
          </p>
        </>
      )}

      <div className="field generator-field">
        <label className="field__label" htmlFor={`${id}-output`}>
          Generated {mode}
        </label>
        <input
          id={`${id}-output`}
          className="input input--mono generator-output"
          type="text"
          readOnly
          value={value}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          data-lpignore="true"
          data-1p-ignore="true"
        />
      </div>

      <p className="generator-entropy" aria-live="polite" data-testid="generator-entropy">
        Entropy: <strong>{bits.toFixed(1)} bits</strong>
        {valid && <> — {strengthLabel(bits)}</>}
      </p>

      <div className="generator-actions">
        <button type="button" className="btn" onClick={regenerate} disabled={!valid}>
          Regenerate
        </button>
        <button
          type="button"
          className="btn btn--primary generator-fill"
          onClick={() => onFill?.(value)}
          disabled={!onFill || !valid || value === ''}
        >
          Fill form
        </button>
      </div>
    </section>
  )
}

export default PasswordGeneratorPanel

import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

// ADR-013 §2.3: `argon2` (Node KDF with an `install` hook) is an approved exception only because its
// code never reaches the browser build. `@password-manager/crypto`'s root entry (src/index.ts) imports
// `argon2`, so browser code may use only the browser-safe subpaths below.
const ADR_013_MESSAGE =
  'ADR-013 §2.3: apps/web may import only @password-manager/crypto/client and @password-manager/crypto/kdf-params. ' +
  'The package root and other subpaths pull in the Node-only `argon2` KDF, which must never reach the browser build.'
const ARGON2_MESSAGE =
  'ADR-013 §2.3: `argon2` is the Node-only KDF and must never reach the browser build. ' +
  'Use @password-manager/crypto/client (backed by argon2-browser, ADR-009).'

const restrictedImports = {
  paths: [
    { name: '@password-manager/crypto', message: ADR_013_MESSAGE },
    { name: 'argon2', message: ARGON2_MESSAGE },
  ],
  patterns: [
    {
      group: [
        '@password-manager/crypto/*',
        '!@password-manager/crypto/client',
        '!@password-manager/crypto/kdf-params',
      ],
      message: ADR_013_MESSAGE,
    },
    // Relative paths into the package bypass the package `exports` map. The bare directory
    // (`…/packages/crypto` or `…/packages/crypto/`) resolves through `main` to src/index.ts.
    { group: ['**/packages/crypto', '**/packages/crypto/**'], message: ADR_013_MESSAGE },
    { group: ['argon2/*'], message: ARGON2_MESSAGE },
  ],
}

// Dynamic import() equivalents of the rules above, as esquery regexes (`\x2F` is `/`: esquery
// regexes cannot contain a literal slash). Each regex is applied to a string-literal source and to
// an expression-free template-literal source (`import(\`…\`)`). A template literal with
// `${…}` expressions is checked on its leading text: any such import starting with a forbidden
// prefix is rejected, since the final specifier cannot be known statically.
const DYNAMIC_FORBIDDEN = [
  // root, or any subpath other than exactly /client or /kdf-params
  ['^@password-manager\\x2Fcrypto(\\x2F(?!(client|kdf-params)$).*)?$', ADR_013_MESSAGE],
  // relative path to the package directory or anything inside it
  ['(^|\\x2F)packages\\x2Fcrypto(\\x2F.*)?$', ADR_013_MESSAGE],
  ['^argon2(\\x2F.*)?$', ARGON2_MESSAGE],
]
const DYNAMIC_FORBIDDEN_PREFIX = [
  ['^@password-manager\\x2Fcrypto(\\x2F|$)', ADR_013_MESSAGE],
  ['(^|\\x2F)packages\\x2Fcrypto(\\x2F|$)', ADR_013_MESSAGE],
  ['^argon2(\\x2F|$)', ARGON2_MESSAGE],
]
const dynamicImportRestrictions = [
  ...DYNAMIC_FORBIDDEN.flatMap(([re, message]) => [
    { selector: `ImportExpression[source.value=/${re}/]`, message },
    {
      selector: `ImportExpression > TemplateLiteral.source[expressions.length=0][quasis.0.value.cooked=/${re}/]`,
      message,
    },
  ]),
  ...DYNAMIC_FORBIDDEN_PREFIX.map(([re, message]) => ({
    selector: `ImportExpression > TemplateLiteral.source[expressions.length>0][quasis.0.value.cooked=/${re}/]`,
    message,
  })),
]

export default tseslint.config(
  { ignores: ['dist', 'node_modules', 'coverage'] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },
  {
    // Test files are included: test helpers (src/a11y/fakeVault.ts, src/auth/testPmV1.ts) sit next to
    // production code, and every current test already complies.
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', restrictedImports],
      // no-restricted-imports does not see dynamic import(), which Vite bundles too.
      'no-restricted-syntax': ['error', ...dynamicImportRestrictions],
    },
  },
  prettier,
)

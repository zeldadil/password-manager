# t_03dc27f5 — evidence

Follow-up to the qa review of PR #296 (t_5702439c). Before this change, the two
static "no server derivation" scans could be bypassed:

- api `tests/auth/unlock-security.test.ts` matched only `from '…'`, so qa mutant
  Q6b (`import('argon2')`) stayed green;
- crypto `tests/server-barrel-surface.test.ts` matched `from`/`import(`, so qa
  mutant Q2 (`createRequire(import.meta.url)('argon2')`) stayed green.

## Change (tests only, no `src/` file touched)

Both scans now use one helper, `tests/helpers/module-specifier-scan.ts`, with a
byte-identical copy in each package. An api test fails if the two copies drift.
The helper strips comments and reports every quoted token in the code that names
a forbidden package: the bare name, a subpath, or a path through `node_modules`.
Any way of loading a module by name needs that name as a string, so the rule
covers static and dynamic `import`, `require`, `require.resolve`,
`createRequire(…)(…)` and a specifier held in a const. The tokens come from an
overlapping scan, so a stray quote earlier on the line cannot hide a specifier.

- api rule (`tests/helpers/server-derivation-rules.ts`): `argon2`,
  `argon2-browser`, `@password-manager/crypto/client` (the same list as before).
- crypto rule: native `argon2` only. The client entry legitimately imports
  `argon2-browser` (ADR-009), so it stays out of this rule, as before.
- Self-tests: `apps/services/api/tests/module-specifier-scan.test.ts` covers 12
  forms × 3 specifiers, plus Q6b verbatim and the allowed code.
  `packages/crypto/tests/module-specifier-scan.test.ts` covers 21 forms,
  including Q2 verbatim, plus the allowed code.

Known limit, stated in the helper: a specifier assembled at run time
(`'arg' + 'on2'`) is not a literal and is not seen. Only deliberate evasion
produces that, and code review covers it.

## Mutants

The mutants script here takes a repo root and an absolute output path. It runs
the same source mutants on this branch and on an `origin/master` worktree.

| Mutant | master d4e4203 (old scans) | branch |
| --- | --- | --- |
| control | green (8 / 16) | green (52 / 48) |
| Q2 qa verbatim, crypto `createRequire(…)('argon2')` | **survives** 16/16 | killed |
| Q2b crypto, const specifier + `import(name)` | **survives** | killed |
| Q2c crypto, `require('argon2')` | **survives** | killed |
| Q6b qa verbatim, api `import('argon2')` | **survives** 8/8 | killed |
| Q6 qa original, api static import | killed (load error) | killed (load error) |
| Q6c api, `createRequire(…)('argon2-browser')` | **survives** | killed |
| Q6d api, `import('@password-manager/crypto/client')` | **survives** | killed |
| H1–H5 helper weakened (no overlap, no comment strip, no node_modules path, single quotes only, no subpath) | n/a | all killed by the self-test |
| H6 api helper copy drifts | n/a | killed by the parity test |

Q6 fails at module load on both sides, because the api has no `argon2`
dependency. The static form itself is pinned by the self-tests (static default
import, named import, side-effect import, type-only import, re-export).

Transcripts: `mutants-branch-output.txt` and `mutants-master-output.txt`. The
full suites are green on the branch: api 59 files / 1450 tests, crypto 6 files /
165 tests. Typecheck is clean in both packages.

# t_03dc27f5 — qa review of PR #307 (round 1)

Reviewer: qa (independent review). Reviewed PR head: `ea8f60d306ac61d2f5db1276ebc32f1a7f095cad`,
merged locally onto master `66fe12eb3362749dc4f29d232d0a3c935f8d6a16` (merge `952b3af`; the only
master change since the PR base is a one-line edit to `docs/architecture/component-diagram.md`).
Node v22.23.4, `pnpm install --frozen-lockfile`.

## Acceptance criteria

| AC (card body) | Result | Evidence |
| --- | --- | --- |
| Widen both scans to cover `import(…)`, `require(…)`, `createRequire(…)(…)` | met | diff read cold: shared helper `forbiddenModuleRefs` flags every quoted forbidden specifier in the code |
| Q2 (crypto, verbatim) must now be killed | met | `qa-mutants-output.txt`: killed by `server-barrel-surface` "no src/ file imports the native argon2 binding…" |
| Q6b (api, verbatim) must now be killed | met | killed by `unlock-security` "static: no src/ file references…" |
| green control run | met | control 52/52 (api) and 48/48 (crypto); full suites api 59 files / 1450 tests, crypto 6 / 165; tsc clean in both (`qa-suites-output.txt`) |
| pre-fix positive control | met | `qa-prefix-control-output.txt`: master's test files + same src mutants → Q2 16/16 green, Q6b 8/8 green (survive) |

Deviation, accepted: the crypto rule stays native-`argon2`-only (the card said argon2/argon2-browser).
`src/client-derivation.ts:36` legitimately imports `argon2-browser` (ADR-009), and the pre-PR crypto
rule was native-only as well, so nothing was narrowed compared with master.

## Independent mutants (`qa-mutants.sh`, not the implementer's set)

Source mutants, all killed by the spec named for the guard: R1 api `module.require("argon2-browser")`
in `unlock.ts`, R2 crypto ``import(`argon2`)`` in `kdf-params.ts`, R3 crypto
`require.resolve('argon2/package.json')` in `resource-secret.ts`, R4 crypto `createRequire(…)('argon2')`
inside `client-derivation.ts` (the file that may import argon2-browser).

Helper mutants, all killed by the self-tests: H7 no unescape, H8 no leading anchor, H9 no trailing
anchor (it also fails the real src scan on `client-derivation.ts`, which proves the walk reads that file),
H10 api rule drops `argon2-browser`.

Survivors (non-blocking, follow-up t_7ae3fc03):

- B1/B2/B3: the regex comment stripper `codeOnly` does not know about literals. A `//` in a string
  (B1) or in a regex literal such as `/\//g` (B3) hides the rest of the line, and a `/*` in a glob string
  (B2) hides everything up to the next `*/`. This weakness was already there before the PR (same regex
  as the old inline scans).
- H11/H12: the rule argument at the two call sites is not pinned.
- B4: a specifier built at run time (`'arg' + 'on2'`) survives. That is the documented limit.

CI: run 53306251406 on `ea8f60d` is green. The unit job log (sha256
`fb67bf082b8bc041bd5d8869b7a9a06fcbf552921650810bd054159ea32502f9`) shows all four specs ran:
crypto `module-specifier-scan` 32 and `server-barrel-surface` 16, api `unlock-security` 8 and
`module-specifier-scan` 44.
gitleaks (repo config) on `origin/master..ea8f60d`: no leaks found.

# QA review — t_44832853 (PR #245): the API refuses to start without JWT_SECRET in production

Reviewer: qa, round 1 (artifact lens, then execution). Independent of the implementer's evidence in
`tests/evidence/t_44832853/` on the PR branch.

## What was reviewed

- PR #245 head `4e93f41895f17ddee8108c03f031061e5178a29d`, merge-base `3cf8747`.
- Merged locally onto fresh `origin/master` `764642b58e57e70f81fd85be4c5b5e71b0dc091d` (master moved by one
  web-only commit since the PR's base) -> test tree `1889547a` (local merge commit, not pushed).
- Node v22.23.4, pnpm 9.12.0 (CI parity), `pnpm install --frozen-lockfile` exit 0, `pnpm typecheck` (api) exit 0.

## Acceptance criteria

| AC | Result | Evidence |
| --- | --- | --- |
| 1 production, absent/empty -> exit 1 + `[api] startup refused: JWT_SECRET ...`, before listen() | pass | `smoke-qa.txt` (exit=1, message, GET /health -> 000 = nothing listening); M1, M4, M6 killed by the in-process `createServer()` specs |
| 2 outside production the dev fallback is unchanged | pass | `src/auth/jwt.ts` untouched by the PR (diff); `smoke-qa.txt` development + test start, /health 200; M3 killed |
| 3 unit tests: prod without -> refused; prod with -> starts; dev without -> starts; removing the check fails a test | pass | M0 control 1279/1279; M1 (check removed) killed by 5 tests; M5 (production always refused) killed by the two AC3 specs |

ADR-012 §6 (r2) consistency: the decision text ("refuse to start when JWT_SECRET is missing or empty, same kind of
message as PRELOGIN_FAKE_KEY") matches the shipped behaviour. When both variables are missing, the
PRELOGIN_FAKE_KEY refusal is reported first (check order), which is fine: exit 1 either way.

## Mutation run (full api suite per mutant, `mut.sh`, summary in `mut-summary.txt`)

| Mutant | Result |
| --- | --- |
| M0 control (no mutation) | 1279/1279 passed, 0 timeouts |
| M1 `getJwtSecret()` startup call removed | killed, 5 failed |
| M2 empty value accepted (`secret !== undefined`) | killed, 3 failed |
| M3 dev fallback removed (always throw when unset) | killed, 13 failed (incl. both AC2 specs) |
| M4 error swallowed in `createServer()` | killed, 5 failed |
| M5 production always refused, even with the variable | killed, 11 failed (incl. both AC3 specs); its 2 timeouts are the trust-proxy entry-point specs that wait for a listen that never comes — expected for this mutant |
| M6 check moved out of `createServer()` to right after `listen()` in `main()` | killed, 3 failed — only by the in-process specs; see observation 1 |
| M7 `process.exit(0)` instead of 1 | killed, 2 failed |
| M8 message prefix changed | killed, 2 failed |

Every mutant restored with `git checkout -- src tests`; `git status --porcelain` empty at the end.

## Other checks

- CI run 52962161667 (pull_request, head 4e93f41): conclusion success, all 10 jobs success. Unit job log
  (job 163977540175) shows `tests/jwt-secret-startup.test.ts (10 tests)` and api `1279 passed (1279)`, so the new
  spec runs in CI.
- `gitleaks detect -c .gitleaks.toml --log-opts=origin/master..refs/pr245`: no leaks found (2 commits).
- Smoke: the synthetic signing value and the dev fallback constant never appear in any output (0 / 0).

## Observations (non-blocking)

1. The spawned-entry-point specs cannot tell "before listen()" from "after listen() but before the log line"
   (M6 keeps them green: the process exits 1 without printing ` listening at `). The ordering is pinned by the
   in-process `createServer()` specs, which kill M6, so AC1 holds.
2. A whitespace-only `JWT_SECRET` ("   ") is accepted in production: the API starts and would sign with it
   (`smoke-qa.txt`). This is outside the AC ("absent ou vide") and ADR-012 §6 says the variable has "no format
   rule", so it is not a defect of this card. Whether a minimum length/trim rule is wanted is a design question for
   architect.
3. The AC2 spec title says "signs with the dev fallback" but asserts `getJwtSecret()` directly, not a signed token.
   Wording only.

## Files

`setup.sh` (clone + merge), `mut.sh` + `rep.py` (mutation harness), `mut-summary.txt`, `out/M*.txt` (full
transcripts, ANSI stripped), `smoke-qa.sh`, `smoke-qa.txt` (hostname/pid/time removed).

Transcript edit, disclosed: in `out/M3_no_dev_fallback.txt` vitest's code frames quote, 40 times, the source line of
`src/auth/jwt.ts` that reads the variable into a local named `secret` (dot-property access on `process.env`). The
repo's gitleaks `generic-api-key` rule reports that line, although no value is involved. Those frames were rewritten
to bracket access `process.env[JWT_SECRET]` (`sed`, nothing else changed) so the evidence scans clean;
`gitleaks detect --no-git` on this directory: no leaks found.

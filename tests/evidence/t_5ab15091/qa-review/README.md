# QA independent review — t_5ab15091 / PR #194

Reviewer: qa (review run 2440, round 1, artifact lens + execution). Reviewed head `dd1383cb1b929f523b40b32d8576c84ff5cfa2bd`,
parent = `origin/master` `f39e80626d470801930d8385243ed709f8b0a690` (PR head sits directly on master, no merge needed).
Fresh clone, `pnpm install --frozen-lockfile`, Node v22.23.5, pnpm 9.12.0 (CI major).

**QA-VERDICT: pass** (not merged: architect sign-off + merge, then the card completes).

## Re-executed (my own runs, transcripts in this directory)

| File | Command | Result |
|---|---|---|
| `01-targeted.txt` | vitest: bound spec + page spec + changePassword unit spec | 3 files, 46 passed |
| `02-web-test.txt` | `apps/web: pnpm test` | 46 files, 578 passed |
| `03-typecheck.txt` | `apps/web: pnpm typecheck` | rc 0 |
| `04-lint.txt` | `apps/web: pnpm lint` | 0 errors, 6 warnings (same 6 as the implementer reports for master), Prettier clean |
| `05-a11y.txt` | `apps/web: pnpm test:a11y` | 23 passed |
| `06-integ-bound.txt` | full-stack spec pm-v1-change-password-bound (real Argon2id/AES-GCM + real API) | 3 passed |
| `07/08-ci-*-excerpt.txt` | CI run 52631442371 job logs (unit, integration) | the new specs ran in CI; run conclusion success on head dd1383c, 11/11 checks pass |

## Acceptance criteria → evidence (read from code, then pinned by mutation)

- AC1 — bound 3, useLock, server-counted unlock, memory only, reset on success / new unlock: counter is a `useRef` in the
  SessionProvider (not the page), reset by `login` with a vault key and by `clear()`; the page locks through `useLock()`
  (POST /auth/lock with bearer, `/unlock`, session cleared) on the 3rd consecutive `wrong-current-password`. Refresh
  (`extend()` → `login` without vault key) keeps the count. No browser-storage write (spec spies `Storage.setItem`).
- QA condition 1 (session scope): spec "2 failures, leave the page, come back, 1 failure → locked"; implementer's N2
  (page-local counter) and my Q11 (provider never stores) are killed.
- AC2 + QA condition 2: after the request is sent, only a well-formed 2xx or 400/401/423/429 is known; lost reply,
  malformed 2xx (missing fields and not-JSON), 5xx, 404 → `outcome-unknown` → lock + exact guidance on /unlock; the
  guidance survives a refused unlock. Server side confirmed: verify + update in one better-sqlite3 transaction, route
  answers 200/400/401 (429 from the limiter).
- AC3: N1 negative control (counter removed) killed in the implementer's run; my Q7 (pre-fix kind
  `invalid-credentials`) and Q11 are further counter-removed variants, both killed.

## My mutation probes (`qa-mutate.mjs`, results `qa-mutation-results.json`)

Chosen to cover branches the implementer's mutate.mjs did not probe. All runs: 0 timeouts, tree restored, `git status` clean.

| Id | Mutation | Result |
|---|---|---|
| Q1 | not-JSON 2xx (readJson catch) → `protocol` (N10 only covered the schema branch) | killed |
| Q2/Q3/Q4 | 400 / 401 / 429 removed from the definitive set | killed / killed / killed |
| Q5 | every 4xx definitive (404 → "could not be changed") | killed |
| Q6 | bound 3 → 2 | killed |
| Q7 | local rewrap failure → `invalid-credentials` (pre-fix state) | killed |
| Q8 | useLock drops the nav state | killed |
| Q9 | unknown outcome locks with the too-many-attempts notice | killed |
| Q10 | `wrong-current-password` falls to the generic protocol message | killed |
| Q11 | provider counter never stored | killed |
| Q12 | pre-send (prelogin) network error treated as unknown + lock | killed |
| Q13 | pre-send network errors also counted | survived — not required by the AC (implementer decision 1: they neither count nor reset); not a defect |
| E1–E5 | any single reset, or any two of {success, clear, unlock}, removed | survived — **equivalent**, confirmed: every success ends in `endSession` → `clear()` in a `finally`, every unlock follows a `clear()` |
| E6 | all three resets removed | killed |

## Bounded caveats (non-blocking)

- No real-browser (Playwright) run of this flow (implementer states the same).
- The `/unlock` notice rides in router history state: in a real browser a reload of `/unlock` re-shows it. It carries
  only the enum (`outcome-unknown` / `too-many-attempts`), no secret.
- Decisions 2 (423 → "could not be changed") and 3 (English rendering of the French message) are consistent with the
  QA condition and the UI language.

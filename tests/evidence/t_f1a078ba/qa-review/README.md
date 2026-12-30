# QA review — t_f1a078ba / PR #204 (ADR-008 C §12, identifier hygiene)

Reviewer: qa (review run 2489). Round 1, artifact lens first, then execution.

- PR head reviewed: `0ab70bc71c2db07d2aa3672c0c83d5c734810dd5`
- Merged onto fresh `origin/master` `c0c7f6283d861e71098d4997c87723730e21884c` → local merge `b2ce0f1` (clean)
- Node v22.23.4, pnpm 9.12.0 (repo pin). Header: `00-header.txt`.

## Criteria (AC2 as corrected by architect on the card after the qa condition)

| AC | Evidence | Result |
| --- | --- | --- |
| 1 trim before validation + storage, '@' in username → 400 /username, email lowercase, email > 254 → 400 /email, vaultKeyEncrypted = 32 | code read of `register-body.ts` (rules run on the normalised string that is stored; `register.ts` stores `input` as returned); implementer mutants M1–M11 re-run (all killed, `04-impl-mutants-rerun.txt`); QA mutants Q4–Q11 (all killed, `05-qa-mutants.txt`) | pass |
| 2 lookup unchanged: trim + lowercase of the whole identifier (no '@' special case) | `prelogin.ts` / `unlock-body.ts` untouched by the PR; M12–M14 killed (M14 = the rejected literal reading); QA Q1/Q2 (unlock-body alone not normalised) killed by the new integration suite + existing unlock specs | pass |
| 3 one failing test per removed rule + non-collision `a@b.test` | 14/14 implementer mutants reproduced, 11/11 extra QA mutants killed; baseline on master's register files: 5 failed / 4 passed (`08-baseline-master-rerun.txt`) as claimed | pass |

## Runs (this host)

- `pnpm install --frozen-lockfile` exit 0; `pnpm typecheck` exit 0 (`02-typecheck.txt`).
- `apps/services/api` full vitest: 45 files, 1097/1097 passed (`03-api-full-summary.txt`).
- New specs run in CI (unit + integration jobs of run 52740581805): `10-ci-new-specs-ran.txt`.
- gitleaks 8.30.1 git mode with `.gitleaks.toml` on `origin/master..0ab70bc`: no leaks; `--no-git` on the PR evidence dir: no leaks.
- `scan-test-data.mjs`: 14 findings on the PR tree, 14 on master — none in the PR's files (`09-scan-test-data.txt`).

## Extra probes

- Q3 (`pickIdentifiedUser` → `rows[0]`) is killed only by `prelogin-unit.test.ts`; the t_b14f6627 integration squat pins
  stay green under it on master **and** on the PR (`06-q3-master-vs-pr.txt`) — SQLite returns the email row first.
  Pre-existing, not introduced by this PR.
- Q3b ("username match wins") kills the same 6 squat pins on master and on the PR (`07-q3b-username-wins.txt`):
  the rewrite of those pins to a legacy-row setup (direct DB UPDATE) keeps their coverage intact.

## Non-blocking notes

- `normalizeRegisterIdentity` duplicates `normalizeIdentifier` instead of importing it; drift is pinned by the
  "same transformation as the lookup" unit test (Q4 NFKC and Q5 tr-TR lowercase both killed).
- `prettier --check` warns on the touched files; master's versions of the same files warn too and CI does not
  enforce prettier (root `lint` ends in `|| true`).

## Reproduce

Scripts here expect a sibling `r1` clone (PR merged onto master) and `m1` worktree at master:
`qa-run.sh`, `qa-mutants.sh`, `q3-control.sh`, `q3b.sh`; `build-evidence.sh` assembled this directory
(ANSI stripped, scratch path replaced by `<scratch>`).

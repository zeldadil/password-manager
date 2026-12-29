# t_dbecf24d — round 3 evidence (2026-12-29): final check of the 3 criteria

Round 1: `tests/evidence/t_dbecf24d/` (PR #121, merged). Round 2: `tests/evidence/t_dbecf24d-r2/`
(this branch, 2026-10-11). Round 3 re-runs everything on current origin/master
**3e7ef63df75e3e83330c036167c3e944ebf1204b**, which contains 38a1ca4 (R9 on a mentioning PR,
architect's 2026-10-11 request) and the later gate fixes b4bdf60 / 82962eb.

Master blobs (re-hashed from `git show origin/master:<path>`):
- `scripts/qa/signoff-gate.mjs` 56c8b97bab105504ab550a815b16e6d191cf76eddc25e181cd64908e9f1868e2
- `scripts/qa/hooks/qa-signoff-gate.sh` 4e1efa9e2e03bc2ccf447f2b8861ff0216f9482574ea46a6793afe707b28c2de
- selftest from this checkout: 248/248 cases passed.

## Criterion 1 — hook in the 7 profiles + verifier output: PASS

- `pre-install-hashes.txt`: before this round the 7 profiles already carried the master blobs
  (qa reinstalled from 82962eb on 2026-11-03, t_a352d5a3). Recorded, not assumed.
- `install-all-dryrun.txt`: `--all` selects 9 dirs. `duckai` still fails the installer's dry-run
  validation (exit 1) and is not installed (it has never run a board card: 0 task_runs, 0 assigned
  cards). `rex-lab` already carries the hook (architect, t_bf5dc528).
- `install-apply.txt`: `--profile` x7 `--apply`, exit 0, 7 copied, configs idempotent.
- `verify-live.txt`: `verify-signoff-gate.sh` x7 `--live` on the selftest fixture:
  **84 ok · 7 warn · 0 FAIL · 3 info, exit 0**. The 7 warn are the expected post-install mtime drift;
  the 3 info are unrelated secret-guard doctor notes, not counted.

## Criterion 2 — gh auth inside the hook env, R9 not A11: PASS 7/7 (+ rex-lab)

`post-install/fires.txt` (script `fire-profiles.sh post-install t_fx148r9 148 inject`), per profile
through `hermes hooks test pre_tool_call --for-tool kanban_complete` with `HERMES_HOME=<profile>`:
- A probe inside the hook subprocess: `gh auth status` exit 0 from hosts.yml, no GH_TOKEN/GITHUB_TOKEN
  in env; installed gate 56c8b97b… `check --pre-complete`: R9=true, A11=false.
- B real installed hook, GitHub live: block, `R9_PR_NOT_MERGED`.
- C control `QA_GATE_GITHUB=off`: R9 gone.
Result: **8 PASS · 0 FAIL** (the 7 card profiles + rex-lab as an out-of-scope coverage row).
Fixture: `t_fx148r9`, injected only in a `.backup` snapshot, declared by `Closes t_fx148r9` in PR #148
(OPEN at fire time). Same limits as round 2: the fixture also gets R4 (synthetic evidence path); these
are hook fires, not real worker completions.

## Criterion 3 — the scheduled audit counts and lists A11; a production A11 is visible: FAIL

What works (mechanism):
- The 6 real weekly runs from 2026-10-10 to 2026-11-09 each posted `AUDIT-RUN:` on t_9c3f521a with an
  `A11 <n>` counter (0 every time) and `--fail-on-a11`.
- `audit-probe.sh` (dry-run, board snapshot, no board write; 0 new comments on t_9c3f521a checked
  after the run), `audit/report-*.txt`:
  - GitHub live: `A11 0 · --fail-on-a11: pass`, no R9/R10 finding on the board.
  - `QA_GATE_GITHUB=off`: `A11 48 · cards: …` (all 48 listed) `· --fail-on-a11: FAIL`, gate exit 1.
  - invalid credential (`GH_TOKEN=x`, empty gh config): `A11 48`, every one `HTTP 401: Bad credentials`,
    `--fail-on-a11: FAIL`. JSON `counts.a11` 0 / 48 / 48 (`audit/a11-counts-from-json.txt`; the JSON
    files themselves are not committed, sha256 in `audit/report-json.sha256`).

What failed (production):
- `audit/cron-executions.txt`: the qa cron `qa-weekly-signoff-audit` (730e2daf32cc) **failed 7 weeks in
  a row, 2026-11-16 → 2026-12-28**, exit 128 at `git fetch` (`Invalid username or token`). The
  wrapper runs `set -e` and fetches before the reporter, so nothing reached the board: no
  `AUDIT-RUN:`, no `AUDIT-RUN-FAILED` notice. The cron incident is `detected` with `alerted_at` empty.
- That outage *is* the A11 condition: with the gh token invalid, every R9/R10 evaluation degraded to
  A11. Cards completed in that window: t_5b31deb8 through a qa worker (2026-12-29 09:54, while
  architect reported the token invalid, comment 1023), plus t_2cc7fd7f (2026-12-17) and t_3f1b0521
  (2026-12-29) closed outside the hook (X3). The A11 state was seen by people reading `gh` errors
  (architect comments 1009, 1023), not by the audit. Re-evaluated today with GitHub live, none of these
  cards has an R9/R10 finding, so the damage is visibility, not a wrongly closed card.
- The miss detector did not fire either: `audit/check-stale.txt` today = `AUDIT MISSING … last
  2026-11-09T07:02:01Z, 50.2 days ago`, exit 1. It is scheduled only in architect's review cron
  17b3aae830ae, which is paused and failing (`audit/architect-cron-17b3aae830ae.txt`, gateway
  `profile_parked`, shared Telegram credential).

So the counter and the list exist and fail the audit, but the one real production A11 episode was
silent for 6 weeks: the credential failure that causes A11 also stops the audit before it can count,
and the stale alarm runs on a dead scheduler.

No secret values in this directory (grep for gh token prefixes / `Token:` lines is empty).

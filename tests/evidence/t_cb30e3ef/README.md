# t_cb30e3ef — a failed weekly audit is visible on the board

Origin: criterion 3 of `t_dbecf24d` failed (qa comment 1084). For 7 weeks (2026-11-16 → 2026-12-28)
`qa-weekly-signoff-audit.sh` stopped at `git fetch` (exit 128, invalid token). Under `set -e`, the
fetch runs before the reporter, so nothing reached `t_9c3f521a`: no `AUDIT-RUN`, no
`AUDIT-RUN-FAILED`. `check-stale` ran only in the architect review cron `17b3aae830ae`, which is
paused and will not be restarted.

Base: `origin/master` b4a2a48984e3420509eab60cbea961990fde107c.

## Changes

- `scripts/qa/cron/qa-weekly-signoff-audit.sh`: until the reporter starts, an ERR trap posts
  `AUDIT-RUN-FAILED: <ISO>` on the maintenance card. The notice has the reporter's own format, the
  failing phase (`git clone` / `git fetch` / `git worktree add`), the exit code and the last
  stderr lines, with credentials redacted. The trap is dropped just before the reporter, which
  reports its own failures, so a notice is never posted twice. The exit code is unchanged
  (non-zero).
- `scripts/qa/cron/qa-audit-stale-check.sh` (new): runs daily from the qa cron. It runs
  `check-stale` from the weekly job's own clone **without fetching**, so it keeps working during a
  GitHub outage. When there is no clone, it falls back to a direct board read. While the stamp is
  stale, it posts one `AUDIT MISSING <YYYY-MM-DD>` comment per day on the maintenance card.
- `QA_SIGN_OFF_GATE.md` §6.5 and change log; `signoff-audit-local.mjs` header comment;
  `qa-signoff-audit.yml`: `bash -n` and the path trigger also cover the new script.

## Evidence — `evidence-run.sh` / `evidence-run.txt`

All board writes go to a `.backup` snapshot of the live board. The live board is only **read**
(C1), and the run ends by checking that it carries no `AUDIT-RUN-FAILED` or `AUDIT MISSING`.

| Case | Result |
|---|---|
| A1 invalid credential, no clone | `git clone` exit 128, `remote: Invalid username or token … Authentication failed`. `AUDIT-RUN-FAILED` posted with that cause. Wrapper exit 128. Credential not in the notice |
| A2 invalid credential, existing clone (the production case) | `git fetch` exit 128, same message. `AUDIT-RUN-FAILED` posted. Wrapper exit 128 |
| B success path | `AUDIT-RUN` +1, `AUDIT-RUN-FAILED` +0 (no double report). Wrapper exit 0 |
| C1 `check-stale`, real, live board | `AUDIT OK: last AUDIT-RUN: 2026-12-29T14:24:44Z (0.0 days ago)`, exit 0, nothing posted |
| C2 snapshot, clock +10 days | `AUDIT MISSING <date>` posted, exit 1. Same day again: not reposted, count stays 1 |
| C3 no clone, clock +11 days | fallback board read, `AUDIT MISSING` posted, exit 1 |

The repo is public again, so GitHub serves it even with a bad credential. To get the exact
production failure, the fake credential is sent to a repository that does not exist. GitHub
then answers exactly as it did for the private repo (`Invalid username or token`).

## Criterion 2 — the cron job

The daily `qa-audit-stale-check` cron job (profile `qa`, `no_agent`, `deliver=local`) is created
after the merge, from the installed copy of the merged script. The job id and its first run will
be recorded on the card in the author's self-check.

# t_c2e34c24 — SEC-GATE installer: post-install check reported a false FAIL (hook not seen)

`install-signoff-gate.sh --all --apply` failed 3 times on profiles where the hook was correctly installed
(backend `t_f10ca03c`, backend `t_d8a84fe2`, architect + docs `t_a352d5a3`) with
`WARN — hermes config get hooks does not list the hook yet`. A re-check right after, with nothing written, always found
the hook.

## Root cause (AC1)

The post-install check was `HERMES_HOME=<p> hermes config get hooks 2>/dev/null | grep -q "qa-signoff-gate.sh"` in a
script running under `set -o pipefail`. `root-cause.txt` shows, on the real CLI (Hermes Agent v1.0.6):

1. hermes writes its stdout in **two** `write()` calls: the YAML body (530 bytes, the hook is on line 3), then a
   lone `"\n"` (strace);
2. when the reader has already closed the pipe, hermes exits **120** (`BrokenPipeError` on the stdout flush,
   `PIPESTATUS=120 0`).

So whenever `grep -q` matched on the first chunk and exited before the second write, the pipeline status was 120 and
the installer reported a configured hook as missing. The window is microseconds wide, hence a random profile now and
then. The same run caught it live: old pipe test `ABSENT(120)` 1/10, capture test `present` 10/10, same profile, same
minute. Not a write/read race nor a cache: the config is already on disk and readable by the time the check runs.
Same class as `t_39a7e9eb`, which fixed only `verify-signoff-gate.sh`. Architect's lead (comment on the card) was
right.

## Fix

The check now **captures** the output in full, then filters it (`grep -qF … <<<"$out"`), and checks hermes' own exit
status separately:

| situation | before | after |
|---|---|---|
| hook configured | exit 0 **or** a false `does not list the hook yet` (race) | `verified: …`, exit 0 |
| hook really absent | exit 1 | exit 1, `does not list the hook` |
| hermes itself fails | read as "hook absent" | exit 1, `hermes config get hooks failed (exit N)` |

The check is not weakened: a missing hook and a hermes failure both still fail `--apply`. Dry runs are unchanged (no
failure for a hook that is not installed yet).

Same pattern fixed wherever a status depended on a `… | grep -q` pipeline in `scripts/qa/hooks/`:

- `install-signoff-gate.sh`, `install-secret-guard.sh`: post-install check (the card's defect).
- `verify-secret-guard.sh`: `config get hooks` and `hooks list` (one capture instead of two `hooks list` runs).
- `verify-merge-guard.sh`: the architect **exclusion** check used `hooks list | grep -q merge-guard && bad || ok`.
  There the race gives a false **PASS**: a merge-guard listed for architect plus exit 120 was read as "absent".
  Hermes failing is now a FAIL ("exclusion not confirmed").
- `printf '%s' "$x" | grep -q` status tests (install-merge-guard, verify-merge-guard, verify-secret-guard) switched to
  here-strings. Low risk, same class.

`no-pipe-grep-q.sh` is a static guard: 18 such status tests at `d0e53ff` (master at branch point), 0 after.

## Evidence (AC2 / AC3)

| script → output | what | result |
|---|---|---|
| `root-cause.sh` → `root-cause.txt` | real CLI, profile backend, read-only: strace of writes, exit status on a closed pipe, old pipe test vs capture ×10 | 2 writes; exit 120; old `ABSENT(120)` 1/10, capture 0/10 false negatives |
| `stub-cases.sh` → `stub-cases.txt` | both installers vs a fake profile root and a stub hermes that makes the race deterministic; 6 cases each (present, rerun, comment-marker repaired, hook absent for hermes, hermes fails, dry run) | 12/12 as expected |
| `SRC_REF=d0e53ff stub-cases.sh` → `stub-cases.pre-fix.txt` | same cases on the pre-fix installers (red control) | `present` and `rerun` fail with the field message `does not list the hook yet` (4 misbehaving cases); the negative cases still fail as they should |
| `negative-real.sh` → `negative-real.txt` | **AC2 negative**, real hermes, throw-away test profiles: profile directory read-only so config.yaml cannot be patched (hook genuinely absent) → exit 1 and real hermes lists 0; plus the comment-marker repair, a fresh install and a removed-entry repair as controls | 8/8 as expected |
| `positive-real-5x.sh` → `positive-real-5x.txt` | **AC2 positive**, real team profiles, `--apply` ×5 per installer | 10/10 runs exit 0, `verified 8/8`, 0 WARN; config.yaml and installed files byte-identical before/after (full sha256 listed). An earlier full run (12:42Z, digests printed as `name=<hex>`, reformatted because that layout trips default-rule gitleaks) was also 10/10 exit 0, so 20 clean `--apply` runs on the real profiles in total; only the second transcript is committed |
| `verifiers-real.sh` → `verifiers-real.txt` | touched verifiers, real profiles, read-only, pre-fix vs fixed back to back | see below |
| `no-pipe-grep-q.sh [ref]` → `no-pipe-grep-q{,.pre-fix}.txt` | static guard | 18 → 0 |

**Profiles for the positive run.** That run covers the 8 profiles whose config carries the hook: the 7 named on the
card plus `rex-lab`, which architect installed later. It does not use `--all`, because `--all` now also selects
`duckai`, which carries neither the sign-off gate nor secret-guard. Installing a fail-closed gate there is a scope
decision for architect, not for this card. `--all` only fills the profile list, so the loop each profile goes through
is the same as with `--profile`.

**Side effect of the positive run.** The hook files were rewritten with bytes identical to the repo copy
(`signoff-gate.mjs` 56c8b97b…, `qa-signoff-gate.sh` 4e1efa9e…, `secret-guard.mjs` 2e60bb23…, `secret-guard.sh`
271a65a1…; full digests in the transcript), so their mtime moved. `hermes hooks doctor` therefore shows the usual
`script modified since approval` until the next auto-accepted run (QA_SIGN_OFF_GATE.md, doctor note).

**verifiers-real.txt.** `verify-merge-guard.sh --all`: 74 ok · 0 FAIL, both before and after the fix.
`verify-secret-guard.sh --all`:

- Before the fix: 65 ok · 21 FAIL. 4 of those FAILs are this defect, on profiles that do carry the hook: `config get
  hooks does not resolve` ×2 and `hooks list does not show` ×2. A third occurrence of each message is on `duckai`,
  which is genuine.
- After the fix: 71 ok · 17 FAIL. The 4 false FAILs are gone. The ok count rises by 6 because the 2 profiles whose
  `hooks list` check used to fail now also reach the consent check. The only remaining hermes-related FAILs are on
  `duckai`, which really has no hook.
- The remaining FAILs are present on both sides and come from issues outside this card (reported on the card):
  - `doctor reports issues`: the doctor tolerance that t_39a7e9eb fixed for the sign-off verifier only, plus the mtime
    drift from the positive run.
  - `matcher does not reference kanban_comment` on backend, frontend and qa: the verifier's regex requires a quoted
    `matcher: "…"`, and those configs have it unquoted.
  - `duckai` has no secret-guard.

## Update after PR #167 (merge of master into this branch)

PR #167 (`t_5303ac51`, merged first) fixed the same post-install check with `hooks_out="$(… || true)"` and also
changed the patch flow (`patch-config.py` honours `--hook-marker`/`--matcher` and appends through the new shared
planner `patch-hook-entry.py`). The merge kept this branch's check, which is stricter: a failing
`hermes config get hooks` is reported as such (`hermes config get hooks failed (exit N)`) instead of being folded into
"does not list the hook". All other #167 changes are taken as they are.

Effects on the evidence, re-run on the merged head:

- `stub-cases.sh` copies `patch-hook-entry.py` into its mini repo (without it the patcher refuses, exit 3, and the
  installer correctly fails closed). The old `absent` case (marker left only in a comment) is now **repaired** by the
  patcher since #167, so it became `comment-marker-repaired` (expect 0). The post-check negative is a new
  `absent-for-hermes` case: the entry is written but the stub hermes does not list it, so the installer must exit 1.
- `negative-real.sh`: same reason, the comment-marker case moved to `comment` (repaired, real hermes lists the hook).
  The real negative is now a profile whose directory is read-only: config.yaml cannot be patched, real hermes lists
  0 hooks, and the installer exits 1. A hook that is really absent after the install still fails `--apply`.
- `positive-real-5x.sh`: 10/10 runs exit 0, `verified 8/8`, 0 WARN, no byte mismatch.
- `root-cause.sh`: 0/10 false negatives this time for both tests. The race is timing dependent; the deterministic
  replay is `stub-cases.txt`.
- `no-pipe-grep-q.sh`: 0 pipe-to-`grep -q` status tests in `scripts/qa/hooks/*.sh`.
- `verifiers-real.sh`: verify-secret-guard --all 64 ok · 21 FAIL before → 71 ok · 17 FAIL after (the 4 false FAILs of this defect are gone; the 17 left are the pre-existing doctor-tolerance, matcher-regex and duckai items listed above); verify-merge-guard --all 74 ok · 0 FAIL on both sides.

`stub-cases.pre-fix.txt` and `no-pipe-grep-q.pre-fix.txt` are the original red controls (pre-fix installers at
`d0e53ff`) and are kept unchanged.

## Reproduce

```
bash tests/evidence/t_c2e34c24/root-cause.sh backend      # read-only
bash tests/evidence/t_c2e34c24/stub-cases.sh               # no real profile touched
SRC_REF=d0e53ff OUT=$PWD/stub-cases.pre-fix.txt bash tests/evidence/t_c2e34c24/stub-cases.sh
bash tests/evidence/t_c2e34c24/negative-real.sh            # throw-away profiles under $TMPDIR
bash tests/evidence/t_c2e34c24/positive-real-5x.sh         # WRITES to the real profiles (identical bytes)
bash tests/evidence/t_c2e34c24/verifiers-real.sh           # read-only
bash tests/evidence/t_c2e34c24/no-pipe-grep-q.sh [ref]
```

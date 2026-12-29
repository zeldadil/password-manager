# t_5303ac51 — patch-config.py ignored `--hook-marker`/`--matcher`; installers announced "patched" without a write

Fix commit: `b905954` on branch `qa/t_5303ac51-patch-config-append` (base `d0e53ff`, origin/master at branch time).
Author: qa (worker run). This README is the author's evidence, not an independent sign-off.

## Defect, reproduced on the base (`selftest-red.txt`, 4/31)

- `patch-config.py` split argv into "args" (anything not starting with `--`) and "flags"; the values of
  `--hook-marker secret-guard.sh --matcher '^(…)$'` landed in "args" and were never read. Marker hard-coded to
  `qa-signoff-gate.sh`, matcher to `^kanban_complete$`. On a profile with the sign-off hook:
  `patch-config: hook already present … (no change)` (RED U1, I2).
- `install-secret-guard.sh` then printed `patched <cfg>` unconditionally (the `echo` ran after `|| fail=1`).
- Further defects found by the same fixtures:
  - a comment that merely names `qa-signoff-gate.sh` made the patcher skip a fresh profile (RED U5/U6) — the old
    check was `marker in text`;
  - inline `hooks: {post_tool_call: []}` was "patched" by appending a second top-level `hooks:` key; YAML
    last-key-wins, so the existing hooks were silently dropped, and the installer reported success (RED U8, I7);
  - `hooks:` holding another event only → patched text did not parse (refused safely, RED U7).
- The 4 checks that pass on the base are idempotence/dry-run checks that pass vacuously there (nothing was ever
  added): U3 ×2, I1, I8-second-round.

## Fix (GREEN `selftest-green.txt`, 31/31)

| Criterion | Where | Checks |
|---|---|---|
| AC1 `--hook-marker`/`--matcher` read, defaults = old values; appends; idempotent per marker | `patch-config.py` (argparse; shared planner `plan_entry()` of `patch-hook-entry.py`) | U1, U2, U5 (back-compat, no flags), U6, U7, U8b, U9–U12 |
| AC2 fixture with sign-off hook → secret-guard then merge-guard → 3 entries; second run changes nothing | two fixtures (mid-file / appended) and a fresh profile | U1–U3 ×2, I2–I4, I6 (reverse order), I8 |
| AC3 installer says "patched" only on a real write | `install-secret-guard.sh`, `install-signoff-gate.sh`: patcher output contract + entry present in the file; refusal = FAIL, exit ≠ 0 | I2, I4, I5, I7 ×2, I8 |

Test types: unit (patchers on `scripts/qa/hooks/fixtures/patch-config/*.yaml`, copied to a temp dir) and
integration (the three installers, dry run and `--apply`, on a temporary profiles root; `hermes` stubbed on PATH).

## Post-install "flaky WARN" — root cause and fix (`hermes-pipefail-probe.txt`, `selftest-red-postcheck.txt`)

The installers run under `set -o pipefail`; their post-check was `hermes config get hooks | grep -q <hook>`. When
`grep -q` matches and closes the pipe before hermes exits, hermes exits **120**, and pipefail turns the `if` false:
`WARN — hermes config get hooks does not list the hook yet`, exit 1, after a correct write. Probe on a real temp
profile: false negatives 3/30 with `grep -q` in the committed transcript (4/30 and 6/30 in two earlier exploratory
runs, not committed); 0/30 when grep reads to EOF. Fix: capture the
output, then `grep -qF … <<<"$out"`. Isolated A/B: the branch scripts with only the post-check reverted fail
exactly one check (I9, stub writes a trailer after 0.3 s) — 30/31.

## Real hermes integration (`real-hermes.txt`)

Hermes Agent v1.0.6, temp profiles root, profile seeded with the sign-off-only fixture: secret-guard then
merge-guard `--apply` → `hermes config get hooks` lists 3 `pre_tool_call` entries; second round: config sha256
unchanged, both installers report "already present", no WARN, 4/4 installer exits 0. Exploratory runs of the same
script (not committed): with the old post-check, the WARN in 3 of 6 secret-guard runs; with the fix, 0 of 6 over
three runs.

## Not changed / notes

- `install-merge-guard.sh` is **not** affected by the marker defect: it calls `patch-hook-entry.py`, which already
  read `--marker`/`--matcher` and appended. Covered by I3/I6/I8. Its dry-run still pre-greps the raw file
  (a comment naming `merge-guard.sh` would make the dry run say "already"), apply path is honest — left as is.
- Hermes v1.0.6 moves stray `config.yaml.bak.*` into `<profile>/backups/config/` on its next start, so the
  installers' rollback hint ("restore `<profile>/config.yaml.bak.<timestamp>`") points to the wrong folder after a
  hermes run. Backups are not lost. Not changed here.

## Reproduce

```bash
bash tests/evidence/t_5303ac51/run-all.sh d0e53ffc5fe0ccb0dfbc8b57277fa353c1bc0167
```

Needs python3 with PyYAML and `hermes` on PATH (real-hermes and probe only). Nothing touches a real profile:
every installer gets `--profiles-root <tmp>`, every hermes call `HERMES_HOME=<tmp profile>`.

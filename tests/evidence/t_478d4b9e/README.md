# t_478d4b9e — R3 blocks the completion itself

Origin: qa finding on `t_dbecf24d`, comment 1085. In `scripts/qa/signoff-gate.mjs`, R3
(`fail`/`blocked` must not sit on a done card) was evaluated only when `task.status === "done"`.
The completion hook evaluates the card while it is still `running` (`preComplete: true`), so a
card whose latest qa record was `fail` or `blocked` could complete; R3 appeared only in the
weekly audit afterwards.

Fix: the R3 condition is `(preComplete || task.status === "done") && postEpoch`, aligned with the
other rules of the same scope. A plain `check` of an open card stays silent (a fail on a card
under review is not a violation). The pre-complete message tells the agent what to do.

Base: `origin/master` b4a2a48984e3420509eab60cbea961990fde107c. Node v22.23.4.

## AC1 — condition

`scripts/qa/signoff-gate.mjs`, R3 block: `(preComplete || task.status === "done")`.
`QA_SIGN_OFF_GATE.md`: R3 row of the rules table and the change-log row updated.

## AC2 — selftest

Section 13, 6 cases (3 behaviour, 3 controls):

| File | Result |
|---|---|
| `selftest-red.txt` | new cases against the UNCHANGED master gate: 251/254, the 3 behaviour cases fail (running `fail` → 0 violations; running `blocked` → 0 violations; hook → `{}` allow), the 3 controls pass |
| `selftest-green.txt` | fixed gate: 254/254 (the 248 existing cases stay green) |

## AC3 — replay of `r3-fail-verdict-probe.sh`

`r3-fail-verdict-probe.sh` is a byte copy of the probe from PR #148
(`evidence/t_dbecf24d-r2`, `tests/evidence/t_dbecf24d-r3/`, sha256
f9ad79d1552bfd2ff88c5681df0cfc4f5066ce11ae4188fed7dfa64717866949). `r3-probe-replay.sh` runs it
twice through the real installed qa hook (`hermes hooks test`) on a `.backup` snapshot, card
`t_dbecf24d` (latest qa record 1084 = `fail`):

- run A, installed gate (master): hook `exit=0`, `{}` — the completion is allowed (the defect);
- run B, same hook with `SIGNOFF_GATE_SCRIPT` = this branch's gate: hook `exit=2`, `block`,
  `R3_VERDICT_NOT_TERMINAL: card cannot complete: its latest QA verdict is "fail"`.

Output: `r3-probe-replay.txt`. The live board is never written.

## Board impact — `board-impact.sh` / `board-impact.txt`

One snapshot of the live board, master gate vs fixed gate, `QA_GATE_GITHUB=off` on both sides:

- 190 done cards, audit view: 0 per-card rule-set change (enforced 163, failures 35 on both);
- 60 open cards under `--pre-complete` (what the hook would decide): R3 changes on 3, each with a
  qa `fail`/`blocked` as latest record — `t_c2e34c24` (1126 blocked), `t_d4cbe6c1`
  (1122 fail), `t_dbecf24d` (1084 fail). These completions are now refused until qa re-verdicts.

## After merge

Reinstall the gate in the profiles (`install-signoff-gate.sh --all --apply` + `verify-signoff-gate.sh --all --live`).

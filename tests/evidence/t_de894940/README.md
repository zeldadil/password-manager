# Evidence: t_de894940 (web-tls-modes `printf | grep -q` under pipefail)

Fix commit: `85de91c` (this branch, `deploy/smoke/web-tls-modes.sh` only). It
uses the same here-string rewrite as t_db0a193d (PR #267) in compose-smoke.

## AC1: no `| grep -q` left

`rg -n '\| *grep -q' deploy/smoke/web-tls-modes.sh` returns nothing (exit 1).
The rewrite covers the 4 checks named on the card (old lines 18, 44, 45, 56).
The `pass` message on line 19 (`printf | grep 'startup refused'`, no `-q`)
cannot be cut off, because grep without `-q` reads all its input. It now uses a
here-string too, so the refusal check reads the same way in both places. Two
display-only pipes are unchanged: `docker logs | grep '^\[web\]'` and
`find | head -3`. They print output for the reader and decide no PASS/FAIL.

## AC2a: probe (old lines vs new lines, 3000 runs each)

The `pipefail-probe.sh [PAD] [RUNS]` script runs the 4 old lines and their
rewrite under `set -uo pipefail`, on a header block that carries HSTS and CSP
and on a refusal message. Both are padded after the matching line.

| file | header / refusal bytes | old L18 FF | old L44 FF | old L45 FF | old L56 false PASS | new (all 4) |
| --- | --- | --- | --- | --- | --- | --- |
| probe-70k.txt | 70 845 / 70 050 | 523 | 503 | 546 | 519 | 0 |
| probe-small.txt | 1 045 / 250 | 1 | 0 | 0 | 0 | 0 |

FF means a false FAIL. "L56 false PASS" counts runs where HSTS was present but
the old negative check reported it absent, so the smoke would print
`PASS internal mode: no HSTS`. On real-size blocks the rate is low, as the card
says, but it is not zero (1 on L18 in this run). Each probe also checks that
the new patterns still report "absent" when the line is really missing.

## AC2b: real image, control + mutants (new script)

The `mutation-run.sh` script in this dir builds the web image from a
`git archive` export of the branch under the tag `pm-tde894940-web:local`, so
the operator's `password-manager-web:local` is not retagged. Each mutant is a
thin image `FROM` that tag which overwrites one file. The smoke always uses the
branch's `web-tls-modes.sh`, on port 18444. See `runs-summary.txt` and `runs/`
(`*.diff` = the exact mutation):

- control, control-2, control-3: exit 0, 10 PASS, 0 FAIL.
- mut-hsts-internal (HSTS added to `tls-internal.caddy`, the negative check
  L56): exit 1, `FAIL internal mode: HSTS sent`.
- mut-no-hsts-operator (HSTS removed from `tls-operator.caddy`, L44): exit 1,
  `FAIL operator mode: HSTS missing`.
- mut-hsts-preload (`max-age=31536000; preload`, the exact match of L44):
  exit 1, `FAIL operator mode: HSTS missing`.
- mut-no-csp (CSP line removed from the generated `csp.caddy`, L45): exit 1,
  `FAIL operator mode: CSP missing`.
- mut-refusal-msg (`pm-site.sh` prints "startup rejected", L18): exit 1,
  5 FAIL, one per refusal case.

Run: `bash tests/evidence/t_de894940/mutation-run.sh <commit> <absolute-out-dir>`.
The script removes its images when it finishes.

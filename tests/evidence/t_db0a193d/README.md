# Evidence: t_db0a193d (compose-smoke `printf | grep -q` under pipefail)

Fix commit: `8390ccb` (this branch, `deploy/smoke/compose-smoke.sh` only).

## AC1: no `| grep -q` left

`rg -n '\| *grep -q' deploy/smoke/compose-smoke.sh` returns nothing (exit 1).
The rewrite covers all 10 `printf … | grep -q[i]` checks. It also covers two more
producers piped into `grep -q` that can be cut off the same way:
`curl …:3000/health | grep -q` and `compose logs api | grep -q`. Both are now
captured into a variable first, then searched with a here-string. The `fail`
message's `printf | grep -m 1 … || printf | tail` now uses here-strings too.

## AC2a: probe (old pattern vs new pattern, 3000 runs each)

`pipefail-probe.sh [PAD] [RUNS]` is derived from qa's
`tests/evidence/t_540074a2/qa-review/pipefail-probe.sh`. It also counts false
PASSes of the negative checks (`grep -qi '^server:' && fail || pass`). With
`Server:` present, SIGPIPE makes the old form report the header as absent,
so the smoke prints PASS. The card says "never a false PASS", but that only
holds for the positive checks.

| file | block | old false_fail | old false_pass | new false_fail | new false_pass |
| --- | --- | --- | --- | --- | --- |
| probe-70k.txt | 70 827 B | 1963 | 1952 | 0 | 0 |
| probe-70k-rerun.txt | 70 827 B | 1211 | 1268 | 0 | 0 |
| probe-813b.txt | 827 B | 0 | 0 | 0 | 0 |

On the small block, the old pattern gave 0 false fails in this run. qa measured
1–2 per 3000, so the rate is low and depends on host scheduling. The 70 KB
block is the control that reproduces it. Every probe run also checks that the
new pattern reports "absent" on a block without `Referrer-Policy`.

## AC2b: full smoke, control + Caddyfile mutants (new smoke)

The `mutation-run.sh` script in this dir runs on a `git archive` export with an
isolated network, image tags and port 18443. See `runs-summary.txt` and `runs/`:

- control, control-2, control-3: exit 0, 35 PASS, 0 FAIL.
- mut-referrer (no `>Referrer-Policy`): exit 1, `FAIL GET {/,/login,/vault} Referrer-Policy missing`.
- mut-nosniff (no `>X-Content-Type-Options`): exit 1, `FAIL GET {/,/login,/vault} nosniff missing`.
- mut-server (no `-Server`, a negative check): exit 1, `FAIL GET {/,/login,/vault} Server header present`.

Observation, not a change in this PR: in mut-server, `GET /health no Via/Server
header` still PASSes. In that run the proxied `/health` response carried no
`Server` header. The check logic is the same as before the fix; only the
SIGPIPE path was removed.

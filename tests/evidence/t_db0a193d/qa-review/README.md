# QA review round 1: t_db0a193d / PR #267 (compose-smoke here-strings)

Reviewer: qa. Reviewed head: `8ecec15ae1ff87804407810f3f50aa4a575ce4aa` (fix `8390ccb` + evidence commit).
Base at review time: `ec4f0c9`. Master later moved to `07dda41`, a web-only change. It leaves
`deploy/` and `.github/` unchanged, and `git merge-tree` reports a clean merge.

Verdict: **pass**. Lens: artifact (cold diff read), plus independent execution.

## AC1: no `| grep -q` on a producer that can be cut off

- `rg -n '\| *grep -q' deploy/smoke/compose-smoke.sh` on the head: exit 1, no match.
- I read the diff cold. All 10 `printf | grep -q[i]` checks, `curl :3000 | grep -q` and `compose logs api | grep -q`
  now use here-strings. The two producers are captured with `|| true`, which keeps the old "pipeline failed → else
  branch" meaning and stops `set -e` from aborting the script. The `grep -m 1` in the migration fail message was a
  `printf |` pipe too and is now a here-string.
- I checked the other pipes left in the file: `| tail`, `| sed`, `| awk 'NR==1…'`, `| tr`, `| sed -n '1,5p'` all read
  their whole input. `| head -c 200` sits only inside the argument of a `fail` message, so its status is never tested.
  None of them can turn a check false.
- Out of scope: `deploy/smoke/web-tls-modes.sh` (`set -uo pipefail`) still has 4 instances, one of them a negative
  check. That script is not run in CI. Follow-up card: t_de894940 (triage, backend).

## AC2a: probe. QA harness that runs the real lines, not retyped copies

`line-harness.sh <repo> <rev> 70000 3000` pulls the 6 header-check lines out of
`git show <rev>:deploy/smoke/compose-smoke.sh` (the 5 per-path checks and the `/health` Via/Server check). It `eval`s
them under `set -euo pipefail` with stub pass/fail. Each line runs twice per iteration. The first run uses a healthy
block and must PASS. The second uses a block with that one check broken and must FAIL: the positive header removed,
or the negative header added at the top. The decisive line always comes before 70 000 bytes of padding.

| rev | wrong outcomes over 6 lines × 2 states × 3000 runs |
| --- | --- |
| PR head `pr267` (`harness-new-70k.txt`) | **0** |
| master `origin/master` = ec4f0c9, pre-fix (`harness-old-70k.txt`, control) | **1227**: false FAILs on nosniff 122 and referrer 150; false PASSes on server 211, via 308, HSTS 178, /health via/server 258 |

This confirms backend's correction of the card. On the negative checks the old pattern gave **false PASSes**, so
the card's "never a false PASS" was wrong. The new lines give the right outcome in both states on every run, which
also shows that a check whose header is actually missing (or actually present) still fails.

## AC2b: full smoke, QA's own mutants (different from the implementer's)

`docker-runs.sh` works on a `git archive` export of the head, with network 172.31.251.0/29, tags `pm-qa-db0a-*`
and port 18445. See `docker-summary.txt` and `docker/`. The LAN IP is redacted as `<HOST_IP>`.

- control: exit 0, 35 PASS, 0 FAIL. The new capture paths ran for real: `:3000 does not reach the API` and
  `api log: startup refused…` both PASS.
- mut-via (Caddyfile without `-Via`): exit 1, one FAIL, `GET /health leaks Via/Server`. This is the check backend
  reported as never exercised by mut-server. It does fire when the proxied response carries `Via`.
- mut-hsts (Caddyfile with `>Strict-Transport-Security` added): exit 1, 3 FAILs, `GET {/,/login,/vault} HSTS sent
  with tls internal`.
- Backend's own runs (README, `runs/`): Referrer-Policy, nosniff and Server each fail 3 times. Together with mine,
  every header check in the loop and the /health check has a mutant that makes it FAIL on a real stack.

## AC3: CI

Run 53117859460 (`pull_request`, headSha `8ecec15…`) concluded success, and all 11 jobs are green.
`docker-images` job 164486145772 log (sha256 `653fe417b1131da72d9f6634662c3f5af2a2ef92e063d2f6ff100ce240a4f616`):
35 PASS lines, `== result: 0 failure(s)`. Excerpt in `ci-docker-images-excerpt.txt`.

## Other checks

- gitleaks on the PR range (`origin/master..pr267`): no leaks found (`gitleaks-pr.txt`).
- Factual note, not blocking: the card and the architect comment call `docker-images` a *required* check. Branch
  protection's required contexts are `install-lockfile, lint-typecheck, unit, integration, e2e, dependency-audit,
  secret-scan, build`, and `ci.yml` says "NOT a required check yet". The flake still turned PR CI red, so the fix
  is still worth having.
- No implementation files were edited by the reviewer.

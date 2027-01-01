# QA review — t_de894940 / PR #270 (round 1)

Reviewer: qa. Reviewed head `47f4380fad01f648f905f55d0e578b3a55f1ee49`
(merge-base = `origin/master` `6765249774eeaed83a800076587680f4142686d5`,
so the PR is on the current master). Only
`deploy/smoke/web-tls-modes.sh` changes outside `tests/evidence/`.
The smoke script is identical at `85de91c`, `b2c0bd9` and the head.

## AC1 — no `| grep -q` left

`rg -n '\| *grep -q' deploy/smoke/web-tls-modes.sh` on the head: no output,
rc=1. The remaining pipes (`hostname -I | awk`, `docker logs | grep`,
`printf | head -1`, `openssl s_client | openssl x509`, `find | head -3`) do
not decide a PASS or FAIL through their exit status. `bash -n` is clean.

## AC2a — the REAL lines, extracted from each revision (`line-harness-tls.sh`)

The harness does not retype the pattern. It takes the 3 header-check lines
and the `if … grep -q 'startup refused'` condition from
`git show <rev>:deploy/smoke/web-tls-modes.sh`. It asserts it found 3 + 1
lines, then `eval`s each one under the script's own `set -uo pipefail` with
stub `pass`/`fail`. Each line runs in 2 states, 3000 runs each, with the
decisive line first and padding after it:

- healthy: the positive is present or the negative is absent, so PASS is expected.
- broken: the positive is removed or HSTS is present, so FAIL is expected.

| rev | pad | HSTS L44 healthy→notPASS | CSP L45 healthy→notPASS | HSTS-neg L56 broken→notFAIL (false PASS) | refusal L18 healthy→notPASS | total wrong |
| --- | --- | --- | --- | --- | --- | --- |
| master 6765249 (control) | 70 000 | 442 | 217 | **535** | 289 | 1483 |
| PR 47f4380 | 70 000 | 0 | 0 | 0 | 0 | 0 |
| master 6765249 | 1 000 | 0 | 0 | 0 | 0 | 0 |
| PR 47f4380 | 1 000 | 0 | 0 | 0 | 0 | 0 |

The master control shows the harness can fail, including the false PASS on
the negative HSTS check. At about 1 KB the rate on master was 0 in 3000 runs
here (the implementer's probe saw 1 on L18), which is consistent with the
card ("low on real-size blocks").
Transcripts: `harness-*.txt`.

## AC2b — real image, independent mutants (`real-image.sh`)

The image was built from a `git archive` of the head and tagged
`pm-qa-de89-web:local`. The operator's image was not touched. Port 18555.
The smoke is the head's script (sha256
`4cc5f89488bebe9a300b0abc0c6e1ed485aabb4a609071375ff5ee3519bc1135`).
The mutants differ from the implementer's:

- control: exit 0, 10 PASS, 0 FAIL.
- `qa-mut-hsts60`: `tls-internal.caddy` sends a different HSTS value
  (`header Strict-Transport-Security "max-age=60"`). Result: exit 1,
  `FAIL internal mode: HSTS sent`. The negative check catches any HSTS, not
  only the operator value.
- `qa-mut-csp-renamed`: the generated CSP header is renamed `X-CSP-Disabled`.
  Result: exit 1, `FAIL operator mode: CSP missing`.

No image and no `pm-tlscheck` container was left behind. The host LAN address
is replaced by `<host-ip>` in the transcripts.

## Handoff claims re-checked

- CI run 53135913627: headSha = 47f4380, event `pull_request`, conclusion
  `success`, 11/11 jobs success. `web-tls-modes.sh` is not run by any workflow
  (`grep -rn web-tls-modes .github/` returns nothing), as the card states.
- `gitleaks detect -c .gitleaks.toml --log-opts=origin/master..origin/pr270`:
  no leaks found.
- The implementer's transcripts in `tests/evidence/t_de894940/runs/` match the
  handoff counts.

Minor point, not blocking: the implementer's `pipefail-probe.sh` retypes the
old and new lines instead of extracting them from the script. The real-image
runs (theirs and these) cover the script itself, and `line-harness-tls.sh`
covers the extraction gap.

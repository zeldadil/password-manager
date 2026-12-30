# Evidence — t_c02b7770 (QA-002e performance budgets)

Spec: `tests/e2e/web/performance.spec.ts`, probe: `tests/e2e/web/support/perf.ts`, budget
definitions and margins: `tests/e2e/web/README.md` → "Performance budgets".

## CI runs used for the dispersion

| PR | run | e2e job | head | what it ran |
|---|---|---|---|---|
| #228 (draft, DO NOT MERGE) | 52805581526 | 163454060952 | 58f4e01 | listAll spike, 15 samples; search start = Resource Timing (WebKit search control failed: 19 ms measured for a 150 ms injected delay, which led to the `fetch()`-call start) |
| #228 | 52808302679 | 163463446842 | 6da5c63 | same, search start = `fetch()` call. Chromium search outlier 223.7 ms (one sample in 15), so every-sample 100 ms failed |
| #228 | 52810909263 | 163472334240 | 0943c3f | + `responseMs` recorded. e2e green on 3 engines |
| #228 | 52814504648 | 163484539495 | bf05f9f | + median-of-5 assertion. e2e green on 3 engines |
| #227 (the PR) | 52805575187 | 163454000652 | b4b85a5 | 5 samples, master without the spike: vault load + its control red (20 of 100 rows, `t_fc019d5c`); WebKit search control red (same Resource Timing issue) |
| #227 | 52808300095 | 163463414669 | f5c1314 | vault load + control red on 3 engines (`t_fc019d5c`); search + search control green |
| #227 | 52810898596 | 163472264435 | fb83c60 | same |
| #227 | 52814501466 | 163484542697 | 0181500 | same, with the median assertion |
| #227 | 52825124668 | 163520606603 | b0173f5 | updated on master `9399399` (includes `t_fc019d5c`, no spike): the 4 tests green on the 3 engines. Vault load of 100 rows, worst sample: Chromium 179.6, Firefox 167, WebKit 203 ms. Search median: 16.5 / 14 / 18 ms, 1 request per burst. Debounce window max (recorded, option A): 314.3 / 325 / 310 ms. Log sha256 `5d5e741b8d8ffaca26c7acdda52a44683c96db5a2bc6360e55a5901c2191440c` |

The last row is the run on master after `t_fc019d5c`. It is not part of `dispersion.txt`, which keeps the
8 runs above; its figures are read from the `QA-PERF` lines of that job log.

The job logs come from `gh api repos/zeldadil/password-manager/actions/jobs/<job>/logs`. Their
sha256 digests are listed at the top of `dispersion.txt`. That file is generated from those logs
(and from the two local runs) by `regen-dispersion.sh` using `perf-stats.mjs`. Do not edit it
by hand.

## Local runs (qa host; WebKit cannot launch on it)

- `run-local-disp.txt`: draft-#228 branch (listAll spike, 15 samples), `--repeat-each=3`,
  web-chromium + web-firefox, 12/12 passed.
- `run-local-search.txt`: the spec as proposed, search only, `--repeat-each=4`, 8/8 passed.

Both logs are committed next to this file (synthetic data only: run-unique names, no secret
is printed). Their digests are also in `dispersion.txt`.

## Reproduce

```sh
mkdir -p /tmp/qa-perf && cd /tmp/qa-perf
for pair in 228-run1:163454060952 228-run2:163463446842 228-run3:163472334240 228-run4:163484539495 \
            227-run1:163454000652 227-run2:163463414669 227-run3:163472264435 227-run4:163484542697; do
  gh api "repos/zeldadil/password-manager/actions/jobs/${pair#*:}/logs" > "ci-${pair%%:*}.log"
done
cd - && cp tests/evidence/t_c02b7770/run-local-*.txt /tmp/qa-perf/
bash tests/evidence/t_c02b7770/regen-dispersion.sh /tmp/qa-perf
git diff --exit-code tests/evidence/t_c02b7770/dispersion.txt   # identical while GitHub serves the same logs
```

GitHub keeps job logs for 90 days. After that, the digests in `dispersion.txt` remain the
reference.

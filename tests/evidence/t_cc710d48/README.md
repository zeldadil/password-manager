# Evidence — t_cc710d48: native `argon2` moved to devDependencies (packages/crypto)

Card: `t_cc710d48` (architect decision on `t_b8b5bb66`, option (a); condition of the qa pass on `t_5702439c`,
PR #296). Run on the agent host, 2027-01-02, pnpm 9.12.0, Node 22.23.4, Docker compose. Branch commit under test:
`2beabf0`; control: `origin/master` = `2a31783`. Outputs are committed as `.txt` (`.gitignore` excludes `*.log`);
host paths are replaced with `<repo>` / `<home>`.

## What changed

- `packages/crypto/package.json`: `argon2` (`^0.45.1`) moves from `dependencies` to `devDependencies`.
  `argon2-browser` (the shipped client KDF) stays in `dependencies`.
- `pnpm-lock.yaml`: the `packages/crypto` importer lists `argon2` under `devDependencies` (3 lines moved, same
  version 0.45.1, no other change). `pnpm install --frozen-lockfile` passes on the updated lockfile.
- `packages/crypto/tests/server-barrel-surface.test.ts`: new case "native argon2 is a devDependency only": `argon2`
  must not appear in `dependencies` / `optionalDependencies` / `peerDependencies`, must be in `devDependencies`, and
  `argon2-browser` must stay in `dependencies`.
- `apps/services/api/Dockerfile`: comment only (the `deps` stage no longer fetches or compiles `argon2`).

ADR-013 §5: `argon2` stays in the root `pnpm.onlyBuiltDependencies`, because the development install (the
conformance suite's `tests/helpers/native-argon2id-reference.ts`) still installs and builds it; only the production
install (`pnpm install --prod`, the API image) no longer pulls it.

## AC1 — devDependency, lockfile, tests

| Check | File | Result |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` on the updated lockfile | `pnpm-install-frozen-log.txt` | exit 0; `pnpm-lock.yaml` unchanged afterwards |
| crypto unit suite (incl. the new guard) | `crypto-unit-log.txt` | 6 files, 166/166 passed |
| crypto typecheck | `crypto-typecheck-log.txt` | exit 0 |
| api unit suite | `api-unit-log.txt` | 59 files, 1450/1450 passed |
| allow-list frozen (ADR-013 §5) | `install-script-allowlist-log.txt` | PASS, list unchanged |
| allow-list `--installed` (dev install) | `install-script-allowlist-installed-log.txt` | `argon2@0.45.1 [install] → ALLOWED (runs)` |
| guard mutant: `argon2` put back in `dependencies` | `mutant-deps-output.txt` (script `mutant-deps.sh`) | new case FAILS; restored control 17/17 |

CI on the PR is the authoritative "CI stays green" proof (run linked on the card).

## AC2 — API production image without `argon2`

Script: `image-run.sh <commit> <abs-out-dir> <IP>`. It works on `git archive` exports (network 172.31.254.0/29,
image tags `pm-tcc710-*`, port 18443), so the operator stack on the host is never touched.

| Check | File | Result |
| --- | --- | --- |
| `docker compose build api` (branch) + search of `/app` | `data/image-branch.txt` | build exit 0; **0 hits**: no `argon2` entry in `/app/node_modules`, no `argon2.node` / `*argon2*.node`, no `*argon2*` path other than `argon2-browser` |
| same build and search on `origin/master` (control) | `data/image-base.txt` | 21 hits (`.pnpm/argon2@0.45.1`, `packages/crypto/node_modules/argon2`, 10 prebuilt `argon2.*.node`, libargon2 sources) — the search does find the binding when it ships |
| verdict | `data/image-verdict.txt` | PASS / PASS |
| `deploy/smoke/compose-smoke.sh` on the branch export | `data/compose-smoke.txt` | 0 failures; api healthy, migrations 7/7, phase 2 refusal OK |
| register / login / unlock (`auth-smoke-client.mts`) | `data/auth-smoke.txt` | api `healthy`; register 201, prelogin 200 (registered parameters), unlock 200 + vault key unwraps, `/auth/status` 200, wrong-password unlock 401 |

Image size: 423,450,762 B (master) → 420,837,055 B (branch).

Note: the first smoke attempt used 172.31.253.0/29, which another stack on the host holds (`pm-docs_pm`); compose
refused to create the network before any container started. The script was switched to 172.31.254.0/29 and the
whole run repeated; the committed outputs are from that run.

## AC3 — argon2id conformance suite

`argon2id-conformance.test.ts` runs against the native binding installed as a devDependency: 17/17 passed
(`argon2id-conformance-verbose-log.txt`, including the RFC 9106 vector and both SEC-001 vectors through
`nativeArgon2idRaw`). It also runs in the CI `unit` job of the PR.

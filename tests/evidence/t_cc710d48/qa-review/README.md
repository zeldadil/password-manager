# QA review — t_cc710d48 / PR #312 (native `argon2` → devDependencies)

Independent qa review (run 2807, profile `qa`), 2027-01-02. Tree under test: `83618fa`, a local merge of current
`origin/master` `d2bf0a4` with the PR head `b14b3c1` (clean merge, no conflict). Host: Node 22.23.5, pnpm 9.12.0,
Docker compose. The host LAN address is replaced with `<host-ip>`.

| File | What it shows |
| --- | --- |
| `unit-mutants.sh` / `unit-mutants-out.txt` | AC1 + AC3 on the merged tree: frozen install, crypto suite, typecheck, 6 mutants of the new guard, lockfile-drift probe, conformance suite, `onlyBuiltDependencies` |
| `image-smoke.sh` | AC2 harness: `git archive` export, network 172.31.252.0/29, tags/projects `pm-qa312-*`, port 18543; the operator stack is not touched |
| `image-probe.txt` | `docker compose build api` of the merged tree + search of the image, and the same search on the operator's pre-PR image as control |
| `compose-smoke.txt` | `deploy/smoke/compose-smoke.sh` on the export: 0 failures |
| `auth-smoke.txt` | register / prelogin / unlock / status / wrong-password on a fresh stack of the same tree (PR's `auth-smoke-client.mts`, read before use) |

## Results

- **AC1.** `argon2` is only in `devDependencies`. The lockfile moves only the importer entry (same 0.45.1).
  `pnpm install --frozen-lockfile`: exit 0, lockfile unchanged, clean `git status`. crypto 166/166, `tsc` exit 0.
  Guard mutants: 6/6 killed by the new case, each on its own assertion: M1 back in deps, M2 optionalDependencies,
  M3 peerDependencies, M4 the pre-PR state, M5 gone from devDeps, M6 `argon2-browser` dropped. Drift probe: the PR's
  `package.json` with master's lockfile makes the frozen install fail (`ERR_PNPM_OUTDATED_LOCKFILE`, exit 1), so CI
  `install-lockfile` catches a stale lockfile. CI run 53321140198 on `b14b3c1`: 13/13 checks green (re-read via `gh`).
- **AC2.** Image `sha256:b8ca3de9…` (420,835,816 B): 0 hits. Nothing named `argon2` / `argon2.node` / `argon2@*`
  under `/app/node_modules`, no `*argon2*` path anywhere in the image FS apart from `argon2-browser`, and the only
  `.node` addons are better-sqlite3's. `require.resolve('argon2')` gives `MODULE_NOT_FOUND` from `packages/crypto`
  and from the api. Control on the pre-PR image `password-manager-api:local`: 21 hits, including 10 prebuilt
  `argon2*.node` files, and `require.resolve` from crypto resolves. So the search does find the binding when it
  ships. compose-smoke: 0 failures (health, 7/7 migrations, file modes, CSP, non-root, JWT_SECRET refusal). Auth
  smoke: api `healthy`, register 201, prelogin 200, unlock 200 with tokens, the vault key unwraps, status 200,
  wrong password 401. The api log has 0 argon2 lines and 0 error-level lines.
  Note: compose-smoke rebuilds the images (`PM_SMOKE_BUILD=1`), so the auth-smoke container ran image
  `sha256:947dce9b…`, a rebuild of the same tree, not the probed id. The harness therefore also checked
  `require.resolve('argon2')` inside that running container: `MODULE_NOT_FOUND`.
- **AC3.** `argon2id-conformance.test.ts`: 17/17 locally (verbose) and in the CI `unit` job of run 53321140198
  (`✓ tests/argon2id-conformance.test.ts (17 tests)`). Root `pnpm.onlyBuiltDependencies` = `["argon2",
  "better-sqlite3","esbuild"]`. The PR's evidence README says in one sentence why argon2 stays there (ADR-013 §5).

## Not covered / follow-ups

- The stale text of the ADR-013 §2.3 exception (argon2 "reaches apps/web's production tree", "server-side code")
  goes to architect as a triage card. This is a doc fix only, with no code impact.
- argon2 0.45.1 is deprecated upstream in favour of 0.45.2. It is dev-only now, so this is noted and not a
  condition here.

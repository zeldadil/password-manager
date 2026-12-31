# Evidence — t_8a10e1af: install-script allow-list (ADR-013 §5)

Card: `t_8a10e1af`. Decision: ADR-013 §5 (revision 2). Run on the agent host, 2026-12-31, pnpm 9.12.0,
Node 22.23.5. All outputs are committed as `.txt` (the repository `.gitignore` excludes `*.log`). Host paths are
replaced with `<repo>` and `<home>`.

## What changed

- Root `package.json`: `pnpm.onlyBuiltDependencies = ["argon2", "better-sqlite3", "esbuild"]`. pnpm 9.12 then runs
  the `preinstall` / `install` / `postinstall` scripts of these packages only.
- `scripts/qa/install-script-allowlist.mjs`: the checker. The default mode freezes the exact list (`ALLOWED_BUILDS`)
  and refuses bypasses (`onlyBuiltDependenciesFile`, `neverBuiltDependencies`, build-script keys in `.npmrc`, a
  `packageManager` that no longer reads the field). `--installed` lists the installed packages with a hook, says
  which ones run or are skipped, and fails on a stale entry. `--pr-review=<base package.json>` fails when the list
  differs from the base branch and the PR has neither the label nor the body mention `ADR-013 §5 review`.
- `scripts/qa/install-script-allowlist.selftest.mjs`: 37 cases, including a real pnpm run (see AC2).
- CI: the `install-lockfile` job (required) runs the checker with `--installed` and the self-test.
  The new workflow `install-script-allowlist-review` runs `--pr-review` on every PR event, including
  `labeled` / `unlabeled` / `edited`.

## AC1 — install, native tests and build stay green

Fresh `node_modules`, empty store, side-effects cache off, so every allowed hook really ran. The run script is
`run-evidence.sh` in this folder.

| Step | File | Result |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | `data/01-pnpm-install.txt` | exit 0; the 5 hooks ran: esbuild ×3 postinstall, argon2 install, better-sqlite3 install (compiled) |
| lockfile unchanged | `data/02-lockfile-unchanged.txt` | `git status --porcelain pnpm-lock.yaml` is empty |
| checker `--installed` | `data/03-allowlist-installed.txt` | 5 packages with hooks, all ALLOWED; exit 0 |
| native artefacts | `data/05-native-artifacts.txt` | `better_sqlite3.node` built; argon2 uses its bundled `prebuilds/` (node-gyp-build) |
| `pnpm typecheck` | `data/06-typecheck.txt` | exit 0 (api, web, crypto) |
| api `test:unit` | `data/07-api-unit.txt` | 51 files, 1285 tests passed (better-sqlite3 + argon2 native) |
| api `test:integration` | `data/08-api-integration.txt` | 51 files, 1285 tests passed |
| crypto `test:unit` | `data/09-crypto-unit.txt` | 5 files, 150 tests passed (native argon2) |
| `pnpm build` | `data/10-build.txt` | exit 0 (api openapi + tsc, web vite build, crypto) |

## AC2 — a package outside the list no longer runs its script

`data/04-selftest.txt`, cases P0–P2. The self-test builds two synthetic local tarballs and installs them with the
real pnpm, offline, in a temp project that uses the root `packageManager`:

- `pm-hook-probe` has `preinstall`, `install` and `postinstall`;
- a fake `esbuild` has a `postinstall` (an allow-listed name).

Each hook writes a marker file.

- P0 control, no list: all 4 markers. The probe is live.
- P1 with the root list: only `esbuild.postinstall`. None of the 3 `pm-hook-probe` hooks ran, the package is still
  installed, and pnpm prints `The following dependencies have build scripts that were ignored: pm-hook-probe`.
- P2 with `pm-hook-probe` added to the list: its 3 markers appear.

## AC3 — the list cannot change without review

Both options of the card are implemented.

- A frozen test: `ALLOWED_BUILDS` in the checker must equal the root list (selftest F0–F9, CI `install-lockfile`).
- A PR check: `install-script-allowlist-review` (selftest R0–R6e). R6d and R6e run the CLI on a changed list with
  the mark only in `$PR_BODY`, then only in `$PR_LABELS`, and expect exit 0 and `PASS review`. They pin the env
  wiring of the CLI, not only the pure `checkReview` function.

`data/11-mutants.txt` runs both against the real files:

| Mutant | Expected | Observed |
| --- | --- | --- |
| M0 control | pass; review fails vs `origin/master` without the mark (this PR adds the list) | as expected |
| M1 `core-js` added to `package.json` only | frozen exit 1, selftest F0 fails | as expected |
| M2 `pnpm` field removed | frozen exit 1; real pnpm: `pm-hook-probe` hooks run (P1c fails) | as expected |
| M3 list and `ALLOWED_BUILDS` both grow | frozen passes; review exit 1 without mark, exit 0 with the label | as expected |
| M4 CLI ignores `$PR_BODY` (`process.env.PR_BODY \|\| ''` → `''`) | selftest exit 1, R6d fails | as expected |
| M5 CLI ignores `$PR_LABELS` (`labels` → `[]`) | selftest exit 1, R6e fails | as expected |

The files are restored after the run (`restored OK`).

## Notes

- `install-script-allowlist-review` is a new check. It blocks merges only after architect adds it to branch
  protection. The frozen check already runs in the required `install-lockfile` job.
- This PR itself changes the list (none → 3 names), so its body carries `ADR-013 §5 review`.
- A newer global pnpm (12.4.1 on the host) ignores the package.json `pnpm` field. It warns
  "The pnpm field in package.json is no longer read". In the repository it switches to `packageManager`
  pnpm 9.12.0, so the field applies. The checker fails if `packageManager` moves past pnpm 10, so the list has to
  move along with any pnpm upgrade.
- The web image (`deploy/web/Dockerfile`) installs with `--ignore-scripts`. The api image installs from the root
  `package.json`, so the allow-list applies there too.

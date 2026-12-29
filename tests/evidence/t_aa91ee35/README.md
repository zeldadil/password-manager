# Evidence — t_aa91ee35 (DEP-1): cross-spawn advisories cleared

## Change

`pnpm-lock.yaml` only: `cross-spawn` 7.0.6 → **7.1.2**, obtained with
`pnpm update -r --depth 100 cross-spawn` (pnpm 9.12.0).

No `package.json` change and **no `pnpm.overrides`** were needed:

| Package | Declared range on its parent | Latest published (2026-12-29) |
|---|---|---|
| `argon2` (packages/crypto) | `^0.45.1` | 0.45.3 — still depends on `cross-env ^10.1.0` |
| `cross-env` (argon2) | `^10.1.0` | 10.1.0 — depends on `cross-spawn ^7.0.6` |
| `cross-spawn` (cross-env, eslint, foreground-child) | `^7.0.6` | 7.1.2 (7.x line) |

Bumping argon2 or cross-env would not have changed anything (no newer release
pins a newer cross-spawn), but `^7.0.6` already admits the patched 7.1.x line,
so the vulnerable 7.0.6 was only a stale lockfile resolution. Refreshing the
resolution is the smallest fix; an override is therefore unnecessary (it would
only be required if some parent capped the range below 7.1.1). All four
`cross-spawn` usages in the lockfile (cross-env, eslint, foreground-child)
now resolve to the single 7.1.2 entry.

## pnpm audit --prod --json

| File | info | low | moderate | high | critical | cross-spawn advisories |
|---|---|---|---|---|---|---|
| `audit-before.json` (master 3e7ef63) | 0 | 5 | 8 | 3 | 1 | 3 (GHSA-ghv9-86vm-4v8m critical, GHSA-m6qr-m48x-3xhh high, GHSA-w3gc-668g-rf8f high) |
| `audit-after.json` (this branch) | 0 | 5 | 8 | 1 | 0 | 0 |

high+critical: **4 → 1**. The remaining high is `react-router@6.30.6`
(GHSA-x8j4-g9rr-8j87), out of scope here and handled by DEP-2; the
dependency-audit job will stay red until DEP-2 lands too.
`audit-after-text.txt` is the plain `pnpm audit --prod --audit-level high`
output after the change (no cross-spawn entry).

## Suites run locally on this branch (Node 22.23.4, pnpm 9.12.0)

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` | OK |
| `pnpm typecheck` | exit 0 |
| `pnpm test:unit` | exit 0 — api 617/617, web 368/368 |
| `pnpm test:integration` | exit 0 — api 617/617, web 43/43, web-integration 18/18 |
| `pnpm --filter @password-manager/crypto test` (argon2 consumer) | exit 0 — 53/53 |
| `pnpm build` | exit 0 |
| `pnpm lint` | exit 0 |

Not run locally: `test:e2e` (Playwright) — left to CI.

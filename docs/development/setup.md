# Development setup

A step-by-step guide that takes you from a fresh clone to a running API and Web UI,
with a database, and with the tests passing.

- **Verified against:** every command in this guide was run from a fresh clone, on
  Ubuntu 24.04 (Linux 6.8) with Node.js 22 and pnpm 9.12.0. Where a command printed
  something, the output is quoted. The table gives the latest verification of each
  section: the `master` commit it ran against, and the date.

  | Section | Latest verification | What was run |
  |---|---|---|
  | §1 Prerequisites, §2 Clone and install | `c587a89`, 2026-12-29 | System-wide Node 22.23.4 in `/usr/bin`, non-root user, `PATH=/usr/bin:/bin`, empty `HOME`, cold pnpm store: `corepack enable` and `npm install -g pnpm@9.12.0` fail with `EACCES`; each of the three rootless pnpm routes gives pnpm 9.12.0 and a working `pnpm install` (better-sqlite3 compiled by node-gyp); the same install with no C++ compiler fails. The first-call prompts of routes 1 and 3, and their non-interactive forms, were captured on a real terminal (pseudo-terminal) on 2026-12-29. The nvm route (`nvm use`): `b8e2c3d`, 2026-12-29. |
  | §3 Environment variables | `dd7ec14`, 2026-10-10 | Table and `.env.local` loading. Later checks: the `JWT_SECRET` startup refusal at `fd9ccb9`, 2026-12-31 (API image built from that commit, `docker run` with `NODE_ENV=production`), and the `PRELOGIN_FAKE_KEY` row and pitfalls at `8433f69`, 2026-12-29. The `TRUST_PROXY` row and pitfalls at `af4e63c`, 2026-12-30, and the `/0` refusal at `cc354be`, 2026-12-30: every refused value in the pitfalls (exit 1 in `development`, `production`, and `true` in `test`), the production warning when unset or empty, and the per-IP prelogin limit behind a listed proxy (IPv4, IPv4-mapped, and IPv6 /64). The production logger (`t_3dde3705`) at `aa80fa1`, 2027-01-01: the `TRUST_PROXY` warning is a JSON line of level 40 on stdout; the `PRELOGIN_FAKE_KEY` warning is written under `development` and `staging`. The `REGISTRATION_ENABLED` row and pitfall, and the new text of the `TRUST_PROXY` warning, at `aeca150`, 2027-01-01 (see §9.10). |
  | §4 Database, §5 Migrations, §6 Seed data | `c587a89`, 2026-12-29 | `migrate` twice, the table list, `rm dev.db` then `migrate`, `migrate:generate` on an unchanged tree, no `db:seed` script. |
  | §7.1 Everything at once | `b8e2c3d`, 2026-12-29 | `pnpm dev`, API `/health` 200, Web UI `/` 200. |
  | §7.2 One app at a time | `dd7ec14`, 2026-10-10 | `pnpm --filter` dev commands for each app. |
  | §7.3 Vite dev proxy | `9f7aaa4` and `77dab85`, 2027-01-01 | `pnpm dev` at `9f7aaa4` (`PORT=3107`): the browser form at `/register` sent `POST /auth/register` through the proxy, HTTP 201, and the account row was created. Signing in at `/login` sent `POST /auth/prelogin`, HTTP 200. Unlock was not completed in that manual run. At `77dab85`, `npx playwright test tests/e2e/web/vault.spec.ts --project=web-chromium` passed (1 passed): register (with the acknowledgement checkbox) → unlock → vault → lock → unlock, in Chromium, against `vite preview` and its proxy rather than `pnpm dev`. The shared message for a wrong password and an unknown account relies on `tests/integration/web/pm-v1-register-unlock.integration.test.tsx` and `auth-flow.integration.test.tsx` (16 of 16 passed at `9f7aaa4`). Evidence: `tests/evidence/t_e9174224/`. |
  | §7.4 Production mode | `e607256`, 2026-12-29 | API-only production start and the §8 pm-v1 steps with `curl`. |
  | §7.5 Content-Security-Policy | `e5be7ad`, 2026-12-30 | `build`, then `preview` on port 4173: `curl -sI /login` returns 200 with one `Content-Security-Policy` header, equal to `WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts`; `/`, `/register`, `/unlock` and `/vault` carry it too. `pnpm dev` on port 5173: `/login` has no such header. The violation steps quote the QA-002b evidence; they were not re-run in a browser for this guide. |
  | §8 steps 1 to 4 | `b8e2c3d`, 2026-12-29 | health, OpenAPI, pm-v1 prelogin, register, unlock, folders. |
  | §8 step 5 (Web UI) | `9f7aaa4` and `77dab85`, 2027-01-01 | Same runs as §7.3: manual register in the browser (201) and sign-in up to prelogin (200) at `9f7aaa4`; `tests/e2e/web/vault.spec.ts` (register → unlock → vault) passed in Chromium at `77dab85`. Form fields and messages read in `RegisterPage.tsx` and `MasterPasswordForm.tsx` at `77dab85`. |
  | §8 step 6 (tests) | `dd7ec14`, 2026-10-10 | The test counts quoted in step 6 come from that run. |
  | §8 step 7 (E2E) | `77dab85`, 2027-01-01 | `npx playwright test --project=chromium` (10 passed) and `npx playwright test tests/e2e/web/vault.spec.ts --project=web-chromium` (1 passed). The full `pnpm test:e2e` (all six projects) was **not** run for this guide. |
  | §8 step 8 (documentation checks) | `77dab85` + this change (t_e9174224), 2027-01-01 | The four `docs-lint` checks, on this version of the guide. |
  | §9 Docker (LAN) | `fd9ccb9`, 2026-12-31 | `.env` from `.env.example` with `openssl rand` secrets, `docker compose up -d --build`, both services healthy, `/health` over HTTPS on the LAN address, root certificate copied and trusted by `curl --cacert`, `down` then `up -d` on the same data and authority, `git pull` + `up -d --build` (no newer commit), every `startup refused` message. Run next to an existing stack, with another project name, port and subnet (§9). Browser steps not run. |
  | §9.9 Logs | `aa80fa1`, 2027-01-01 | API image built from that commit, run with `docker run` and `NODE_ENV=production`: three error lines of level 40, `route` a pattern, nothing from the `Authorization` header, the query string or the body; `LogConfig` `json-file` with no options, then with `max-size` and `max-file`; `docker compose config` with the override. `tsx src/index.ts` under `staging` and `development`. Not run: an IV collision through Docker, `daemon.json`, a real rotation. |
  | §9.10 Close registration and the register limit | `aeca150`, 2027-01-01 | Throwaway compose stack through Caddy with `curl`: 201, 409, `false` then `up -d` 403 with unlock still 200, `flase` refused, 429 with `Retry-After`. `tsx src/index.ts` for every accepted and refused spelling and the separate prelogin budget. Not run: the web app's pages, IPv6 clients. |

- **Example values:** all emails, passwords and secrets in this guide are
  **synthetic**. Never put real credentials into examples, `.env` files or issues.

> **Implemented vs. planned.** Some steps in the original setup checklist are not
> needed yet, or do not exist yet. They are marked **Planned** below and are
> collected in [Planned / not yet available](#planned--not-yet-available). Do not
> look for them in the repository.
>
> | Topic | Status on `master` |
> |---|---|
> | Node + pnpm workspace install | Implemented |
> | Environment variables (all optional in development) | Implemented |
> | Database: SQLite file, created by the migration command | Implemented |
> | Database: PostgreSQL via Docker Compose | **Planned**. Development needs no Docker. |
> | Docker deployment on one host, opened from the LAN over HTTPS (`compose.yaml`, ADR-012) | Implemented ([§9](#9-run-the-app-with-docker-lan)) |
> | Migrations (`migrate`) | Implemented, idempotent |
> | Dev seed data command (`db:seed`) | **Planned**. Does not exist. |
> | `pnpm dev`: API (port 3000) + Web UI (port 5173) | Implemented |
> | OpenAPI document (`/openapi.json`) | Implemented |
> | Swagger UI (interactive API docs page) | **Planned**. Not served. |
> | Auth on protocol pm-v1 (`/auth/register`, `/auth/prelogin`, `/auth/unlock`; no master password on the wire) | Implemented in the API ([§8](#8-verification-checklist), step 3) |
> | Registration switch `REGISTRATION_ENABLED` and the per-IP limit on `/auth/register` (card `t_527182b2`) | Implemented ([§9.10](#910-close-registration-and-the-register-limit)) |
> | Web UI talking to the API under `pnpm dev` (Vite dev proxy) | Implemented ([§7.3](#73-web-ui--api-in-local-dev-vite-dev-proxy)) |
> | Browser register and unlock on pm-v1 (Web UI `/register`, `/login`, `/unlock`; task FE-OPB-1, `t_2d3834a5`) | Implemented: prelogin, client derivation, unlock, vault key in memory only ([§7.3](#73-web-ui--api-in-local-dev-vite-dev-proxy)) |
> | Password change on pm-v1 (`POST /auth/change-password`, Web UI `/settings/change-password`; tasks BE-OPB-6 `t_b3c518e5`, FE-OPB-2 `t_a2cc6e9c`) | Implemented. Not covered by this guide's checks. |
> | Playwright E2E | Implemented: engine-level checks in three browsers, and app-level flows in `tests/e2e/web/` that build the Web UI and drive it against a real API ([§8](#8-verification-checklist), step 7) |
> | Web UI Content-Security-Policy (SEC-001 Vector 3) | Decided. Sent by the production reverse proxy and by `vite preview` (card `t_8e08359a`). Never from `pnpm dev` ([§7.5](#75-content-security-policy-in-local-runs)) |

---

## 1. Prerequisites

| Tool | Required version | Why / source of truth |
|---|---|---|
| **Node.js** | **22.x** (`>=22 <23`) | `engines.node` in `package.json`, and `.nvmrc` (`22`) |
| **pnpm** | **9.12.0** | `packageManager` in `package.json`. Corepack provisions it. |
| **git** | any recent version | to clone |
| **curl** | any | used in the verification steps |
| Docker / Docker Compose | **not required** for development | the development database is a SQLite file (see [§4](#4-database)). Docker is needed only to run the app as a container stack ([§9](#9-run-the-app-with-docker-lan)). |
| C/C++ build toolchain | **required**: `python3`, `make`, `g++` (Debian/Ubuntu: `sudo apt install build-essential python3`) | The pinned `better-sqlite3` 9.6.0 ships no prebuilt binary for Node 22 (ABI v127): its v9.6.0 release has Node prebuilds only for ABI v108, v115 and v120 (Node 18, 20 and 21), on every platform. A cold `pnpm install` therefore prints `prebuild-install warn install No prebuilt binaries found` and compiles the module with node-gyp. Without a C++ compiler, `pnpm install` fails (see [Troubleshooting](#troubleshooting)). |

### Install Node 22 (example using nvm)

If you already have Node 22, skip this step. With [nvm](https://github.com/nvm-sh/nvm),
run this from the repository root (after cloning, §2). nvm reads `.nvmrc`:

```bash
nvm install      # installs the version in .nvmrc (22)
nvm use          # -> Now using node v22.x.x
node --version   # -> v22.x.x
```

### Enable pnpm through Corepack

Corepack ships with Node and installs the exact pnpm version pinned in
`package.json`:

```bash
corepack enable
pnpm --version   # -> 9.12.0 (run inside the repository)
```

With Node from nvm (above), `corepack enable` works without root, because nvm
installs Node in your home directory. The first `pnpm` call may ask
`? Do you want to continue? [Y/n]` before Corepack downloads pnpm. Answer `Y`
(see route 1 below).

#### pnpm without root on a system-wide Node

If Node is installed system-wide (in `/usr/bin`, from a distribution or NodeSource
package) and you have no root rights, `corepack enable` fails because it writes
into `/usr/bin`:

```text
Internal Error: EACCES: permission denied, symlink '../lib/node_modules/corepack/dist/pnpm.js' -> '/usr/bin/pnpm'
```

Do **not** fall back to `npm install -g pnpm@9.12.0`: it writes into the same
root-owned prefix and fails too (`EACCES: permission denied, mkdir
'/usr/lib/node_modules/pnpm'`). Use one of these routes instead, in this order.
Each one was run as a non-root user with `/usr/bin/node` 22 (see the header).

1. **Corepack, into a directory you own.** The directory must be on your `PATH`:

   ```bash
   mkdir -p ~/.local/bin
   export PATH="$HOME/.local/bin:$PATH"   # add this line to ~/.bashrc or ~/.profile to keep it
   corepack enable --install-directory ~/.local/bin
   pnpm --version   # -> 9.12.0 (run inside the repository)
   ```

   On a terminal, the first `pnpm` call stops and asks before it downloads pnpm.
   Answer `Y`. It then prints the version (the download URL is shortened here):

   ```text
   ! Corepack is about to download https://…/pnpm/-/pnpm-9.12.0.tgz
   ? Do you want to continue? [Y/n] Y
   9.12.0
   ```

   To skip the question (in a script, for example), set
   `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` before the first call. The download then
   happens without a question, and the call prints only `9.12.0`. Without a
   terminal (a CI job, or input from `/dev/null`), Corepack does not ask either.
   It prints the `! Corepack is about to download ...` line and goes on.

2. **npm, with a user prefix.** npm puts the `pnpm` command in `~/.local/bin`,
   which must be on your `PATH` as above:

   ```bash
   npm install -g --prefix ~/.local pnpm@9.12.0
   export PATH="$HOME/.local/bin:$PATH"
   pnpm --version   # -> 9.12.0
   ```

3. **npx, with nothing installed.** Put `npx pnpm@9.12.0` wherever this guide says
   `pnpm`:

   ```bash
   npx pnpm@9.12.0 --version   # -> 9.12.0
   npx pnpm@9.12.0 install
   ```

   On a terminal, the first call stops and asks before it installs pnpm in the
   npm cache. Answer `y`. It then prints the version:

   ```text
   Need to install the following packages:
   pnpm@9.12.0
   Ok to proceed? (y) y
   9.12.0
   ```

   npm may then add an `npm notice` block about a newer npm version. It does not
   affect pnpm, and you can ignore it.

   To skip the question, use `npx --yes pnpm@9.12.0 …`. Without a terminal, npx
   does not ask. It prints
   `npm warn exec The following package was not found and will be installed: pnpm@9.12.0`
   and goes on.

The nvm route avoids the problem entirely.

---

## 2. Clone and install

```bash
git clone https://github.com/zeldadil/password-manager.git
cd password-manager
nvm use            # only if you use nvm
corepack enable    # without root on a system-wide Node: see §1 for the rootless routes
pnpm install
```

This is a **pnpm workspace** (`pnpm-workspace.yaml`). One `pnpm install` at the
repository root installs every package. You do not need extra flags. Workspace
packages:

| Package | Path | What it is |
|---|---|---|
| `@password-manager/api` | `apps/services/api` | Fastify REST API + SQLite (Drizzle ORM) |
| `@password-manager/web` | `apps/web` | React + Vite Web UI |
| `@password-manager/crypto` | `packages/crypto` | Client-side crypto library |
| `@password-manager/shared` | `packages/shared` | Shared TypeScript types and contracts |
| `@password-manager/browser-firefox` | `apps/browser-firefox` | Firefox extension **scaffold only** (manifest, no scripts). The extension is planned. |

`pnpm install` finishes with no errors. On the verification machine, it took about
3 s with a warm pnpm store. A cold store takes longer because it downloads.

---

## 3. Environment variables

**In development you do not need any environment variables.** Every variable has a
default. Skip this section unless you want to override a default.

| Variable | Default | Required? | Description | Synthetic example |
|---|---|---|---|---|
| `PORT` | `3000` | no | API listen port | `3001` |
| `HOST` | `127.0.0.1` | no | API bind interface | `127.0.0.1` |
| `NODE_ENV` | `development` | no | `development` \| `test` \| `production` | `development` |
| `DATABASE_URL` | `./dev.db` | no | SQLite **file path**, relative to `apps/services/api` | `./dev.db` |
| `AUTO_LOCK_TIMEOUT_MS` | `900000` (15 min) | no | Vault auto-lock delay in milliseconds (ADR-008 C §14): an integer from `60000` (1 min) to `3600000` (60 min). The delay runs from the unlock or the last extension (**Extend session**, a refresh); ordinary activity (reading, saving, searching) does not reset it. The same delay is the access-token lifetime and the `expiresIn` returned by unlock and refresh, so the web banner warns in the last 60 seconds of this delay. With `60000` (1 min) the 60-second banner covers the whole session: accepted in V1, it is the operator's explicit choice. Unset or empty: 15 min. Any other value (not an integer, out of range) refuses startup with a message that names the variable. Read once at startup. Not a secret. | `1800000` |
| `JWT_SECRET` | built-in development fallback | **yes when `NODE_ENV=production`** | Signing secret for access tokens | generate one: `openssl rand -hex 32` |
| `PRELOGIN_FAKE_KEY` | random key per process (outside production only) | **yes when `NODE_ENV=production`** | Server secret for the fake parameters that `POST /auth/prelogin` returns for unknown accounts (ADR-008 A §3.1.1). Standard padded base64 of exactly 32 bytes. See the pitfalls below. | generate one: `openssl rand -base64 32` |
| `TRUST_PROXY` | unset: no proxy is trusted and `X-Forwarded-For` is ignored | no (leave it unset in development and when the API is exposed directly) | Reverse proxies in front of the API (ADR-008 C §11): a comma-separated list of their IP addresses or CIDR ranges. When set, `request.ip` is the rightmost `X-Forwarded-For` entry that is not a listed proxy. The per-IP limits on prelogin (20 requests per minute, A §6.3) and on register (20 requests per minute, card `t_527182b2`, §9.10) key on it: an IPv4-mapped address counts as IPv4, a native IPv6 address counts by its /64. Not a secret. See the pitfalls below. | `127.0.0.1,10.0.0.0/8,fd00::/8` |
| `REGISTRATION_ENABLED` | unset: registration is open | no | Account registration, `POST /auth/register` (card `t_527182b2`). Unset, empty or `true`: open. `false`: every registration gets a generic HTTP 403. Any other value refuses startup. Read once at startup. Not a secret. See the pitfalls below and §9.10. | `false` |
| `E2E_BASE_URL` | unset | no | Base URL for Playwright (only for future app-level E2E flows) | `http://localhost:5173` |
| `API_PROXY_TARGET` | unset | no | Read by the **Web UI dev server** (Vite), not by the API. URL the dev proxy forwards `/auth/*` and `/api/v1/*` to. When unset, the proxy uses `http://HOST:PORT`, else `http://127.0.0.1:3000` (§7.3). | `http://127.0.0.1:4000` |

### Important: nothing loads `.env` files automatically

The repository has **no dotenv loader and no `--env-file` flag**. A file named
`.env` or `.env.local` has **no effect** unless you export its variables into your
shell yourself. To use a file, run this from the repository root:

```bash
cp .env.example .env.local          # then edit .env.local, with synthetic values only
set -a; . ./.env.local; set +a      # export every variable defined in the file
```

Run the pnpm commands (§5, §7) **in the same shell**. The exports last only for that
shell session. `.env.local` is git-ignored. Do not commit it.

For a one-off override, put the variable in front of the command instead:

```bash
PORT=3001 pnpm --filter @password-manager/api dev
```

**Verified:** with `.env.local` edited to `PORT=3101` and `DATABASE_URL=./dev-alt.db`
and then exported, `migrate` created `apps/services/api/dev-alt.db`, and the API
answered `/health` on port 3101.

### Pitfalls

- `DATABASE_URL` must be a **plain file path** such as `./dev.db`, **not** a
  `file:` URL. `better-sqlite3` treats `file:./dev.db` as a literal path and fails
  with *"Cannot open database because the directory does not exist"*.
- Relative `DATABASE_URL` paths are resolved from `apps/services/api`, because pnpm
  runs the API scripts in that directory.
- `JWT_SECRET` in production: if it is not set (or empty) when
  `NODE_ENV=production`, the API **refuses to start**. It prints
  `[api] startup refused: JWT_SECRET must be set in production` and exits with
  code 1, like `PRELOGIN_FAKE_KEY` (ADR-012 §6, card `t_44832853`). Outside
  production, the API uses a hard-coded development fallback. That fallback is
  **only** for local development.
- `PRELOGIN_FAKE_KEY` in production: if it is not set (or empty) when
  `NODE_ENV=production`, the API **refuses to start**. It prints
  `[api] startup refused: PRELOGIN_FAKE_KEY must be set in production` and exits
  with code 1. Set it before you start the API.
- `PRELOGIN_FAKE_KEY` format: it must be the **standard, padded** base64 encoding
  of **exactly 32 bytes** (44 characters ending in `=`). `openssl rand -base64 32`
  produces that. A wrong length, a hex string (such as `openssl rand -hex 32`), the
  base64url alphabet (`-`, `_`), missing padding or surrounding whitespace is
  refused **in every environment**, not only in production:
  `[api] startup refused: PRELOGIN_FAKE_KEY must be the standard base64 encoding of exactly 32 bytes`,
  exit code 1. Watch for a trailing newline when you load the value from a file.
- `PRELOGIN_FAKE_KEY` outside production: if it is unset, the API generates a
  random key for that process and logs a warning (the variable name only, never a
  value). The API logger is off only under `NODE_ENV=test`, so the warning is
  written under `development` (or `NODE_ENV` unset) and under any other value
  except `production`, such as `staging`: one JSON line of level 40 on stdout
  (§9.9). Under `test` it is written nowhere. The fake prelogin parameters for
  unknown accounts are then stable while the process runs, but **change on every
  restart**. That is fine for development and tests, not for a deployment.
- `PRELOGIN_FAKE_KEY` handling: treat it like `JWT_SECRET`. Keep it in the
  environment or a secret store, never in the repository and never in logs.
  ADR-008 C §2: there is **no scheduled rotation**. Rotate it only on suspected
  compromise, and record that as a security incident: a rotation changes the
  response for every unknown account.
- `TRUST_PROXY` format: list only IP addresses (`127.0.0.1`, `fd00::1`) or CIDR
  ranges (`10.0.0.0/8`, `fd00::/8`), separated by commas. The value `true`, a hop
  count (`1`, `2`…), a keyword such as `loopback`, a dotted netmask
  (`10.0.0.0/255.0.0.0`), an empty entry (`127.0.0.1,`), a catch-all range with a
  `/0` prefix (`0.0.0.0/0`, `::/0`, even inside a list), and any other value that is
  not an IP address or CIDR range are refused **in every environment**, with exit
  code 1. The message names the problem. Three examples (verified):

  ```text
  [api] startup refused: TRUST_PROXY must not be a hop count ('1'): a client that reaches the API directly could forge its address. List the IP addresses or CIDR ranges of the reverse proxies instead
  [api] startup refused: TRUST_PROXY contains an invalid entry ('loopback'): expected an IP address or a CIDR range (address/prefix)
  [api] startup refused: TRUST_PROXY must not contain a catch-all range ('0.0.0.0/0'): a /0 prefix matches every address, so it would trust X-Forwarded-For from any client, like 'true'. List the IP addresses or CIDR ranges of the reverse proxies instead
  ```

  An empty value (`TRUST_PROXY=`, as in `.env.example`) is the same as unset.
- `TRUST_PROXY` in production: if it is unset or empty when `NODE_ENV=production`,
  the API **still starts**, and writes one warning at startup. Since `t_3dde3705` it
  is a JSON line of level 40 on stdout, written by the production logger (§9.9),
  before the `listening at` banner (verified; `time`, `pid` and `hostname` vary):

  ```text
  {"level":40,"time":1798812412400,"pid":4242,"hostname":"pm-host","msg":"TRUST_PROXY is not set in production: X-Forwarded-For is ignored, so if the API runs behind a reverse proxy every client shares one per-IP rate-limit bucket (prelogin, register)"}
  ```

  Only when the logger is off (an explicit `logger: false` option in a test) does
  the API print the plain-text form, `[api] warning: TRUST_PROXY is not set in
  production: …`, on stderr.

  Behind a proxy, that means all clients share the proxy's 20-per-minute prelogin
  budget, and its 20-per-minute register budget (§9.10). List exactly the proxy
  addresses as the API sees them. The leftmost `X-Forwarded-For` entries are
  written by the client and are never used.
- `REGISTRATION_ENABLED` values: the API trims the value and ignores case. Unset,
  empty (`REGISTRATION_ENABLED=`, as in `.env.example`) or `true` opens
  registration; `false` closes it. Any other value, such as a typo (`flase`) or
  `yes`, `no`, `1`, `0`, `off`, is refused **in every environment**, with exit
  code 1, so that a typo never leaves registration open by mistake. The message
  names the variable, never the value (verified):

  ```text
  [api] startup refused: REGISTRATION_ENABLED must be 'true' or 'false' (or unset, which means 'true')
  ```

  The API reads the value **once, at startup**. A change takes effect only after a
  restart of the API (Docker: §9.10).

---

## 4. Database

### Implemented: SQLite (no Docker)

The V1 development database is a single **SQLite file**. There is no database
server to start, so you do not need `docker compose up`. The migration command in
§5 creates the file. With the default `DATABASE_URL`, the file is:

```text
apps/services/api/dev.db
```

It is git-ignored. To start over with an empty database, stop the API, delete the
file and run the migrations again:

```bash
rm apps/services/api/dev.db
pnpm --filter @password-manager/api migrate
```

### Planned: PostgreSQL via Docker Compose

PostgreSQL is the **production target**. The plan is to switch to it through the
same Drizzle schema during Phase 3 hardening (see `PROJECT_BRIEF.md`, "DB: SQLite
v1 dev → Postgres production-ready"). The repository has **no** `db` service and
no Postgres driver yet. The `compose.yaml` at the root runs the app itself with
SQLite on a volume ([§9](#9-run-the-app-with-docker-lan)); it has no database
service. This section will document the database service when that work lands.

---

## 5. Migrations

```bash
pnpm --filter @password-manager/api migrate
```

Expected output (last line):

```text
[migrate] All migrations applied successfully.
```

- **Idempotent:** you can run it as often as you like. The second run applies
  nothing and prints the same success line. It exits with code 0 both times
  (verified).
- Applied migrations are recorded in the `__drizzle_migrations` table. On current
  `master` there are 5 migrations (`apps/services/api/migrations/`).
- After migrating, the database contains these tables: `users`, `sessions`,
  `refresh_tokens`, `vaults`, `folders`, `resources`, `secrets`, `tags`,
  `resource_tags`, `groups`, `group_members`, `permissions` (plus
  `__drizzle_migrations`).
- `pnpm dev` does **not** run migrations for you. Run `migrate` after every
  `git pull` that changes `apps/services/api/migrations/`.

**Contributors changing the schema:** edit the Drizzle schema, then generate a new
migration with `pnpm --filter @password-manager/api migrate:generate`. On an
unchanged tree this prints `No schema changes, nothing to migrate` (verified).

---

## 6. Seed data

**Planned. There is no dev seed command yet.** `pnpm db:seed` (or similar) does
**not** exist. A freshly migrated database is empty.

To get a user to work with, register a synthetic account through the API (§8,
step 3). That is the supported way to create local data today.

`tests/fixtures/` (`seed.ts`, factories) is **test-only** code. It generates
deterministic synthetic fixtures for the automated test suites (SEC-001 AR-4,
"Synthetic Fixtures Only"). It does not write to `dev.db`, and there is no command
to load it into the development database.

---

## 7. Run the apps

### 7.1 Everything at once

From the repository root:

```bash
pnpm dev
```

This runs the `dev` script of every workspace package in parallel. In watch mode,
both apps reload on file changes. Expected output (abridged):

```text
Scope: 5 of 6 workspace projects
apps/web dev$ vite
apps/services/api dev$ tsx watch src/index.ts
apps/web dev:   VITE v8.x  ready in ~300 ms
apps/web dev:   ➜  Local:   http://localhost:5173/
apps/services/api dev: [api] @password-manager/api v0.1.0 listening at http://127.0.0.1:3000 (development)
```

| App | URL | Port setting |
|---|---|---|
| API | `http://127.0.0.1:3000` | `PORT` / `HOST` |
| Web UI | `http://localhost:5173` | Vite. If 5173 is taken, Vite picks the next free port and prints the URL. |

Stop both with `Ctrl+C`.

### 7.2 One app at a time

```bash
pnpm --filter @password-manager/api dev     # API only, watch mode
pnpm --filter @password-manager/api start   # API only, no watch
pnpm --filter @password-manager/web dev     # Web UI only
```

### 7.3 Web UI ↔ API in local dev (Vite dev proxy)

The Web UI calls the API with relative URLs (`/auth/*`, `/api/v1/*`). Under
`pnpm dev`, the Vite dev server forwards those two path prefixes to the API
(`apps/web/vite.config.ts`, `apps/web/dev-proxy.ts`). Every other path, such as
`/login` or `/vault`, stays with Vite and serves the Web UI.

The proxy target is chosen in this order:

1. `API_PROXY_TARGET`, if set (for example `http://127.0.0.1:4000`).
2. `http://HOST:PORT`, from the same variables the API reads. A wildcard bind
   address (`0.0.0.0`, `::`) is reached through `127.0.0.1`. So
   `PORT=3001 pnpm dev` keeps the API and the proxy on the same port.
3. `http://127.0.0.1:3000`, the API defaults.

Set `API_PROXY_TARGET` only when the API runs somewhere `HOST`/`PORT` in the Vite
shell do not describe, for example when you start the Web UI on its own
(`pnpm --filter @password-manager/web dev`) against an API on another port.

**Browser register and unlock.** The Web UI runs protocol pm-v1 in the browser
(`apps/web/src/auth/pmV1.ts`, task FE-OPB-1, `t_2d3834a5`):

- `/register` derives the keys from the master password and sends the pm-v1
  registration body to `POST /auth/register`. No request carries the master
  password.
- `/login` (and `/unlock` after a lock) calls `POST /auth/prelogin`, derives
  `authProof` locally, calls `POST /auth/unlock` with `{ identifier, authProof }`,
  then unwraps the vault key in the browser. The vault key is a non-extractable
  `CryptoKey` held in memory only: reloading the page or signing out drops it.
- Derivation takes a few seconds. Meanwhile the page shows *"Deriving your
  encryption key… This can take a few seconds."*
- A wrong master password and an unknown account show the same message,
  *"Invalid email or master password."*, so the page does not reveal whether
  an account exists. Other failures have their own message: too many failed
  attempts (with a countdown), too many requests, a network error (with a
  *Retry* button), key derivation unavailable in this browser, or any other
  error (*"Unlock failed. Please try again."*).

So, under `pnpm dev`: open `http://localhost:5173/register` and fill in every
field: **Email** (synthetic), **Username**, **Master password** and **Confirm
master password**. Then tick *"I understand that my master password cannot be
recovered"*. *Create account* stays disabled until all of them are set. After
the account is created, the page goes to `/login` and shows *"Account created.
Sign in to unlock your vault."* Sign in there with the same email and master
password. You cannot use the test-only account from §8 in the browser, because
it has no master password.

Verified (2027-01-01):

- `master` at `9f7aaa4`, `PORT=3107 pnpm dev`: the browser form at `/register`
  with `alice@example.test` sent `POST /auth/register` through the proxy and got
  HTTP 201, and the account row appeared in the database. Signing in at `/login`
  sent `POST /auth/prelogin` (HTTP 200). Unlock was not completed in that manual
  run.
- `master` at `77dab85`: `npx playwright test tests/e2e/web/vault.spec.ts
  --project=web-chromium` passed. It registers through the form (every field and
  the checkbox), unlocks, opens the vault, locks and unlocks again, in Chromium.
  It runs against the production build under `vite preview`, which uses the same
  proxy as `pnpm dev`.
- The shared message for a wrong password and an unknown account is pinned by
  the web integration tests
  `tests/integration/web/pm-v1-register-unlock.integration.test.tsx` and
  `auth-flow.integration.test.tsx` (16 of 16 passed at `9f7aaa4`). The other
  failure messages were read in `apps/web/src/auth/MasterPasswordForm.tsx`, not
  triggered for this guide.

The earlier Vault-page limitation (unbound `fetch`, task `t_76755bb3`) was fixed on
`master` by PR #150. It was not re-checked in a browser for this guide.

### 7.4 Running in production mode (local check only)

```bash
NODE_ENV=production JWT_SECRET="$(openssl rand -hex 32)" \
  PRELOGIN_FAKE_KEY="$(openssl rand -base64 32)" \
  pnpm --filter @password-manager/api start
```

This generates throw-away random secrets for the session: tokens become invalid,
and the fake prelogin parameters for unknown accounts change, when you restart.
Never commit a secret value. Without `PRELOGIN_FAKE_KEY`, this command stops at
once with `[api] startup refused: PRELOGIN_FAKE_KEY must be set in production`
(§3).

Verified (2026-12-29, `master` at `e607256`): the API logs
`listening at http://127.0.0.1:3000 (production)`, the §8 pm-v1 register and unlock
steps work, and on `SIGTERM` it logs `[api] SIGTERM received — closing server`
and shuts down cleanly. Use a strong, randomly generated secret for any real
deployment. Never use the example value above. The deployment and runbook
documentation is not part of this guide.

### 7.5 Content-Security-Policy in local runs

The Web UI has one Content-Security-Policy, fixed in
[SEC-001](../../architecture/adr/SEC-001-threat-model.md#vector-3-hostile-browser-extension--malicious-web-page)
Vector 3. It is sent as an HTTP response header, never as a `<meta>` tag. In
production the reverse proxy sends it (see the
[deployment diagram](../architecture/deployment-diagram.md#content-security-policy-header-on-the-reverse-proxy)).
Read the policy value there or in SEC-001; this guide does not copy it.

Which local server sends it:

| Command | Sends the policy | Why |
|---|---|---|
| `pnpm dev` (Vite **dev** server, §7.1) | **No, by decision** | The dev server injects an inline React Refresh script and inline `<style>` elements. The policy forbids both, so under the policy `pnpm dev` would render nothing. |
| `pnpm --filter @password-manager/web build`, then `pnpm --filter @password-manager/web preview` (`vite preview`, the built bundle that the E2E suite runs) | **Yes** (card `t_8e08359a`) | `preview.headers` in `apps/web/vite.config.ts` sends it on every response, documents included. The value is the constant `WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts`. |

So, to test the policy locally, use **build + preview**, never `pnpm dev`.
`vite preview` listens on `http://localhost:4173` (if that port is taken, Vite
picks the next free one and prints it). Checked on 2026-12-30 at `e5be7ad`:

```bash
pnpm --filter @password-manager/web build
pnpm --filter @password-manager/web preview      # second terminal for the next line
curl -sI http://localhost:4173/login | grep -i content-security-policy
```

The `curl` line prints exactly one `Content-Security-Policy:` line. Its value is
the SEC-001 Vector 3 policy, character for character the value of
`WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts` (this guide does not copy it).
`/`, `/register`, `/unlock` and `/vault` (the SPA fallback) carry the same
header. The same `curl` against `pnpm dev` (`http://localhost:5173/login`)
prints nothing.

The E2E spec `tests/e2e/web/security-csp.spec.ts` runs against this built
bundle and reads the policy from the document responses: every app document
must carry exactly `WEB_CONTENT_SECURITY_POLICY`, so the spec turns red if
`vite preview` stops sending it. Only its positive control adds a header itself
with `page.route` (see
[tests/e2e/web/README.md](../../tests/e2e/web/README.md)). `apps/web/csp.test.ts`
checks that `vite preview` is configured with that constant, and that the dev
server does not send the policy (in its config and in a real HTTP response).

**How to see a violation.** V1 has no report endpoint: a refused script, style or
WebAssembly compile is visible in the browser only.

1. **Console.** Open the developer tools on the preview page. Every refusal is
   logged as a Content-Security-Policy error that names the directive.
2. **`securitypolicyviolation` event.** To get each refusal as an object, paste
   this in the console before you reproduce the problem (it only sees refusals
   that happen after it is added):

   ```js
   document.addEventListener('securitypolicyviolation', (e) =>
     console.log(e.effectiveDirective, e.blockedURI),
   )
   ```

   Under a policy without `'wasm-unsafe-eval'`, Chromium and Firefox report the
   refused Argon2id module as `script-src` with blocked URI `wasm-eval`
   (QA-002b evidence, `tests/evidence/t_ee1e9be0/README.md`).
3. **WebKit / Safari: console only.** WebKit blocks a forbidden WebAssembly
   compile but raises **no** `securitypolicyviolation` event for it. Only the
   console error shows the refusal.

A symptom to recognise: register, unlock or change password shows *"Could not prepare
encryption in this browser. Reload the page and try again."* and the console shows a
refused `wasm-eval`. It means the page got a policy without `'wasm-unsafe-eval'`, which
is not the SEC-001 policy (since `12e421a` the form shows this error and re-enables
itself instead of staying busy).

---

## 8. Verification checklist

With `pnpm dev` running (§7.1), open a **second terminal**. All values are
synthetic.

<!-- markdownlint-disable MD036 -->

**1. API health**

```bash
curl http://127.0.0.1:3000/health
```

Expected: HTTP 200, `{"status":"ok","version":"0.1.0",...}`

**2. OpenAPI document**

```bash
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' http://127.0.0.1:3000/openapi.json
```

Expected: `200 application/json; charset=utf-8`. The API contract is served as
OpenAPI JSON. To browse it, paste it into any OpenAPI viewer. A Swagger UI page is
**planned** and not served by the API.

**3. Register and unlock a synthetic user**

The API is on protocol pm-v1
([ADR-008](../../architecture/adr/ADR-008-auth-protocol-pm-v1.md) A §2 and §3). It
never receives the master password, and it rejects any `masterPassword` or
`password` field with HTTP 400 (`password fields are not accepted (pm-v1)`). A real
unlock has three steps:

1. `POST /auth/prelogin` with `{ identifier }` (email or username). The answer is
   always HTTP 200 with `salt`, `kdfParams` and `verifierSecret`, whether the
   account exists or not (unknown accounts get stable fake values). Rate limit:
   20 requests per minute per client IP, then HTTP 429.
2. The client derives its keys from the master password and those values: NFC,
   Argon2id, HKDF-SHA256, then `authProof` (32 bytes). The implementation is
   `deriveClientKeys()` in `@password-manager/crypto/client`
   (`packages/crypto/src/client-derivation.ts`).
3. `POST /auth/unlock` with `{ identifier, authProof }`, `authProof` in standard
   padded base64. HTTP 200 returns `accessToken`, `refreshToken`,
   `"expiresIn":900`, `"tokenType":"Bearer"`, and the wrapped vault key
   (`vaultKeyEncrypted`, `vaultKeyIv`, `vaultKeyTag`), which the client unwraps
   locally. Every failure (unknown account, wrong proof, locked account) returns
   HTTP 401 `{"error":"Invalid credentials"}`. Five wrong proofs in a row lock the
   account for 15 minutes.

`curl` cannot do step 2: an `authProof` cannot be derived by hand. The full
client flow (prelogin, derive, unlock, local unwrap) is `clientUnlock()` in
[`apps/services/api/tests/helpers/pm-v1-register.ts`](../../apps/services/api/tests/helpers/pm-v1-register.ts),
and `derivedAccount()` in the same file builds a real pm-v1 registration body.
They run inside the API test suites. No command-line pm-v1 client exists. The Web
UI runs the same flow in the browser (`apps/web/src/auth/pmV1.ts`, §7.3).

Prelogin works with `curl`:

```bash
curl -X POST http://127.0.0.1:3000/auth/prelogin \
  -H 'content-type: application/json' \
  -d '{"identifier":"alice@example.test"}'
```

Expected: HTTP 200 with `salt` (16 bytes), `kdfParams` (`"algorithm":"argon2id"`)
and `verifierSecret` (32 bytes), all base64.

To get tokens for the `curl` checks below, register a **test-only** account in which
random bytes stand in for every client-derived value. The API test suites do the
same when they only need tokens (`syntheticAccount()` in the helper above). The
server stores these fields as opaque bytes and runs no KDF, so it accepts them.
This account has **no master password**: a real client can never unlock it, and its
wrapped vault key is random bytes. Use it for API checks only.

```bash
# Test-only account: random bytes stand in for the client-derived values
AUTH_PROOF="$(openssl rand -base64 32)"
REGISTER_BODY="$(printf '{"email":"alice@example.test","username":"alice","kdfParams":{"algorithm":"argon2id","memory":65536,"iterations":3,"parallelism":4,"hashLength":32},"salt":"%s","verifierSecret":"%s","authProof":"%s","vaultKeyEncrypted":"%s","vaultKeyIv":"%s","vaultKeyTag":"%s"}' \
  "$(openssl rand -base64 16)" "$(openssl rand -base64 32)" "$AUTH_PROOF" \
  "$(openssl rand -base64 32)" "$(openssl rand -base64 12)" "$(openssl rand -base64 16)")"

curl -X POST http://127.0.0.1:3000/auth/register \
  -H 'content-type: application/json' -d "$REGISTER_BODY"
```

Expected: HTTP 201 with `id`, `email`, `username` and `kdfParams`
(`"algorithm":"argon2id"`). `kdfParams` must equal the server's `KDF_PARAMS`
exactly, and every binary field must decode to its exact size, or you get HTTP 400
naming the field. If you register the same email again, you get HTTP 409
`"A user with this email already exists"`. That is expected when you repeat this
checklist against the same `dev.db`: use another email, or delete `dev.db` and run
`migrate` again.

```bash
curl -X POST http://127.0.0.1:3000/auth/unlock \
  -H 'content-type: application/json' \
  -d "{\"identifier\":\"alice@example.test\",\"authProof\":\"$AUTH_PROOF\"}"
```

Expected: HTTP 200 with `accessToken`, `refreshToken`, `"expiresIn":900`,
`"tokenType":"Bearer"`, `vaultKeyEncrypted`, `vaultKeyIv` and `vaultKeyTag`.
`AUTH_PROOF` exists only in the shell that registered the account: run step 4 in the
same shell.

**4. Call an authenticated endpoint**

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:3000/auth/unlock \
  -H 'content-type: application/json' \
  -d "{\"identifier\":\"alice@example.test\",\"authProof\":\"$AUTH_PROOF\"}" \
  | sed -E 's/.*"accessToken":"([^"]+)".*/\1/')

curl -X POST http://127.0.0.1:3000/api/v1/folders \
  -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Synthetic folder"}'

curl http://127.0.0.1:3000/api/v1/folders -H "authorization: Bearer $TOKEN"
```

Expected: the `POST` returns HTTP 201 with the new folder. The `GET` returns HTTP
200 and lists it. Without the `authorization` header, `/api/v1/folders` returns
HTTP 401.

**5. Web UI**

Open `http://localhost:5173/register` and fill in **Email** (synthetic, for
example `alice@example.test`), **Username**, **Master password** and **Confirm
master password**. Then tick *"I understand that my master password cannot be
recovered"*. *Create account* stays disabled until every field is filled and the
box is ticked. Expected: after a few seconds of key derivation, the page goes to
`/login` and shows *"Account created. Sign in to unlock your vault."* Sign in
there with the same email and master password. Expected: the page shows
*"Deriving your encryption key…"* for a few seconds, then
opens the Vault page ([§7.3](#73-web-ui--api-in-local-dev-vite-dev-proxy)). The
test-only account from step 3 cannot be used in the browser: it has no master
password.

**6. Tests**

Run these in a shell where `pnpm dev` is **not** needed. Stop it first if you like.

```bash
pnpm typecheck     # TypeScript, all packages
pnpm lint          # ESLint + Prettier (web reports a few warnings, 0 errors)
pnpm test          # unit tests (Vitest), all packages
```

On the verification run, all three exited with code 0. `pnpm test` reported
`53 passed` (crypto), `393 passed` (web) and `615 passed` (api).

**Tests must run on Node 22.** `pnpm install` refuses another Node major
(`engine-strict`), but `pnpm test` / `pnpm exec vitest` do not check `engines`: they
use whichever `node` is first on `PATH`. Hermes agent shells put a Node 26 binary
(`~/.hermes/tools/node-26.7.0-linux-x64/bin/node`) first on `PATH`. Under Node 26 about
65 web tests fail with `RequestInit: Expected signal ("AbortSignal {}") to be an
instance of AbortSignal`. That is a toolchain mismatch, not a code bug. The web
Vitest configs therefore run a guard (`apps/web/vitest.node-guard.ts`) that stops
the run before any test, with *"Unsupported Node.js version for the apps/web tests:
found Node 26 ..., expected Node 22.x"*. Vitest prints a *"No test files found,
exiting with code 1"* line just before that error. Ignore it: it is how Vitest 3
reports a failing global setup, and the test files are fine. Fix: check `node --version`, then run
`nvm use` (reads `.nvmrc`), or put a Node 22 binary first, for example
`PATH=/usr/bin:$PATH pnpm test` when `/usr/bin/node` is Node 22.

**7. E2E smoke test (Playwright)**

<!-- markdownlint-enable MD036 -->

Install the browsers once. `--with-deps` also installs the operating-system
libraries the browsers need. On Linux it uses `sudo apt-get`:

```bash
pnpm test:e2e:install
pnpm test:e2e
```

`pnpm test:e2e` runs six Playwright projects (`playwright.config.ts`):

- `chromium`, `firefox`, `webkit`: engine-level checks in `tests/e2e/*.spec.ts`
  (browser smoke test, Argon2id conformance). They need no server.
- `web-chromium`, `web-firefox`, `web-webkit`: the app-level flows in
  `tests/e2e/web/` (register, unlock, vault, folders, tags, lockout, session
  expiry, security, accessibility, visual and performance checks). Playwright
  starts an API on a fresh SQLite file and a production build of the Web UI
  under `vite preview`, then drives the app in the browser. `E2E_BASE_URL`
  points these projects at another Web UI. Details:
  [`tests/e2e/web/README.md`](../../tests/e2e/web/README.md).

On the verification run (`77dab85`), `pnpm test:e2e:install` was **not** run
because it needs `sudo`, and the full `pnpm test:e2e` was **not** run. What ran:
`npx playwright test --project=chromium` (`10 passed`) and
`npx playwright test tests/e2e/web/vault.spec.ts --project=web-chromium`
(`1 passed`). An engine whose system libraries are missing fails as described
below; `--with-deps` installs them.

If you cannot use `sudo`, install only the browsers with
`pnpm exec playwright install chromium` and run one engine:

```bash
pnpm test:e2e --project=chromium   # verified: "10 passed" (77dab85)
```

If the system libraries are missing, an engine fails with *"Host system is missing
dependencies to run browsers"* and a list of the missing libraries (for example,
WebKit needs `libgtk-4.so.1`). Run `pnpm test:e2e:install`, which uses
`--with-deps`, to fix it.

<!-- markdownlint-disable-next-line MD036 -->
**8. Documentation checks (only if you changed a `.md` file)**

The CI job `docs-lint` runs these four checks. None needs `pnpm install`. The
link and hygiene checks never go to the network; the two `npx`-based checks
download their pinned tools on the first run:

```bash
npx --yes markdownlint-cli2@0.14.0                       # Markdown style, config in .markdownlint-cli2.jsonc
node scripts/qa/validate-docs.mjs --checks=links --all-md # relative links and #anchors
node scripts/qa/validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence # synthetic examples only
node scripts/qa/validate-mermaid.mjs                      # every ```mermaid block renders
```

The link check reads every `.md` file tracked by git, except `tests/evidence/`.
Each relative link must point to a file or folder that exists. A `#fragment`
must match a heading of the target file, using GitHub's anchor rules (for
example, `## 7.3 Web UI ↔ API` becomes `#73-web-ui--api`), or an explicit
`<a id="...">`. Links that start with a scheme, such as `https:` or `mailto:`, are
skipped. Expected: `RESULT: PASS` and exit code 0. A broken link prints the file,
the line and the reason, then `RESULT: FAIL` with exit code 1. A new or
untracked file is only checked after `git add`.

The hygiene check applies
[the synthetic-examples policy](../process/synthetic-examples-policy.md) to every
tracked `.md` file, `tests/evidence/` included. It fails on a secret-shaped
string, or on a host or e-mail address that is not on a reserved TLD (`.test`,
`.invalid`, `.example`, `.localhost`) or on its short list of reference sites.
A real false positive goes in `scripts/qa/validate-docs.hygiene-exceptions.json`,
with a reason; the policy page explains when that is acceptable.

The Mermaid check finds every ```` ```mermaid ```` block in the `.md` files
tracked by git, except `tests/evidence/` and `scripts/qa/fixtures/`, and renders
each one to SVG with the real Mermaid engine (mermaid-cli in headless Chromium).
The versions are pinned in the script: mermaid-cli 12.2.0, mermaid 12.4.1 and
puppeteer 25.19.0. The first run downloads them through `npx`, including a
Chromium build (several hundred MB in the npm and puppeteer caches), and takes
about a minute. Expected: `all N mermaid block(s) rendered` and exit code 0. A
diagram that does not parse prints `FAIL <file>:<line>` with the Mermaid parse
error, then exit code 1. GitHub renders diagrams with its own Mermaid version, so
a diagram that passes here can still look different on github.com.

---

## 9. Run the app with Docker (LAN)

**Implemented** ([ADR-012](../../architecture/adr/ADR-012-docker-deployment.md),
`compose.yaml`, card `t_d91d323b`). Use this section to run the whole product on one
host and open it from other machines on your local network. It is not a development
setup: the API runs with `NODE_ENV=production`, and nothing reloads on save. For
development, use §2 to §7.

What `docker compose` starts:

| Service | What it does | Reachable from |
|---|---|---|
| `web` | Caddy 2. It ends TLS, serves the built web app, and forwards `/auth/*`, `/api/v1/*` and `/health` to `api`. Every other path returns the web app (client-side routing). | the host port in `PM_HTTPS_PORT` (default `8443`), from the LAN. **The only published port.** |
| `api` | The API (`tsx src/index.ts`). It runs the migrations, then starts. Data: SQLite file `/data/pm.db` on the named volume `pm_data`. | `web` only, on the private compose network. No host port. |
| `backup` | Encrypted backup and restore of `pm.db` (§9.11). In the compose profile `backup`: `docker compose up` never starts it; `deploy/backup/pm-backup.sh` runs it for one command, then removes it. | Nothing: no network at all. |

HTTPS is required, not optional. The browser exposes WebCrypto (`crypto.subtle`)
only in a secure context: HTTPS, or `localhost`. Over plain HTTP on a LAN address,
account creation and unlock fail (ADR-012, fact 1).

**Verified:** 2026-12-31, `master` at `fd9ccb9` (PR #249), Docker Engine 29.8.0,
Docker Compose v5.5.1, OpenSSL 3.0.13, Ubuntu 24.04. Every command of §9.2 to §9.6 was
run in a fresh clone, the update commands of §9.6 included (with no newer `master` to
update to, see §9.6). The host already ran another stack with the default project
name, port and subnet, so this run used three changes: `-p pm-docs`, port `28543`
instead of `8443`, and a compose override that moved the network to another subnet
(§9.7). Outputs are quoted with the LAN address replaced by `<LAN-IP>`. The browser
steps (opening the page, the certificate warning) were not run for this guide. Only
`curl` and `openssl` were.

### 9.1 Prerequisites

| Tool | Version | Why |
|---|---|---|
| Docker Engine with the Compose v2 plugin (`docker compose`, not `docker-compose`) | verified with Engine 29.8.0 and Compose v5.5.1; no minimum is pinned | builds both images and runs the stack |
| `openssl` | any 1.1 or 3.x | generates the two secrets |
| `git` | any recent version | to clone |
| A free host port | `8443` by default | the only published port (`PM_HTTPS_PORT`) |
| A free subnet | `172.31.250.0/29` | the compose network has a **fixed** subnet: `TRUST_PROXY` must name the `web` container's address (ADR-012 §6). See §9.7 if it is taken. |

You do **not** need Node.js, pnpm or the C/C++ toolchain on the host: the images
build everything inside Docker. Other machines on the LAN need only a browser.
If the host runs a firewall, allow inbound TCP on the port in `PM_HTTPS_PORT`.

### 9.2 Create `.env`

`docker compose` reads `.env` next to `compose.yaml`. The file is git-ignored and
holds secrets: keep it readable by you only, and never commit it. From the
repository root:

```bash
cp .env.example .env
chmod 600 .env
```

Fill the Docker section at the end of the file. The secrets are empty on purpose:
with an empty secret, the API refuses to start.

| Variable | Required | Value |
|---|---|---|
| `PM_SITE_ADDRESS` | **yes** | The address users open: `https://<host LAN IP or name>:<port>`, for example `https://192.0.2.10:8443`. It must start with `https://`. Its port must equal `PM_HTTPS_PORT`. |
| `PM_HTTPS_PORT` | no (default `8443`) | Host port published by `web`. Caddy listens on 443 inside the container. |
| `PRELOGIN_FAKE_KEY` | **yes** | `openssl rand -base64 32`: standard padded base64 of exactly 32 bytes (44 characters). A hex key is refused (§3). |
| `JWT_SECRET` | **yes** | `openssl rand -hex 32`. No format rule. |
| `PM_TLS_CERT`, `PM_TLS_KEY` | no | Empty: Caddy's internal certificate authority (§9.5). Set both or neither. |
| `REGISTRATION_ENABLED` | no (empty: registration open) | Leave it empty for the first start, so that you can create your accounts. Then set it to `false` (§9.10). Only `true`, `false` or empty: any other value stops the API at startup. |
| `PM_BACKUP_RECIPIENT`, `PM_BACKUP_DIR`, `PM_BACKUP_KEEP_DAILY`, `PM_BACKUP_KEEP_WEEKLY` | only for backups | The age public key(s), the archive directory and the retention of the encrypted backups. See §9.11.2. |

The other API variables (`NODE_ENV`, `HOST`, `PORT`, `DATABASE_URL`, `TRUST_PROXY`)
are set by `compose.yaml` itself. `AUTO_LOCK_TIMEOUT_MS` keeps its default unless you
add it to `.env`.

You can edit the file by hand, or write the generated values with `sed`. The secrets
go straight into the file and are never printed:

```bash
sed -i "s#^PRELOGIN_FAKE_KEY=.*#PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)#; s#^JWT_SECRET=.*#JWT_SECRET=$(openssl rand -hex 32)#" .env
sed -i "s#^PM_SITE_ADDRESS=.*#PM_SITE_ADDRESS=https://$(hostname -I | awk '{print $1}'):8443#" .env
```

`hostname -I` exists on Linux only, and prints the host's addresses in no fixed
order. Check that the first one is the LAN address that other machines use
(`ip -4 addr`), or type the address yourself. To check the file without printing a
secret:

```bash
grep -E '^PM_(SITE_ADDRESS|HTTPS_PORT)=' .env
awk -F= '/^PRELOGIN_FAKE_KEY=/{print length(substr($0, index($0,"=")+1))}' .env   # expected: 44
```

**Verified:** `.env` mode `600`, `git check-ignore .env` matched, the key length is
44, and `JWT_SECRET` is 64 characters long. Without `PM_SITE_ADDRESS`, every
`docker compose` command stops before it starts anything:

```text
error while interpolating services.web.environment.PM_SITE_ADDRESS: required variable PM_SITE_ADDRESS is missing a value: set PM_SITE_ADDRESS in .env, for example https://192.0.2.10:8443
```

### 9.3 Start

```bash
docker compose up -d --build
docker compose ps
```

The first run builds both images (the web build runs `vite build`, the API build
compiles `better-sqlite3`). `web` waits until `api` is healthy, so `up` returns once
both containers are started. `web` turns healthy a few seconds later. To see only
the useful columns:

```bash
docker compose ps --format '{{.Service}} {{.Status}} {{.Ports}}'
```

Expected, once both are healthy (output of the verification run, which used port
28543; with the default you see `8443`):

```text
api Up 46 seconds (healthy) 3000/tcp
web Up 41 seconds (healthy) 80/tcp, 2019/tcp, 443/udp, 0.0.0.0:28543->443/tcp, [::]:28543->443/tcp
```

`api` lists `3000/tcp` with no `->`: the port is not published. The API log ends
with these lines (`docker compose logs api`); `127.0.0.1` there is what the API
prints, it listens on all interfaces of its container:

```text
[migrate] All migrations applied successfully.
[api] @password-manager/api v0.1.0 listening at http://127.0.0.1:3000 (production)
```

The `web` log (`docker compose logs web`) names the site and the TLS mode:
`[web] site host <LAN-IP>, TLS mode internal`.

**Verified:** `up -d --build` exit 0, then `api` and `web` healthy. The two
containers ran on images built from this clone. In the API container,
`HostConfig.PortBindings` is empty (`{}`).

### 9.4 Open it from the LAN

Open `PM_SITE_ADDRESS` (for example `https://192.0.2.10:8443`) in a browser on any
machine of the LAN, the host included. The first visit shows a certificate warning
until the browser trusts Caddy's certificate authority (§9.5).

To check from a shell, `-k` skips the certificate check (only for this test):

```bash
curl -k https://192.0.2.10:8443/health
```

Expected: `{"status":"ok","version":"0.1.0","timestamp":"..."}`.

What else to expect:

- **Use the address in `PM_SITE_ADDRESS`, not another name.** The certificate holds
  only that address. With an IP address, `https://127.0.0.1:8443` also works on the
  host (the browser warns about the name). `https://localhost:8443` fails in the TLS
  handshake: `curl` exit code 35, because Caddy has no certificate for the name
  `localhost`.
- **Plain HTTP is never served.** `http://192.0.2.10:8443/` returns HTTP 400 with
  `Client sent an HTTP request to an HTTPS server.`
- **`/openapi.json` is not served to the LAN** (ADR-012 §1). The path falls back to
  the web app page: HTTP 200 with `content-type: text/html`, not the API contract.
- Pages carry the web app's `Content-Security-Policy`, `X-Content-Type-Options:
  nosniff` and `Referrer-Policy: no-referrer` (ADR-012 §3).

**Verified:** `/health` returned `{"status":"ok","version":"0.1.0",...}` through
`-k`; `/` returned `<title>Password Manager</title>`; `/login` returned HTTP 200 with
the three headers above; `/openapi.json` returned 200 `text/html`; plain HTTP
returned 400 with that message; `https://localhost:<port>` gave curl exit 35 and
`https://127.0.0.1:<port>` gave 200.

### 9.5 The certificate: accept the warning, or install Caddy's root

With `PM_TLS_CERT` and `PM_TLS_KEY` empty (the default), Caddy runs its own local
certificate authority (`tls internal`, ADR-012 §2). The authority is created at the
first start and stored on the volume `caddy_data`, so it survives restarts and
`docker compose down`. Measured on this run:

- the **root** certificate, `Caddy Local Authority - <year> ECC Root`, is valid for
  about 10 years (3,600 days);
- the **site** certificate is issued by `Caddy Local Authority - ECC Intermediate`
  for the address in `PM_SITE_ADDRESS` only (here an `IP Address` entry in the
  subject alternative name), and is valid for 12 hours. Caddy renews it by itself.
  Clients that trust the root do not notice.

Two ways to make a browser accept it:

**Option A: accept the warning.** Open the address and accept the warning
("Advanced", then "Proceed" or "Accept the risk"). Each browser profile on each
machine asks once. The page is still a secure context, so the app works (ADR-012,
fact 1: checked in Chromium on 2026-12-31, not re-run for this guide). This is the
accepted choice for a LAN (ADR-012, Consequences).

**Option B: install the root certificate.** No warning afterwards. Copy the root out
of the running `web` container, then check its fingerprint on the host:

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./caddy-root.crt
openssl x509 -in caddy-root.crt -noout -subject -enddate -fingerprint -sha256
```

Copy `caddy-root.crt` to each client machine, and compare the SHA-256 fingerprint
there with the one printed on the host before you install it. A root certificate
lets its holder issue a certificate for **any** site that the client will trust,
so install only one that you copied yourself. The key that signs with it stays in
the `caddy_data` volume, on the host. Then import it as a trusted authority:

- Firefox has its own store: Settings, Privacy & Security, Certificates, View
  Certificates, Authorities, Import, then tick "Trust this CA to identify websites".
- Chrome, Chromium and Edge use the system store. On Debian and Ubuntu:
  `sudo cp caddy-root.crt /usr/local/share/ca-certificates/caddy-root.crt && sudo update-ca-certificates`.
  On Windows and macOS, import it into the trusted root authorities through the
  system certificate manager.

To test the trust without installing anything, point `curl` at the file:

```bash
curl --cacert caddy-root.crt https://192.0.2.10:8443/health
```

**Verified:** `docker compose cp` copied the root; `openssl` printed
`subject=CN = Caddy Local Authority - 2026 ECC Root` and `notAfter=Nov  8 ... 2036 GMT`
(3,600 days after its creation on 2026-12-31). The site certificate was valid from
16:07:52 to 04:07:52 the next day (12 hours).
Without `-k` and without `--cacert`, `curl` failed with exit code 60 (certificate
not trusted); with `--cacert caddy-root.crt` it returned the health JSON. After
`docker compose down` and `up -d`, the same `caddy-root.crt` was still accepted.
**Not verified for this guide:** the browser import steps and
`update-ca-certificates`. They are the standard procedures of those programs and
were not run here.

Points to keep in mind:

- **No HSTS with the internal authority, on purpose** (ADR-012 §3). If `caddy_data`
  is lost (for example after `docker compose down -v`), Caddy creates a new
  authority at the next start. Browsers then show the warning again, and an
  installed root must be replaced with the new one. With HSTS, that warning would
  become an error that users cannot get past.
- **Your own certificate instead.** Mount a certificate and key into the `web`
  container read-only with a compose override, readable by uid 10001, and set
  `PM_TLS_CERT` and `PM_TLS_KEY` to their paths inside the container. Caddy then
  uses them and sends `Strict-Transport-Security: max-age=31536000`. Setting only
  one of the two stops `web` at startup (see §9.8). This mode was not run for this
  guide.

### 9.6 Stop, restart, update

```bash
docker compose down            # stops and removes the containers; keeps the data
docker compose up -d           # starts again on the same data and the same certificate authority
```

**`docker compose down -v` DELETES THE DATA.** It removes the volumes `pm_data` (the
SQLite file: every account and every vault entry) and `caddy_data` (the certificate
authority, see §9.5). There is no undo. Back up first (§9.11).

To update to a newer `master`, pull and rebuild. The data volume is kept, and the
API runs the new migrations when it starts:

```bash
git pull
docker compose up -d --build
```

`--build` does not rebuild the `backup` image (it is in a profile). If you use the backups (§9.11), rebuild it as well:
`docker compose --profile backup build backup`.

**Verified:** after `down`, `docker volume ls` still listed both volumes
(`<project>_pm_data`, `<project>_caddy_data`); `up -d` (no build) brought both
services back to healthy. The update commands were run in the same clone, with no
newer `master` to update to: `git pull` printed `Already up to date.` (exit 0), then
`up -d --build` exited 0 after 30 s. The rebuild produced new image IDs from the same
commit, so both containers were recreated. They were healthy again on the same two
volumes, and `/health` answered. A real update with new migrations was not run.

### 9.7 A second stack on the same host

`compose.yaml` fixes three things that two stacks on one host cannot share: the
project name `password-manager`, the network subnet `172.31.250.0/29`, and the image
tags `password-manager-api:local` and `password-manager-web:local`.

- **Project name and port.** Use `docker compose -p <other-name>` on **every**
  command of the second stack, and another `PM_HTTPS_PORT` in its own `.env`
  (with the same port in its `PM_SITE_ADDRESS`). Without `-p`, the commands act on
  the first stack: `down -v` would delete its data.
- **Subnet.** The second network fails with
  `invalid pool request: Pool overlaps with other one on this address space`. Move
  it with a compose override file. `TRUST_PROXY` must follow the new `web` address:

  ```yaml
  # second-stack.override.yaml (example subnet: pick one that is free on your host)
  services:
    api:
      environment:
        TRUST_PROXY: 172.31.253.2
      networks:
        pm:
          ipv4_address: 172.31.253.3
    web:
      networks:
        pm:
          ipv4_address: 172.31.253.2
  networks:
    pm:
      ipam:
        config: !override
          - subnet: 172.31.253.0/29
  ```

  ```bash
  docker compose -p pm-second -f compose.yaml -f second-stack.override.yaml up -d --build
  ```

- **Image tags.** A build in the second clone moves the shared `:local` tags to its
  own images. Containers that already run keep their image. A later
  `docker compose up -d` (without `--build`) in the first clone uses whatever image
  the tag points to at that moment. Run the first stack with `--build`, or give
  the second stack other image names in its override file.

**Verified:** this is how the §9 run worked next to an existing stack (`-p pm-docs`,
port 28543, the override above). Without the override,
`docker network create --subnet 172.31.250.0/29` printed the `Pool overlaps` error.

### 9.8 Troubleshooting (Docker)

| Symptom | Cause / fix |
|---|---|
| `required variable PM_SITE_ADDRESS is missing a value` | No `.env` next to `compose.yaml`, or the variable is empty (§9.2). |
| `docker compose up` fails with `dependency failed to start: container <project>-api-1 is unhealthy`; `web` is created but not started. `docker compose logs api` shows `[api] startup refused: JWT_SECRET must be set in production` or `[api] startup refused: PRELOGIN_FAKE_KEY must be set in production` | A secret is empty in `.env` (§9.2). `api` retries at most 5 times (`restart: on-failure:5`), then stops. Fill the secret, then `docker compose up -d`. |
| `[api] startup refused: PRELOGIN_FAKE_KEY must be the standard base64 encoding of exactly 32 bytes` | The key is hex, base64url, unpadded or the wrong length. Generate it with `openssl rand -base64 32` (§3). |
| `[api] startup refused: REGISTRATION_ENABLED must be 'true' or 'false' (or unset, which means 'true')` | `REGISTRATION_ENABLED` in `.env` holds another value, often a typo. Set `true`, `false` or nothing, then `docker compose up -d` (§9.10). |
| `POST /auth/register` returns HTTP 403 | `REGISTRATION_ENABLED=false`: registration is closed on purpose. To add an account, open it again for a moment (§9.10). |
| `POST /auth/register` returns HTTP 429 with a `Retry-After` header | More than 20 registration requests in one minute from the same client address. Wait the number of seconds in `Retry-After` (§9.10). |
| `[web] startup refused: PM_SITE_ADDRESS must start with https:// (plain HTTP is never served)` | Fix the scheme in `PM_SITE_ADDRESS`. |
| `[web] startup refused: set both PM_TLS_CERT and PM_TLS_KEY, or neither (Caddy's internal CA)` | Only one of the two is set (§9.5). |
| `invalid pool request: Pool overlaps with other one on this address space` | Another network, often a second stack, uses `172.31.250.0/29` (§9.7). |
| `Bind for 0.0.0.0:8443 failed: port is already allocated` | Another process holds the host port. Set another `PM_HTTPS_PORT`, and the same port in `PM_SITE_ADDRESS`. |
| `curl: (60) SSL certificate problem` | The client does not trust Caddy's authority. Use `--cacert caddy-root.crt`, or install the root (§9.5). |
| `curl: (35)` or a TLS handshake error | The name in the URL is not the one in `PM_SITE_ADDRESS` (for example `localhost`) (§9.4). |
| `Client sent an HTTP request to an HTTPS server.` | The URL starts with `http://`. Use `https://` (§9.4). |
| The browser warns again after the stack was recreated | `caddy_data` was deleted (`down -v`), so Caddy created a new authority. Accept the warning again, or install the new root (§9.5). |

**Verified:** each `startup refused` message above was printed, with exit code 1,
by the images built at `fd9ccb9`, run alone with `docker run` (the API image with
`NODE_ENV=production`, the web image with the bad `PM_SITE_ADDRESS` or TLS
variables). The `dependency failed to start` line and the state of `web` are quoted
from the compose smoke evidence of `t_d91d323b`
([`compose-smoke.local.txt`](../../tests/evidence/t_d91d323b/compose-smoke.local.txt),
phase 2), not re-run for this guide. The `port is already allocated` row is
Docker's standard message and was not reproduced.

### 9.9 Logs

**Implemented** (card `t_3dde3705`, PR #276, `apps/services/api/src/logger.ts`). The
API writes its log to **stdout**. Docker collects it; the API writes no log file.
To read it:

```bash
docker compose logs api                  # add -f to follow, --since 1h to limit
```

Which logger the API uses depends on `NODE_ENV`:

| `NODE_ENV` | API logger |
|---|---|
| `development`, or unset | Fastify default: pino JSON on stdout, level `info`. It includes one line per request and per response, with the URL and the client address. |
| `test` | Off. |
| any other value: `production` (the Docker stack), `staging`… | pino JSON on stdout, level **`warn`**, with redaction (below). |

In the Docker stack (`NODE_ENV=production`), the `api` log holds two kinds of lines:

- **Plain text**, not JSON: `[migrate] All migrations applied successfully.`, the
  `[api] … listening at …` banner, `[api] startup refused: …` (§9.8), and
  `[api] SIGTERM received — closing server` at shutdown.
- **One JSON object per line**, at level 40 (`warn`) or 50 (`error`). Every line has
  `level`, `time` (milliseconds since 1970), `pid`, `hostname` (the container ID)
  and `msg`. The lines written today:

| Line | Level | Fields |
|---|---|---|
| Security event, `"securityEvent":"resource_secret_iv_reuse"`: a resource secret was sent with an IV already used in that vault. The API refuses the write with 409 (ADR-010 §10, SEC-001 Decision 4). | 40 | `reqId`, `operation` (`create` or `update`), `userId`, `vaultId`, `resourceId`. Never the IV, the ciphertext or the tag. |
| One line per error response | 40 for a 4xx, 50 for a 5xx | `statusCode`, `method`, `route`, and `msg`, the error message after redaction of secret-shaped values. `route` is the route **pattern**, for example `/api/v1/resources/:id`: never the URL, so no id and no query string. It is absent when no route matched (a 404 on an unknown path). No stack trace. |
| `TRUST_PROXY is not set in production` warning, at startup (§3) | 40 | `msg` only. Not written by the Docker stack: `compose.yaml` sets `TRUST_PROXY`. |

What the production logger does **not** write: the per-request `info` lines
(`incoming request`, `request completed`, which carry the URL and the client
address), request bodies, `Authorization` and `Cookie` headers, and secrets. As a
second line of defence, the logger replaces these fields with `[REDACTED]` if a
log call ever passes them: `req.headers.authorization`, `req.headers.cookie`,
`req.body`, the same three under `request.`, `headers.authorization`,
`headers.cookie`, `res.headers["set-cookie"]` and `body`.

Example: a refused IV reuse, then its 409 line. The IDs are synthetic; `time` and
`hostname` vary:

```text
{"level":40,"time":1798812487989,"pid":1,"hostname":"0123456789ab","reqId":"req-4","securityEvent":"resource_secret_iv_reuse","operation":"create","userId":"00000000-0000-4000-8000-000000000001","vaultId":"00000000-0000-4000-8000-000000000002","resourceId":"00000000-0000-4000-8000-000000000003","msg":"security event: resource secret IV reuse rejected (ADR-010 §10)"}
{"level":40,"time":1798812487990,"pid":1,"hostname":"0123456789ab","statusCode":409,"method":"POST","route":"/api/v1/resources","msg":"secretIv already used in this vault"}
```

**Alert on an IV collision.** SEC-001 Decision 4 says to log **and alert on** any
nonce collision. The API writes the event; the repository ships no alerting. Watch
for it with a filter on the log, for example from a scheduled job or your log
collector:

```bash
docker compose logs --no-log-prefix api | grep '"securityEvent":"resource_secret_iv_reuse"'
```

Any match is a security event to investigate. To catch security events added
later too, filter on `"securityEvent":` alone.

**Rotation is Docker's job.** The API does not rotate or trim its output.
`compose.yaml` has no `logging:` block, so both containers use the Docker daemon's
default log driver. Out of the box that is `json-file`, which keeps **everything,
with no size limit and no rotation**, unless the daemon sets `log-opts`. To check:

```bash
docker info --format '{{.LoggingDriver}}'
docker inspect --format '{{json .HostConfig.LogConfig}}' "$(docker compose ps -q api)"
```

`{"Type":"json-file","Config":{}}` means no limit. Two ways to set one:

- **For every container of the host:** set `"log-opts": {"max-size": "10m",
  "max-file": "3"}` in `/etc/docker/daemon.json`, then restart the Docker daemon.
  The options apply only to containers created afterwards: run
  `docker compose up -d --force-recreate`.
- **For this stack only:** a compose override file (example values):

  ```yaml
  # logging.override.yaml (example values: pick the sizes that fit your disk)
  services:
    api:
      logging:
        driver: json-file
        options:
          max-size: "10m"
          max-file: "3"
  ```

  ```bash
  docker compose -f compose.yaml -f logging.override.yaml up -d
  ```

  Pass the same `-f` options on every later `docker compose` command of this stack.

The `json-file` log belongs to the container: Docker deletes it with the container,
so `docker compose down`, and an update that recreates the container (§9.6), drop
the log written so far (Docker's documented behaviour; not reproduced for this
guide). Sending the log elsewhere (another log driver, a collector) is the
operator's choice; the repository decides none.

**Verified:** 2027-01-01, `master` at `aa80fa1` (PR #276), Docker Engine 29.8.0 with
no `/etc/docker/daemon.json`. The API image was built from that commit and run
alone with `docker run` (`NODE_ENV=production`, `TRUST_PROXY` set as in
`compose.yaml`, read-only root filesystem), not through `docker compose`. After a
`GET /api/v1/resources/:id` with a `Bearer` header and a query string (401), a `GET`
on an unknown path (404), `GET /health` (200) and a `POST /auth/prelogin` with an
invalid body (400), `docker logs` held the two plain-text lines, then exactly three
JSON lines of level 40: 401 with `route` `/api/v1/resources/:id`, 404 with no
`route`, 400 with `route` `/auth/prelogin`. No line held `Authorization`, `Bearer`,
the query string, the body or an `incoming request` line. `LogConfig` was
`{"Type":"json-file","Config":{}}`; with `--log-opt max-size=10m --log-opt
max-file=3` it listed both options. `docker compose config` with the override above
showed the `logging:` block on `api`. The security-event example comes from the
spawned-server test of `t_3dde3705` (`tests/production-logging.test.ts`, run for
this guide with its lines printed), with the IDs replaced. The `staging` and
`development` rows of the table were checked by running `tsx src/index.ts` with
each value. Not run: a real IV collision through the Docker stack, the
`daemon.json` route, and an actual rotation of a full log file.

### 9.10 Close registration and the register limit

**Implemented** (card `t_527182b2`, PR #279). Until you close it, **anyone who can
reach the address can create an account** (`POST /auth/register`, the web app's
*Create account* page). For an instance that only you use on your LAN, close
registration once your accounts exist.

**Procedure:**

1. Start with `REGISTRATION_ENABLED` empty in `.env`, as in `.env.example`
   (§9.2). Registration is open.
2. Create your accounts in the web app (`https://<LAN-IP>:8443/register`).
3. In `.env`, set:

   ```dotenv
   REGISTRATION_ENABLED=false
   ```

4. Apply it. The API reads the value **only at startup**, and `up -d` recreates
   the `api` container when its environment changed:

   ```bash
   docker compose up -d
   docker compose config | grep REGISTRATION_ENABLED   # -> REGISTRATION_ENABLED: "false"
   ```

From then on, every `POST /auth/register` gets HTTP 403, whatever the body holds.
Existing accounts keep working: the switch gates only `POST /auth/register`
(unlock checked, see *Verified*). To add
an account later, empty the value (or set `true`), run `docker compose up -d`,
create the account, then set `false` again and run `docker compose up -d`.

**Accepted values.** Empty, unset or `true`: open (the default). `false`: closed.
The API trims the value and ignores case (`FALSE` closes too). Any other value
stops the API at startup, so that a typo never leaves registration open by
mistake. `api` then fails its health check, retries at most 5 times and stops. An
already running `web` stays up, with no API behind it:

```text
dependency failed to start: container <project>-api-1 is unhealthy
```

`docker compose logs api` shows the reason (the value itself is never printed):

```text
[api] startup refused: REGISTRATION_ENABLED must be 'true' or 'false' (or unset, which means 'true')
```

Fix the value in `.env`, then run `docker compose up -d` again.

**What a closed registration answers.** A generic 403, the same message as any
other 403 of the API. It gives no reason. The IDs and time vary:

```json
{"header":{"id":"…","status":"error","servertime":"…","action":"CreateRegister","message":"You do not have permission to access this resource.","code":403},"body":{"errors":[{"code":"FORBIDDEN","field":":global","message":"You do not have permission to access this resource."}]}}
```

The check comes first: body validation, the rate limit and the database are never
reached, so a closed registration never answers 400, 409 or 429. The web app keeps
its *Create account* page and link; on a 403 the page shows *Registration failed.
Please try again.* (read in `apps/web/src/pages/RegisterPage.tsx`, not run in a
browser). The `api` log holds one line of level 40 for each refusal (§9.9):

```text
{"level":40,"time":…,"pid":1,"hostname":"…","statusCode":403,"method":"POST","route":"/auth/register","msg":"Registration is disabled"}
```

**The register limit.** While registration is open, the API accepts **20
requests per minute per client IP** on `POST /auth/register`, whatever their
outcome (201, 400 or 409): the count runs before the body is read. The 21st gets
HTTP 429 with a `Retry-After` header: the seconds left until the one-minute window
resets (`60` right after the first request, less later):

```json
{"header":{"id":"…","status":"error","servertime":"…","action":"CreateRegister","message":"Too many requests. Please try again later.","code":429},"body":{"errors":[{"code":"RATE_LIMITED","field":":global","message":"Too many requests. Please try again later."}]}}
```

The web app shows *Registration failed. Please try again.* on a 429 as well (read
in the code, not run). The client IP is computed as for prelogin: `TRUST_PROXY`
(§3; in the Docker stack, `compose.yaml` sets it to the `web` container), an
IPv4-mapped address counts as IPv4, a native IPv6 address counts by its /64. The
budget is **separate** from prelogin's: 20 register requests do not use up the
prelogin limit, and the reverse. The counters live in the API's memory: a
restart of the API resets them.

**Accepted risk: account enumeration.** While registration is open, a 409 tells
whether an email or a username is already taken (`A user with this email already
exists`). The architecture decision of `t_527182b2` keeps this 409, so someone who
can reach the address can test whether an account exists, at most 20 guesses per
minute per client IP. Closing registration removes this answer: every request
then gets the same 403.

**Verified:** 2027-01-01, `master` at `aeca150` (PR #279), Docker Engine 29.8.0.
On a throwaway stack (project `pm-docs-reg`, port `28544`, another subnet, see
§9.7), through Caddy with `curl`: empty value, register 201, the same email again
409; `REGISTRATION_ENABLED=false` then `docker compose up -d`, `docker compose
config` showed `"false"`, register 403 with the body above and the log line above,
and the existing account still unlocked (200); `flase` then `docker compose up
-d`, the `dependency failed to start` error, `api` restarting and five
`startup refused` lines in its log; empty again, register 201. Register with an
empty body: 19 answers 400, then 429, with `Retry-After: 23`. With `tsx src/index.ts`
(no Docker): `flase`, `yes`, `1`, `0`, `no`, `off` each exit 1 with the message
above; empty, `true`, `TRUE`, ` True ` start open; `false`, `FALSE`, ` false `
start closed; closed, 25 requests and a malformed JSON body all get 403; open, 20
answers 400 then 429 with `Retry-After: 60`, and a prelogin from the same address
right after still gets 200. The accounts were test-only accounts with random
bytes (the README's `curl` example). Not run: the web app's pages, the limit
behind a second proxy, and IPv6 clients.

### 9.11 Back up and restore

**Implemented** ([ADR-015](../../architecture/adr/ADR-015-operator-backup-restore.md) §1 to §10, card
`t_41f1c1ec`, PR #288). One command makes an encrypted, verified backup of the whole database; one command restores
it. What this means for the users, in plain words: [user guide, Backups](../user/backups.md).

- [9.11.1 What is backed up](#9111-what-is-backed-up)
- [9.11.2 One-time setup](#9112-one-time-setup)
- [9.11.3 Back up](#9113-back-up)
- [9.11.4 Schedule the daily backup](#9114-schedule-the-daily-backup)
- [9.11.5 Restore](#9115-restore)
- [9.11.6 After a restore: tell the users](#9116-after-a-restore-tell-the-users)
- [9.11.7 Test your backups: the restore drill](#9117-test-your-backups-the-restore-drill)
- [9.11.8 The automatic snapshot before a migration](#9118-the-automatic-snapshot-before-a-migration)

**Verified:** not run by hand for this guide. On this host the drill would have to stop the running operator
stack (it uses the same network). The `pm-backup.sh backup` and `pm-backup.sh restore` commands of §9.11.3 and
§9.11.5 are the ones the CI restore drill runs
([`deploy/smoke/backup-restore-drill.sh`](../../deploy/smoke/backup-restore-drill.sh), job `docker-images`, step
"Backup / restore drill (ADR-015 §10)"), which passed on `master` at `152641f` (CI run 53312337889). Command names,
flags and messages are quoted from `deploy/backup/pm-backup.sh` and `apps/services/api/src/ops/` on that commit.
`docker compose up --build --dry-run` planned a build of the `api` and `web` images only, and
`docker compose --profile backup build backup --dry-run` planned `password-manager-backup:local` (Compose v5.5.1). The
cron and systemd examples and the offline check of §9.11.7 were not run.

#### 9.11.1 What is backed up

| Item | In the backup? | Notes |
|---|---|---|
| `pm.db` (every account and vault) | **Yes** | Taken hot while the API runs, as a consistent SQLite snapshot, checked with `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, gzip-compressed, then encrypted with `age`. |
| `.env` (`JWT_SECRET`, `PRELOGIN_FAKE_KEY`, …) | **No, never** | Back it up yourself, encrypted and separately: see below. |
| `caddy_data` (Caddy's local certificate authority) | **No** (default) | After a loss, Caddy creates a new authority at the next start, and each user accepts the new certificate once, or installs the new root (§9.5). |

The users' passwords are already encrypted in `pm.db` with keys the server never has. The rest of `pm.db` is not:
e-mail addresses, entry names, usernames, URIs, descriptions, folder and tag names, verifiers and salts. So each
archive is encrypted with `age` to a **public** key. The matching private key stays **offline**: someone who takes the
server, old archives included, cannot decrypt them.

**Keep a separate, encrypted copy of `.env`.** Losing `JWT_SECRET` ends the current sessions. Losing
`PRELOGIN_FAKE_KEY` changes the fake prelogin answers for unknown accounts, so someone who watched prelogin before and
after could tell unknown accounts from real ones (ADR-015 §1). For example, on a machine with `age`, encrypted to the
same recipients, into another file:

```bash
age -r <age-public-key-1> -r <age-public-key-2> -o pm-env-backup.age .env
```

Store `pm-env-backup.age` with the archives or elsewhere, never in clear.

**Planned, not implemented:** an option that also backs up Caddy's root certificate and key (ADR-015 §12, still
**Proposed**). Card `t_f589cce8` documents it here once it ships.

#### 9.11.2 One-time setup

**1. Create two age key pairs, on an offline machine.** Install `age` there (the `age` package of most Linux
distributions), then create each pair:

```bash
age-keygen -o pm-backup.key
```

The command writes the private key to `pm-backup.key` and prints its public key as `Public key: age1…`. Make a second
pair the same way, and keep the two private keys in **two different places** (for example two encrypted USB keys in
two buildings). **If every private key is lost, every backup is useless**: nobody can decrypt them. The private keys
never go on the server.

**2. Put the public keys in `.env`.** Comma-separated, on one line:

```dotenv
PM_BACKUP_RECIPIENT=<age-public-key-1>,<age-public-key-2>
```

A public key is not a secret. With `PM_BACKUP_RECIPIENT` empty, the backup refuses to run.

**3. Create the backup directory, on another disk.** It must exist, be owned by uid 10001 (the user of the
containers) and have mode 0700:

```bash
sudo install -d -m 0700 -o 10001 -g 10001 /srv/pm-backups
```

Then set `PM_BACKUP_DIR=/srv/pm-backups` in `.env`. **A backup on the same disk as the Docker volumes does not
protect against losing that disk:** use another disk, a NAS share or a synchronised folder. Without
`PM_BACKUP_DIR`, the archives go to `./backups` next to `compose.yaml`; create that directory the same way.

**4. Build the backup image.** The `backup` service is in the compose profile `backup`, so `docker compose up` never
builds or starts it. Build it now, and again after each update (§9.6):

```bash
docker compose --profile backup build backup
```

The backup variables, all in `.env`:

| Variable | Default | Value |
|---|---|---|
| `PM_BACKUP_RECIPIENT` | empty (backup refused) | One or more age **public** keys (`age1…`), comma-separated. Two keys kept in two places are recommended. |
| `PM_BACKUP_DIR` | `./backups` | Host directory for the archives. Must exist, owner uid 10001, mode 0700. Ideally on another disk. |
| `PM_BACKUP_KEEP_DAILY` | `7` | Keep the newest archive of each of the last N days that have one. |
| `PM_BACKUP_KEEP_WEEKLY` | `4` | Keep the newest archive of each of the last N ISO weeks that have one. |

#### 9.11.3 Back up

From the repository root (where `compose.yaml` and `.env` are). The API keeps running:

```bash
deploy/backup/pm-backup.sh backup
```

The command writes `pm-backup-<UTC timestamp>-<schema tag>.db.age` and its `.sha256` file, both mode 0600, into
`PM_BACKUP_DIR`. It then applies the retention. It ends with:

```text
[backup] archive: pm-backup-<UTC timestamp>-<schema tag>.db.age (schema <schema tag>, mode 0600)
[backup] SHA-256: <64 hex characters>
[backup] Record this SHA-256 OFF this host (next to the private key, or in your password manager):
[backup] a restore requires it (--expect-sha256) and refuses any other archive.
```

**Record the SHA-256 off the host.** The `.sha256` file next to the archive detects corruption only: whoever can write
`PM_BACKUP_DIR` can replace both files, and anyone with the public key can make a valid archive. The restore
therefore asks for the value you recorded, never for the `.sha256` file.

- Pruning runs only after the new archive has been written and verified, so failed runs never remove the last good
  archive. It deletes only files that match the naming scheme.
- The archives belong to uid 10001. A tool that copies them off the host must run as root or as that uid.
- Exit code: 0 done, 1 refused or failed, 2 usage error.

#### 9.11.4 Schedule the daily backup

Run the backup once a day, as a user that may run `docker compose`. The daily job also deletes the pre-migration
snapshot after 7 days (§9.11.8). Replace `/opt/password-manager` with the path of your clone.

With cron (`crontab -e`):

```text
15 3 * * * /opt/password-manager/deploy/backup/pm-backup.sh backup >>"$HOME/pm-backup.log" 2>&1
```

With a systemd timer, two files in `/etc/systemd/system/`, then `sudo systemctl daemon-reload` and
`sudo systemctl enable --now pm-backup.timer`:

```ini
# pm-backup.service
[Unit]
Description=Password Manager encrypted backup (ADR-015)

[Service]
Type=oneshot
User=<a user in the docker group>
ExecStart=/opt/password-manager/deploy/backup/pm-backup.sh backup
```

```ini
# pm-backup.timer
[Unit]
Description=Daily Password Manager backup

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true

[Install]
WantedBy=timers.target
```

Copy the printed SHA-256 off the host after each run: from the log file, from `journalctl -u pm-backup.service`, or
by having the job mail its output to you.

#### 9.11.5 Restore

You need: the archive, one of the age private key files, and the SHA-256 you recorded for that archive. The archive
must be in `PM_BACKUP_DIR` (copy it back there if needed, owned by uid 10001); `--archive` takes its file name. On a
new host, first do §9.1 to §9.3 with the same `.env` (restored from your encrypted copy), then stop the API.

```bash
docker compose stop api
deploy/backup/pm-backup.sh restore --archive pm-backup-<UTC timestamp>-<schema tag>.db.age \
  --identity /path/to/pm-backup.key --expect-sha256 <recorded SHA-256>
docker compose up -d
```

- The restore refuses to run while `api` is in any state other than stopped (running, restarting, paused), and when
  `docker compose ps` fails: `[pm-backup] refused: the api container is running; stop it first: docker compose stop
  api`.
- The private key is streamed on the container's standard input, read by `age` only, and never copied. It is on the
  host for the time of the command. ADR-015 §5 allows an alternative for operators who do not accept that (decrypt
  and check on the offline machine, then bring back only the checked database), but it has no scripted command yet:
  see §9.11.7.
- The command stops at the first failed check: SHA-256 different from `--expect-sha256`; `age` cannot decrypt (wrong
  key, modified archive); integrity checks; a backup schema newer than this build. None of these touches the live
  database.
- The current `pm.db` and its `-journal`, `-wal` and `-shm` files are moved aside on the `pm_data` volume as
  `*.before-restore-<timestamp>`, never deleted. They are a full copy of the database as it was before the restore,
  as sensitive as `pm.db` itself.
- Every session is deleted in the restored database (`[restore] 6/7 every session invalidated (…)`). Every user must
  unlock again, and a session revoked after the backup cannot come back.

The command ends with this notice:

```text
IMPORTANT — the database is back to the moment of the backup:
  - everything since then is LOST: new entries, edits, deletions, new accounts, and MASTER PASSWORD CHANGES;
  - a user who changed their master password since the backup has the OLD one again and must change it again;
  - every user must unlock again (all sessions were invalidated).
Tell every user. After a restore that follows a compromise, also rotate JWT_SECRET.
Then start the API: docker compose up -d
```

The API also refuses to start on a database whose schema is newer than its code: its log then shows `database schema
is newer than this build` (ADR-015 §7). Use an image of the same version or newer than the one that made the backup.

#### 9.11.6 After a restore: tell the users

Send every user these points (the [user guide](../user/backups.md#what-a-restore-means-for-you) says the same):

- Everything done since the backup is lost: new entries, changes, deletions, new accounts.
- A master password changed since the backup is back to the old one. Those users unlock with the old one and change
  it again, above all if they changed it because it leaked.
- Everyone must unlock again, on every device.

After a restore that follows a compromise, also rotate `JWT_SECRET` in `.env` (`openssl rand -hex 32`, §9.2), then
`docker compose up -d`.

**When a user changes a leaked master password**, the archives taken before the change still hold the old wrap of
that user's vault key: whoever has the old master password, such an archive and an age private key can read that
vault as it was (ADR-015 §6). Once a new backup has been made and checked, delete the archives older than the change.

#### 9.11.7 Test your backups: the restore drill

A backup that was never restored is not a backup. Restore one on a spare machine after the setup, then at regular
intervals (SEC-001 Vector 7): §9.1 to §9.3 with a copy of `.env`, then §9.11.5, then sign in with a test account.

**Offline check of an archive**, on the offline machine that holds the private key, without the server:

```bash
sha256sum pm-backup-<UTC timestamp>-<schema tag>.db.age     # must equal the SHA-256 you recorded
age -d -i pm-backup.key pm-backup-<UTC timestamp>-<schema tag>.db.age | gunzip > check.db
sqlite3 check.db 'PRAGMA integrity_check;'                   # expected: ok
shred -u check.db
```

`check.db` holds every account's data in the same form as the live database: keep it on the offline machine and
delete it right after the check. Bringing a database checked this way back onto the server, instead of running
§9.11.5 there, has **no scripted command yet**.

#### 9.11.8 The automatic snapshot before a migration

When a new version has migrations to apply, the API start command first copies the database to
`/data/pm.db.pre-migration-<schema tag>` on the `pm_data` volume (mode 0600). It is there to undo a bad migration. It
does not protect against losing the disk: that is the job of the backups above.

- It is **not encrypted**, and it keeps the old wrap of every vault key. So at most one exists, and it is deleted 7
  days after the new version first started.
- The daily backup job (§9.11.4) is what deletes it in practice. **Without a scheduled backup, the snapshot is deleted
  only at the next API start.**
- Before copying, the start checks that `/data` has room for the database plus 10 %. If not, or if the copy fails its
  integrity check, the API does not start and does not migrate.
- There is no snapshot at the very first start, when `pm.db` does not exist yet.

Rolling back to this snapshot (ADR-015 §8: stop `api`, move `pm.db` and its journal files aside, rename the snapshot,
purge the sessions, start the previous image) has **no scripted command yet**. To undo an update, restore the
last backup taken before it (§9.11.5) with an image of the previous version.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Error: listen EADDRINUSE: address already in use 127.0.0.1:3000` | Another process (often an earlier `pnpm dev`) holds the port. Stop it, or use another port: `PORT=3001 pnpm dev`. |
| *"Cannot open database because the directory does not exist"* | `DATABASE_URL` is a `file:` URL or points to a missing directory. Use a plain path such as `./dev.db` (§3). |
| API errors about missing tables (`no such table: users`) | Migrations were not run against this database file. Run `pnpm --filter @password-manager/api migrate` with the same `DATABASE_URL` the API uses. |
| Changes in `.env.local` have no effect | The file is not loaded automatically. Run `set -a; . ./.env.local; set +a` in the shell where you run pnpm (§3). |
| `Unsupported engine` / wrong Node version warnings | Use Node 22 (`nvm use`). |
| `pnpm test` (web) stops at once with *"Unsupported Node.js version for the apps/web tests: found Node 26 ..."*, or (without the guard) ~65 tests fail with `RequestInit: Expected signal ("AbortSignal {}") to be an instance of AbortSignal` | Tests are running on Node 26, often the Hermes tools binary first on `PATH`. Use Node 22: `nvm use`, or `PATH=/usr/bin:$PATH pnpm test` (§8, step 6). |
| `pnpm: command not found` or the wrong pnpm version | Run `corepack enable` (§1). On a system-wide Node without root, use a rootless route from §1: `corepack enable --install-directory ~/.local/bin`, or `npm install -g --prefix ~/.local pnpm@9.12.0` (with `~/.local/bin` on your `PATH`), or `npx pnpm@9.12.0`. |
| `corepack enable` fails with `EACCES: permission denied, symlink ... -> '/usr/bin/pnpm'`, or `npm install -g pnpm@9.12.0` fails with `EACCES: permission denied, mkdir '/usr/lib/node_modules/pnpm'` | Node is installed system-wide and both commands write into root-owned directories. Do not use `sudo`. Use a rootless route from §1, or install Node with nvm. |
| `pnpm install` fails in `better-sqlite3`: `prebuild-install warn install No prebuilt binaries found (target=22.x ...)`, then a node-gyp error (for example `make: g++: No such file or directory`, `gyp ERR! build error`, `ELIFECYCLE Command failed with exit code 1`) | better-sqlite3 9.6.0 has no Node 22 prebuild, so pnpm compiles it, and the C/C++ toolchain is missing. Install it (Debian/Ubuntu: `sudo apt install build-essential python3`), then run `pnpm install` again (§1). The `No prebuilt binaries found` line alone is expected: it is followed by a successful build when the toolchain is present. |
| API exits at startup with `[api] startup refused: JWT_SECRET must be set in production` | `NODE_ENV=production` and `JWT_SECRET` is not set or empty. Set it to the output of `openssl rand -hex 32`, from your env or secret store (§3). |
| API exits at startup with `[api] startup refused: PRELOGIN_FAKE_KEY must be set in production` | `NODE_ENV=production` and `PRELOGIN_FAKE_KEY` is not set. Set it to the output of `openssl rand -base64 32`, from your env or secret store (§3). |
| API exits at startup with `PRELOGIN_FAKE_KEY must be the standard base64 encoding of exactly 32 bytes` | The value is malformed: wrong length, hex, base64url, missing `=` padding or extra whitespace. This check applies in every environment. Generate a new value with `openssl rand -base64 32` (§3). |
| Browser unlock fails under `pnpm dev`: POST `/auth/unlock` (or any `/api/v1/*` request) returns HTTP 502 `text/plain`, and the Vite log shows `[vite] http proxy error: /auth/unlock` | The request is not reaching the API through the dev proxy. Check that the API is running, and that the proxy target matches it: `HOST`/`PORT` in the shell that runs `pnpm dev`, or `API_PROXY_TARGET` (§7.3). |
| Browser unlock returns HTTP 400 with `password fields are not accepted (pm-v1)` | The browser is running a Web UI build older than FE-OPB-1 (`c587a89`), which sent the legacy master-password body. The current login page sends only `{ identifier, authProof }`. Pull `master`, restart `pnpm dev` (or rebuild the `web` image, §9), and reload the page without the cache. |
| `curl` register or unlock returns HTTP 400 naming `/masterPassword`, `/email` or another field | The body is not a pm-v1 body. Register takes the A §2.1 fields, unlock takes only `identifier` and `authProof`, all binary values in standard padded base64 of the exact size (§8, step 3). |
| Unlock returns HTTP 401 `{"error":"Invalid credentials"}` | Unknown identifier, wrong `authProof` (for example `AUTH_PROOF` from another shell), or the account is locked for 15 minutes after five failures. The body is the same for every cause, by design (§8, step 3). |
| `POST /auth/prelogin` returns HTTP 429 | More than 20 prelogin requests per minute from your IP. Wait a minute. |

---

## Planned / not yet available

These items are **not implemented** on `master`. This guide will be updated when
the owning tasks land:

- **PostgreSQL via Docker Compose** (a `db` service in `compose.yaml`, with its
  healthcheck). The production database target, Phase 3. The app itself already
  runs with Docker, on SQLite (§9).
- **Backup of Caddy's certificate authority** as an option of the encrypted backup
  (ADR-015 §12, Proposed). The backup of `pm_data` itself is implemented (§9.11).
- **User vault export** from the web app (SEC-001 Crypto Decision 8). Phase 4.
- **Dev seed command** (`pnpm db:seed` or similar) to load synthetic demo data into
  `dev.db`.
- **Swagger UI** page for the API. Only `/openapi.json` is served today.
- **Browser extension** (`apps/browser-firefox` is a scaffold only).

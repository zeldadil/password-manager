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
  | §3 Environment variables | `dd7ec14`, 2026-10-10 | Table and `.env.local` loading. Later checks: the `JWT_SECRET` pitfall at `e607256`, and the `PRELOGIN_FAKE_KEY` row and pitfalls at `8433f69`, both 2026-12-29. The `TRUST_PROXY` row and pitfalls at `af4e63c`, 2026-12-30, and the `/0` refusal at `cc354be`, 2026-12-30: every refused value in the pitfalls (exit 1 in `development`, `production`, and `true` in `test`), the production warning when unset or empty, and the per-IP prelogin limit behind a listed proxy (IPv4, IPv4-mapped, and IPv6 /64). |
  | §4 Database, §5 Migrations, §6 Seed data | `c587a89`, 2026-12-29 | `migrate` twice, the table list, `rm dev.db` then `migrate`, `migrate:generate` on an unchanged tree, no `db:seed` script. |
  | §7.1 Everything at once | `b8e2c3d`, 2026-12-29 | `pnpm dev`, API `/health` 200, Web UI `/` 200. |
  | §7.2 One app at a time | `dd7ec14`, 2026-10-10 | `pnpm --filter` dev commands for each app. |
  | §7.3 Vite dev proxy, §7.4 Production mode | `e607256`, 2026-12-29 | pm-v1 auth through the proxy and in production mode. Not re-checked since `c587a89` (FE-OPB-1) changed the login page. |
  | §7.5 Content-Security-Policy | `e5be7ad`, 2026-12-30 | `build`, then `preview` on port 4173: `curl -sI /login` returns 200 with one `Content-Security-Policy` header, equal to `WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts`; `/`, `/register`, `/unlock` and `/vault` carry it too. `pnpm dev` on port 5173: `/login` has no such header. The violation steps quote the QA-002b evidence; they were not re-run in a browser for this guide. |
  | §8 steps 1 to 4 | `b8e2c3d`, 2026-12-29 | health, OpenAPI, pm-v1 prelogin, register, unlock, folders. |
  | §8 step 5 (Web UI) | `e607256`, 2026-12-29 | Not re-checked since `c587a89` (FE-OPB-1). |
  | §8 steps 6 and 7 (tests, E2E) | `dd7ec14`, 2026-10-10 | The test counts quoted in step 6 come from that run. |
  | §8 step 8 (documentation checks) | `e5be7ad`, 2026-12-30 | The four `docs-lint` checks, on this version of the guide. |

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
> | Database: PostgreSQL via Docker Compose | **Planned**. There is no `docker-compose.yml` and no Docker is needed. |
> | Migrations (`migrate`) | Implemented, idempotent |
> | Dev seed data command (`db:seed`) | **Planned**. Does not exist. |
> | `pnpm dev`: API (port 3000) + Web UI (port 5173) | Implemented |
> | OpenAPI document (`/openapi.json`) | Implemented |
> | Swagger UI (interactive API docs page) | **Planned**. Not served. |
> | Auth on protocol pm-v1 (`/auth/register`, `/auth/prelogin`, `/auth/unlock`; no master password on the wire) | Implemented in the API ([§8](#8-verification-checklist), step 3) |
> | Web UI talking to the API under `pnpm dev` (Vite dev proxy) | Implemented ([§7.3](#73-web-ui--api-in-local-dev-vite-dev-proxy)) |
> | Browser login (Web UI register / unlock on pm-v1) | **Planned**, task FE-OPB-1 (`t_2d3834a5`). Today the login page sends the legacy body and gets HTTP 400 ([§7.3](#73-web-ui--api-in-local-dev-vite-dev-proxy)) |
> | Playwright E2E | Implemented as a browser-matrix smoke test. It does not drive the app yet. |
> | Web UI Content-Security-Policy (SEC-001 Vector 3) | Decided. Sent by the production reverse proxy and by `vite preview` (card `t_8e08359a`). Never from `pnpm dev` ([§7.5](#75-content-security-policy-in-local-runs)) |

---

## 1. Prerequisites

| Tool | Required version | Why / source of truth |
|---|---|---|
| **Node.js** | **22.x** (`>=22 <23`) | `engines.node` in `package.json`, and `.nvmrc` (`22`) |
| **pnpm** | **9.12.0** | `packageManager` in `package.json`. Corepack provisions it. |
| **git** | any recent version | to clone |
| **curl** | any | used in the verification steps |
| Docker / Docker Compose | **not required** | the development database is a SQLite file (see [§4](#4-database)) |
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
| `AUTO_LOCK_TIMEOUT_MS` | `900000` (15 min) | no | Vault auto-lock idle timeout, in milliseconds | `900000` |
| `JWT_SECRET` | built-in development fallback | **yes when `NODE_ENV=production`** | Signing secret for access tokens | generate one: `openssl rand -hex 32` |
| `PRELOGIN_FAKE_KEY` | random key per process (outside production only) | **yes when `NODE_ENV=production`** | Server secret for the fake parameters that `POST /auth/prelogin` returns for unknown accounts (ADR-008 A §3.1.1). Standard padded base64 of exactly 32 bytes. See the pitfalls below. | generate one: `openssl rand -base64 32` |
| `TRUST_PROXY` | unset: no proxy is trusted and `X-Forwarded-For` is ignored | no (leave it unset in development and when the API is exposed directly) | Reverse proxies in front of the API (ADR-008 C §11): a comma-separated list of their IP addresses or CIDR ranges. When set, `request.ip` is the rightmost `X-Forwarded-For` entry that is not a listed proxy. The per-IP prelogin limit (20 requests per minute, A §6.3) keys on it: an IPv4-mapped address counts as IPv4, a native IPv6 address counts by its /64. Not a secret. See the pitfalls below. | `127.0.0.1,10.0.0.0/8,fd00::/8` |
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
- `JWT_SECRET` in production: if it is not set when `NODE_ENV=production`, the API
  still starts and `/auth/register` still works, but every request that has to sign
  a token fails closed. For example, `/auth/unlock` returns HTTP 500 with
  `"An internal server error occurred."` (verified), because the code throws
  `JWT_SECRET must be set in production`. Outside production, the API uses a
  hard-coded development fallback. That fallback is **only** for local
  development.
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
  value; the request logger, and so the warning, is only on when
  `NODE_ENV=development`). The fake prelogin parameters for unknown accounts are then stable while
  the process runs, but **change on every restart**. That is fine for development
  and tests, not for a deployment.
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
  the API **still starts**, and prints one warning at startup (verified):

  ```text
  [api] warning: TRUST_PROXY is not set in production: X-Forwarded-For is ignored, so if the API runs behind a reverse proxy every client shares one per-IP prelogin rate-limit bucket
  ```

  Behind a proxy, that means all clients share the proxy's 20-per-minute prelogin
  budget. List exactly the proxy addresses as the API sees them. The leftmost
  `X-Forwarded-For` entries are written by the client and are never used.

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
v1 dev → Postgres production-ready"). The repository has **no**
`docker-compose.yml`, `db` service, healthcheck or Postgres driver yet. This
section will document `docker compose up -d db` when that work lands.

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

**Browser login does not work on `master` today.** The login page
(`apps/web/src/pages/LoginPage.tsx`) still sends the legacy
`{ masterPassword, email }` body to `POST /auth/unlock`. The API is on protocol
pm-v1 and rejects that body with HTTP 400 (`password fields are not accepted (pm-v1)`;
verified with the same body through `curl`). The Web UI has no register page, and
the test-only account from §8 has no master password, so no browser unlock is
possible until task FE-OPB-1 (`t_2d3834a5`) wires the pm-v1 client into the Web UI.
Until then, use the `curl` checks in §8 to work with folders and resources.

The earlier Vault-page limitation (unbound `fetch`, task `t_76755bb3`) was fixed on
`master` by PR #150. It has not been re-checked in a browser since, because the
Vault page cannot be reached without a browser login.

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
They run inside the API test suites. No command-line pm-v1 client exists, and the
Web UI does not use pm-v1 yet (FE-OPB-1).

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

Open `http://localhost:5173/login`. Expected today: the page loads, but unlock
fails. The login page still sends the legacy `{ masterPassword, email }` body, and
the API answers HTTP 400 (`password fields are not accepted (pm-v1)`). This is a
known gap, not a setup error: Web UI register and unlock on pm-v1 are task
FE-OPB-1 (`t_2d3834a5`) ([§7.3](#73-web-ui--api-in-local-dev-vite-dev-proxy)). The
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

Expected: `3 passed`, one per engine (chromium, firefox, webkit). On the
verification machine, `pnpm test:e2e:install` was **not** run because it needs
`sudo`. chromium and firefox passed. webkit failed only because of missing system
libraries (see below), which is exactly what `--with-deps` installs. The current
smoke test (`tests/e2e/smoke.spec.ts`) only proves that each browser engine
launches and renders a DOM. It does **not** start or drive the app. App-level E2E
flows are planned (QA-002), and so is `E2E_BASE_URL`.

If you cannot use `sudo`, install only the browsers with
`pnpm exec playwright install chromium` and run one engine:

```bash
pnpm test:e2e --project=chromium   # verified: "1 passed"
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
| Unlock fails with HTTP 500 when `NODE_ENV=production` | `JWT_SECRET` is not set (§3). |
| API exits at startup with `[api] startup refused: PRELOGIN_FAKE_KEY must be set in production` | `NODE_ENV=production` and `PRELOGIN_FAKE_KEY` is not set. Set it to the output of `openssl rand -base64 32`, from your env or secret store (§3). |
| API exits at startup with `PRELOGIN_FAKE_KEY must be the standard base64 encoding of exactly 32 bytes` | The value is malformed: wrong length, hex, base64url, missing `=` padding or extra whitespace. This check applies in every environment. Generate a new value with `openssl rand -base64 32` (§3). |
| Browser unlock fails under `pnpm dev`: POST `/auth/unlock` (or any `/api/v1/*` request) returns HTTP 502 `text/plain`, and the Vite log shows `[vite] http proxy error: /auth/unlock` | The request is not reaching the API through the dev proxy. Check that the API is running, and that the proxy target matches it: `HOST`/`PORT` in the shell that runs `pnpm dev`, or `API_PROXY_TARGET` (§7.3). |
| Browser unlock returns HTTP 400 with `password fields are not accepted (pm-v1)` | Known gap: the login page still sends the legacy master-password body. Fixed by task FE-OPB-1 (`t_2d3834a5`). Use `curl` (§8) until then (§7.3). |
| `curl` register or unlock returns HTTP 400 naming `/masterPassword`, `/email` or another field | The body is not a pm-v1 body. Register takes the A §2.1 fields, unlock takes only `identifier` and `authProof`, all binary values in standard padded base64 of the exact size (§8, step 3). |
| Unlock returns HTTP 401 `{"error":"Invalid credentials"}` | Unknown identifier, wrong `authProof` (for example `AUTH_PROOF` from another shell), or the account is locked for 15 minutes after five failures. The body is the same for every cause, by design (§8, step 3). |
| `POST /auth/prelogin` returns HTTP 429 | More than 20 prelogin requests per minute from your IP. Wait a minute. |

---

## Planned / not yet available

These items are **not implemented** on `master`. This guide will be updated when
the owning tasks land:

- **PostgreSQL via Docker Compose** (`docker compose up -d db`, service healthcheck,
  `docker compose logs db`). The production database target, Phase 3.
- **Dev seed command** (`pnpm db:seed` or similar) to load synthetic demo data into
  `dev.db`.
- **Swagger UI** page for the API. Only `/openapi.json` is served today.
- **Web UI register and unlock on pm-v1** (task FE-OPB-1, `t_2d3834a5`): prelogin,
  client derivation and the vault key in memory only. Until it lands, browser login
  fails with HTTP 400 (§7.3).
- **Password change on pm-v1** (API: BE-OPB-6, `t_b3c518e5`; Web UI: FE-OPB-2,
  `t_a2cc6e9c`).
- **App-level Playwright E2E flows** (QA-002) that start the app and use
  `E2E_BASE_URL`.
- **Browser extension** (`apps/browser-firefox` is a scaffold only).

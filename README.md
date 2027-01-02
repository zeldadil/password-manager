# Password Manager

Self-hosted, encrypted password manager — built by a Hermes AI team.

> **Status legend used throughout this README**
> **Implemented** = merged into `master` and exercised by the Quick Start or tests.
> **Planned** = designed (ADR / Kanban card) but not yet merged into `master`.

## Project Overview

A Passbolt-inspired, local / self-hosted, single-user vault manager focused on a
small, safe surface. V1 scope is defined in [PROJECT_BRIEF.md](PROJECT_BRIEF.md).

**Using the app?** Read the [user guide](docs/user/README.md): getting started, lock and
unlock, entries, folders, tags, the password generator, importing from Firefox or
Chrome, backups, and [what you need to know about security](docs/user/security.md).
It is written for users, not developers.

### Feature status

| Area | Status | What exists on `master` today |
|---|---|---|
| **API backend** (`apps/services/api`) | **Implemented** | Fastify 5 + Drizzle ORM over SQLite. Routes: `GET /health`, `GET /openapi.json`, `POST /auth/register`, `POST /auth/prelogin`, `POST /auth/unlock`, `POST /auth/change-password`, `POST /auth/lock`, `POST /auth/refresh`, `GET /auth/status`, and authenticated `/api/v1/resources`, `/api/v1/folders`, `/api/v1/tags`. |
| **Auth protocol pm-v1, API side** | **Implemented** | [ADR-008](architecture/adr/ADR-008-auth-protocol-pm-v1.md) (the protocol behind [ADR-007](architecture/adr/ADR-007-vault-key-client-availability.md) *Option B*). `/auth/register`, `/auth/prelogin` and `/auth/unlock` take only client-derived values and reject any master-password field. The server runs no KDF (ADR-008 C §8). |
| **Web UI** (`apps/web`) | **Implemented** | React 18 + TypeScript + Vite SPA with pages for register, login/unlock, vault (resources, with search), folders, tags, password generator, settings and change password. Register, login/unlock and change password run protocol pm-v1 in the browser (see *Client-side key derivation in the Web UI* below). See [Quick Start](#quick-start). |
| **Crypto primitives** (`packages/crypto`) | **Implemented** | `@password-manager/crypto/client`: the pm-v1 client derivation (NFC, Argon2id via `argon2-browser`, HKDF-SHA256, `authProof`, vault-key wrap and unwrap). The package root also exports `KDF_PARAMS`, the only part the API imports, and the older Node-side Argon2id / AES-256-GCM helpers, which no auth route calls any more. |
| **Client-side key derivation in the Web UI** | **Implemented** | `apps/web/src/auth/pmV1.ts` calls `@password-manager/crypto/client`. `/register` derives the keys and sends the pm-v1 registration body (FE-OPB-1, `t_2d3834a5`). `/login` and `/unlock` run prelogin, derivation and `POST /auth/unlock`, then unwrap the vault key locally (FE-OPB-1). `/settings/change-password` re-wraps the vault key on the client (FE-OPB-2, `t_a2cc6e9c`; API route BE-OPB-6, `t_b3c518e5`). The unwrapped vault key is a non-extractable `CryptoKey` held in memory only, never in `localStorage`, `sessionStorage` or IndexedDB. |
| **Firefox WebExtension** (`apps/browser-firefox`) | **Planned** | Only a Manifest V3 `manifest.json` + `package.json` scaffold exists. Capture/autofill and the Web ↔ extension bridge are designed in [ADR-002](architecture/adr/ADR-002-overall-architecture.md) §6 and [ADR-005](architecture/adr/ADR-005-extension-bridge-protocol.md) but not implemented. |
| **PostgreSQL** production database | **Planned** | V1 development uses SQLite only. |
| **Operator backup and restore** (Docker) | **Implemented** | [ADR-015](architecture/adr/ADR-015-operator-backup-restore.md) §1 to §10 (`t_41f1c1ec`, PR #288): `deploy/backup/pm-backup.sh backup` writes an `age`-encrypted, integrity-checked archive of `pm.db`; `restore` checks the SHA-256 recorded off the host, then invalidates every session. Tested by the CI restore drill. Guide: [setup guide §9.11](docs/development/setup.md#911-back-up-and-restore). The optional backup of Caddy's certificate authority (ADR-015 §12) is **Planned**. |
| **User guide** (`docs/user/`) | **Implemented** | [One page per task](docs/user/README.md), with screenshots of the web app taken on a synthetic test account. |
| **Multi-device sync, groups/sharing, Chrome support, TOTP** | **Planned (Phase 4)** | Deferred — see [PROJECT_BRIEF.md](PROJECT_BRIEF.md) §6. |

### Design principles

- Symmetric AEAD, with the vault key wrapped under a key derived from the master password — **not** OpenPGP.
- No server-side keyring recovery.
- **Current state (API):** authentication follows protocol pm-v1
  ([ADR-008](architecture/adr/ADR-008-auth-protocol-pm-v1.md)). The client
  derives its keys from the master password (Argon2id, then HKDF) and sends only
  derived values. The master password never goes to the server, and the server
  never holds the plaintext vault key: it stores an HMAC of the client's
  `authProof` and hands the wrapped vault key back to the client, which unwraps it.
- **Current state (Web UI):** register, unlock and password change run the pm-v1
  client in the browser. The vault key stays in memory as a non-extractable
  `CryptoKey`. See the feature-status table above.
- A full vault manager: password generation is a feature, not the product.

See [ADR-001](architecture/adr/ADR-001-functional-patterns-from-passbolt.md) for the
Passbolt functional-pattern audit (what was adopted vs. rejected).

### Stack

| Layer | Technology | Status |
|---|---|---|
| API | Node.js 22 + TypeScript + Fastify 5 + Drizzle ORM | Implemented |
| Web UI | React 18 + TypeScript + Vite, TanStack Query, Zustand | Implemented |
| Crypto primitives | `packages/crypto` (pm-v1 client: `argon2-browser` + WebCrypto; older Node-side helpers: `argon2`, AES-256-GCM) | Implemented |
| Shared types | `packages/shared` | Implemented (types) |
| Database (dev) | SQLite via `better-sqlite3` | Implemented |
| Database (production target) | PostgreSQL | Planned |
| Firefox extension | Manifest V3 + WebExtensions API | Planned (scaffold only) |

### Monorepo layout

```text
apps/web/                 # React frontend (implemented)
apps/browser-firefox/     # Firefox MV3 extension (planned — manifest scaffold only)
apps/services/api/        # Node/TypeScript API (implemented)
packages/shared/          # Shared contracts and types
packages/crypto/          # Isolated crypto primitives
tests/                    # e2e, integration, security, fixtures, coverage gates
docs/                     # Process docs and decision records
architecture/adr/         # Architecture Decision Records
```

## Architecture Diagram

Current state of `master`. Solid lines are **implemented**; dashed lines and nodes
marked *planned* are **not yet implemented**. The authoritative description is
[ADR-002](architecture/adr/ADR-002-overall-architecture.md), with the crypto boundary
in [SEC-001](architecture/adr/SEC-001-threat-model.md) and
[ADR-007](architecture/adr/ADR-007-vault-key-client-availability.md).

```mermaid
flowchart LR
    subgraph Client["Client — browser trust boundary"]
        WEB["apps/web<br/>React 18 + Vite SPA<br/>(implemented)"]
        EXT["apps/browser-firefox<br/>Firefox MV3 extension<br/>(planned — scaffold only)"]
        CKDF["packages/crypto/client<br/>pm-v1 client derivation<br/>(implemented, used by apps/web)"]
    end

    subgraph Server["Server trust boundary — apps/services/api"]
        API["Fastify API<br/>/health · /openapi.json · /auth/*<br/>/api/v1/resources · folders · tags<br/>pm-v1: HMAC check, no KDF"]
        CRYPTO["packages/crypto<br/>KDF_PARAMS"]
        ORM["Drizzle ORM"]
    end

    DB[("SQLite dev.db<br/>(implemented, dev)")]
    PG[("PostgreSQL<br/>(planned, production)")]

    WEB -->|"JSON over HTTP<br/>/auth/* · /api/v1/*"| API
    API -->|"shared constants only"| CRYPTO
    API --> ORM
    ORM --> DB
    ORM -.->|planned| PG
    WEB -->|"register · unlock ·<br/>change password"| CKDF
    EXT -.->|"postMessage bridge<br/>ADR-005 (planned)"| WEB
    EXT -.->|"own JWT session<br/>(planned)"| API

    classDef planned stroke-dasharray: 5 5
    class EXT,PG planned
```

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| **Node.js** | **22.x** (pinned in [`.nvmrc`](.nvmrc) and CI `NODE_VERSION`; `engines.node` is `>=22 <23`) | Quick Start verified with Node **22.23.3**. Node 26 is known to break the web test suites (jsdom `AbortSignal` vs. the `undici`-backed global `fetch`); Node 23–25 are untested. `pnpm install` refuses unsupported versions (`ERR_PNPM_UNSUPPORTED_ENGINE`, `engine-strict=true` in [`.npmrc`](.npmrc)). `nvm use` or `fnm use` reads `.nvmrc`. |
| **pnpm** | **9.12.0** (pinned via `packageManager`; `engines.pnpm` is `>=9.0.0`) | Enable with `corepack enable`. Without root on a system-wide Node (where `corepack enable` and `npm install -g` fail with `EACCES`), use a rootless route: `corepack enable --install-directory ~/.local/bin`, or `npm install -g --prefix ~/.local pnpm@9.12.0` (both need `~/.local/bin` on `PATH`), or run ad hoc with `npx pnpm@9.12.0 …`. On a terminal, the first call of the Corepack and npx routes asks before it downloads pnpm (`? Do you want to continue? [Y/n]` / `Ok to proceed? (y)`). Answer `Y` / `y`, or skip the question with `COREPACK_ENABLE_DOWNLOAD_PROMPT=0` / `npx --yes`. Details: [setup guide §1](docs/development/setup.md#pnpm-without-root-on-a-system-wide-node). |
| **C/C++ toolchain** | **required**: `python3`, `make`, `g++` | The pinned `better-sqlite3` 9.6.0 has no prebuilt binary for Node 22 (ABI v127), so `pnpm install` compiles it with node-gyp. Debian/Ubuntu: `sudo apt install build-essential python3`. macOS: `xcode-select --install`. |
| **Git** | any recent 2.x | For cloning. |
| **Docker** | **not required** for development | The V1 dev database is SQLite with zero external infrastructure. Docker Engine with the Compose v2 plugin is needed only to run the app as a container stack ([Docker quick start](#docker-quick-start-lan)); verified with Engine 29.8.0 and Compose v5.5.1, no minimum pinned. PostgreSQL via Docker Compose is **planned**. |
| **Firefox** | **no minimum pinned yet** | Only needed for the **planned** WebExtension. The manifest is Manifest V3 and sets no `strict_min_version`; Firefox enables MV3 by default from release 109, so use a current release. A minimum version will be pinned when the extension ships. |
| **Playwright browsers** | managed by the repo | Only for `pnpm test:e2e`; install them with `pnpm test:e2e:install`. |

<!-- markdownlint-disable-next-line MD036 -->
**Platform notes**

- **Linux** (Ubuntu is the team's reference environment): `better-sqlite3` and
  `argon2` are native modules. `argon2` installs from a bundled prebuilt binary, but
  `better-sqlite3` 9.6.0 has none for Node 22 and is always compiled from source,
  so the C/C++ toolchain above is required
  (`sudo apt install build-essential python3`).
- **macOS:** install the Xcode Command Line Tools (`xcode-select --install`), for
  the same reason.
- **Windows:** use [WSL2](https://learn.microsoft.com/en-us/windows/wsl/) with an
  Ubuntu distribution and follow the Linux notes. Native Windows is untested.

## Docker quick start (LAN)

Runs the whole app on one host (Caddy for HTTPS + the API, `NODE_ENV=production`,
[ADR-012](architecture/adr/ADR-012-docker-deployment.md)) and serves it to the LAN
at `https://<host LAN IP>:8443`. Needs only Docker with Compose v2, `openssl` and
`git` (no Node, no pnpm). From an empty directory, on Linux:

```bash
git clone https://github.com/zeldadil/password-manager.git && cd password-manager
cp .env.example .env && chmod 600 .env
sed -i "s#^PRELOGIN_FAKE_KEY=.*#PRELOGIN_FAKE_KEY=$(openssl rand -base64 32)#; s#^JWT_SECRET=.*#JWT_SECRET=$(openssl rand -hex 32)#" .env
sed -i "s#^PM_SITE_ADDRESS=.*#PM_SITE_ADDRESS=https://$(hostname -I | awk '{print $1}'):8443#" .env
docker compose up -d --build   # then open the PM_SITE_ADDRESS from .env in a browser
```

Line 4 takes the first address of `hostname -I`: check it is the LAN address
(`grep PM_SITE_ADDRESS .env`), or edit it by hand. The browser warns about the
certificate (Caddy's own local authority) until you accept it or install its root.
**`docker compose down` keeps the data; `docker compose down -v` deletes it.**
Certificate, firewall, update, second stack on one host and troubleshooting:
[setup guide §9](docs/development/setup.md#9-run-the-app-with-docker-lan).

**Close registration once your accounts exist.** Anyone who reaches the address
can create an account until you do. Set `REGISTRATION_ENABLED=false` in `.env`,
then run `docker compose up -d`: every `POST /auth/register` then gets HTTP 403.
While it is open, registration is limited to 20 requests per minute per client
IP. See [setup guide §9.10](docs/development/setup.md#910-close-registration-and-the-register-limit).

**Back up.** `deploy/backup/pm-backup.sh backup` writes an encrypted archive of the
database. It needs, in `.env`, the age public key(s) in `PM_BACKUP_RECIPIENT` and an
existing directory `PM_BACKUP_DIR` (owner uid 10001, mode 0700, on another disk). The
private key stays offline; record the SHA-256 the command prints off the host, since the
restore asks for it. Schedule it daily. Setup, restore, drill:
[setup guide §9.11](docs/development/setup.md#911-back-up-and-restore). Tell your users
what a restore means: [user guide, Backups](docs/user/backups.md).

**Logs:** `docker compose logs api`. In this stack the API writes JSON lines of
level `warn` and above on stdout: one per error response, and security events
such as `"securityEvent":"resource_secret_iv_reuse"`, the IV collision SEC-001
Decision 4 asks you to alert on (`t_3dde3705`). No request URLs, bodies or
`Authorization` headers. Docker keeps the log with **no size limit** unless you
set rotation (`max-size`, `max-file`): see
[setup guide §9.9](docs/development/setup.md#99-logs).

Verified on 2026-12-31 against `master` at `fd9ccb9` (Docker Engine 29.8.0, Compose
v5.5.1): in a fresh clone, lines 2 to 5 gave a `.env` with a 44-character
`PRELOGIN_FAKE_KEY` and a 64-character `JWT_SECRET`, both services healthy, and
`/health` 200 over HTTPS on the LAN address. That host already ran the app on port
8443, so the run used port 28543, `-p pm-docs` and another network subnet
([setup guide §9.7](docs/development/setup.md#97-a-second-stack-on-the-same-host)).
Browser steps were not part of the check.

## Quick Start

A fresh-machine walkthrough. Verified on 2026-10-10 on Linux in a fresh clone of
`master` at `559ccd3`, with Node 22.23.3 and pnpm 9.12.0: dependency install took
about 1 min 41 s, and the whole walkthrough well under 10 minutes.

```bash
# 1. Clone
git clone https://github.com/zeldadil/password-manager.git
cd password-manager

# 2. Use the pinned Node version (reads .nvmrc -> 22)
nvm install && nvm use

# 3. Install dependencies (pnpm 9.12.0 via corepack, or: npx pnpm@9.12.0 install).
#    Needs the C/C++ toolchain (Prerequisites): better-sqlite3 is compiled here.
#    No root on a system-wide Node? Use a rootless pnpm route (Prerequisites).
corepack enable
pnpm install

# 4. Create the SQLite dev database schema (writes apps/services/api/dev.db)
pnpm --filter @password-manager/api migrate

# 5. Run the API and the Web UI together (watch mode)
pnpm dev
```

`pnpm dev` starts:

- the **API** on `http://127.0.0.1:3000`, and
- the **Web UI** (Vite) on `http://localhost:5173` (if 5173 is taken, Vite picks the
  next free port and prints the actual URL).

### Check that it works

In a second terminal (all values below are **synthetic**):

```bash
# API health -> {"status":"ok","version":"0.1.0",...}
curl http://127.0.0.1:3000/health

# pm-v1 prelogin -> HTTP 200 with salt, kdfParams, verifierSecret (for any identifier)
curl -X POST http://127.0.0.1:3000/auth/prelogin \
  -H 'content-type: application/json' \
  -d '{"identifier":"alice@example.test"}'
```

**Register and unlock need a pm-v1 client.** Since BE-OPB-5 the API never receives
the master password ([ADR-008](architecture/adr/ADR-008-auth-protocol-pm-v1.md)).
The real flow is:

1. `POST /auth/prelogin` with `{ identifier }` returns the account's `salt`,
   `kdfParams` and `verifierSecret`.
2. The client derives its keys from the master password: NFC, Argon2id, then
   HKDF-SHA256, then `authProof`. See
   [`packages/crypto/src/client-derivation.ts`](packages/crypto/src/client-derivation.ts).
3. `POST /auth/unlock` with `{ identifier, authProof }` (32 bytes, base64)
   returns the tokens plus `vaultKeyEncrypted`, `vaultKeyIv` and `vaultKeyTag`.
   The client unwraps the vault key locally. Every failure returns HTTP 401
   `{"error":"Invalid credentials"}`.

`curl` cannot run step 2: deriving `authProof` takes Argon2id and HKDF, which you
cannot do by hand. A legacy `{ email, masterPassword }` body gets HTTP 400
(`password fields are not accepted (pm-v1)`). The reference client flow is
`clientUnlock()` in
[`apps/services/api/tests/helpers/pm-v1-register.ts`](apps/services/api/tests/helpers/pm-v1-register.ts),
used by the API test suites. The Web UI runs the same flow in the browser
(`apps/web/src/auth/pmV1.ts`).

To get a token for `curl` checks, register a **test-only** account whose derived
values are random bytes. That is what the API tests do for suites that only need
tokens (`syntheticAccount()` in the same helper). The server treats these fields
as opaque bytes, so it accepts them. The account has **no master password**: no
real client can unlock it, and its "wrapped vault key" is random bytes that no key
unwraps. Verified on 2026-12-29 against `master` at `e607256`: register 201,
unlock 200, a wrong `authProof` 401, a legacy body 400.

```bash
# Test-only account: random bytes stand in for the client-derived values
AUTH_PROOF="$(openssl rand -base64 32)"
REGISTER_BODY="$(printf '{"email":"alice@example.test","username":"alice","kdfParams":{"algorithm":"argon2id","memory":65536,"iterations":3,"parallelism":4,"hashLength":32},"salt":"%s","verifierSecret":"%s","authProof":"%s","vaultKeyEncrypted":"%s","vaultKeyIv":"%s","vaultKeyTag":"%s"}' \
  "$(openssl rand -base64 16)" "$(openssl rand -base64 32)" "$AUTH_PROOF" \
  "$(openssl rand -base64 32)" "$(openssl rand -base64 12)" "$(openssl rand -base64 16)")"

# Register -> HTTP 201 with id, email, username, kdfParams
curl -X POST http://127.0.0.1:3000/auth/register \
  -H 'content-type: application/json' -d "$REGISTER_BODY"

# Unlock -> HTTP 200 with accessToken, refreshToken, expiresIn, tokenType "Bearer",
# vaultKeyEncrypted, vaultKeyIv, vaultKeyTag
curl -X POST http://127.0.0.1:3000/auth/unlock \
  -H 'content-type: application/json' \
  -d "{\"identifier\":\"alice@example.test\",\"authProof\":\"$AUTH_PROOF\"}"
```

`AUTH_PROOF` lives only in this shell. Run unlock from the same shell, or register
a new account with another email.

The OpenAPI document is served at `http://127.0.0.1:3000/openapi.json`.

**Web UI under `pnpm dev`.** The Vite dev server forwards the Web UI's API calls
(`/auth/*` and `/api/v1/*` on port 5173) to the API. The target is
`API_PROXY_TARGET` if set, else `http://HOST:PORT` (the API's own variables), else
`http://127.0.0.1:3000`.

**Use the app in the browser.** Open `http://localhost:5173/register` and fill in
**Email** (synthetic, for example `alice@example.test`), **Username**, **Master
password** and **Confirm master password**, then tick *"I understand that my
master password cannot be recovered"*. *Create account* stays disabled until all
of them are set. The page then goes to `/login` with *"Account created. Sign in to
unlock your vault."* Sign in there with the same email and master password. Key
derivation runs in the browser and takes a few seconds; meanwhile the page shows
*"Deriving your encryption key… This can take a few seconds."* The master
password is never sent to the API. You cannot use the test-only account above in
the browser, because it has no master password.
Details: [`docs/development/setup.md`](docs/development/setup.md) §7.3 and §8,
step 5.

### Configuration (optional)

The API needs no configuration for local development. It reads these environment
variables and falls back to the defaults shown:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | API listen port |
| `HOST` | `127.0.0.1` | API bind interface |
| `NODE_ENV` | `development` | `development` \| `test` \| `production` |
| `DATABASE_URL` | `./dev.db` | SQLite **file path**, relative to `apps/services/api` |
| `AUTO_LOCK_TIMEOUT_MS` | `900000` (15 min) | Auto-lock delay in milliseconds ([ADR-008](architecture/adr/ADR-008-auth-protocol-pm-v1.md) C §14): an integer from `60000` (1 min) to `3600000` (60 min). The delay runs from the unlock or the last extension (**Extend session**, a refresh); ordinary activity does not reset it. It is also the access-token lifetime (`expiresIn`), so the web banner counts down on the same delay. Unset or empty: 15 min. Any other value (not an integer, out of range) is refused at startup (exit 1, `[api] startup refused: AUTO_LOCK_TIMEOUT_MS …`). Read once at startup. |
| `JWT_SECRET` | built-in development fallback | Token signing secret. **Required when `NODE_ENV=production`**: without it the API refuses to start (exit 1, `[api] startup refused: JWT_SECRET must be set in production`). Generate it with `openssl rand -hex 32`. |
| `PRELOGIN_FAKE_KEY` | random key per process (outside production only) | Server secret for the fake parameters that `POST /auth/prelogin` returns for unknown accounts ([ADR-008](architecture/adr/ADR-008-auth-protocol-pm-v1.md) A §3.1.1). Standard padded base64 of exactly 32 bytes: generate it with `openssl rand -base64 32`. **Required when `NODE_ENV=production`**: without it the API refuses to start (exit 1). A malformed value is refused in every environment. Same handling as `JWT_SECRET`: env or secret store, never in the repo, never in logs. Details: [setup guide §3](docs/development/setup.md#3-environment-variables). |
| `TRUST_PROXY` | unset (no proxy trusted, `X-Forwarded-For` ignored) | Reverse proxies in front of the API ([ADR-008](architecture/adr/ADR-008-auth-protocol-pm-v1.md) C §11): a comma-separated list of their IP addresses or CIDR ranges, e.g. `127.0.0.1,10.0.0.0/8,fd00::/8`. When set, the client IP is the rightmost `X-Forwarded-For` entry that is not a listed proxy, and the per-IP limits on prelogin (20 requests per minute, A §6.3) and on register (20 requests per minute, `t_527182b2`) key on it. Leave it unset for direct exposure and in development. `true`, hop counts (`1`, `2`…), keywords such as `loopback`, dotted netmasks, empty entries, catch-all `/0` ranges (`0.0.0.0/0`, `::/0`) and anything else that is not an IP address or CIDR range are refused at startup in every environment (exit 1). In production, leaving it unset logs one warning at startup; the API still starts. Not a secret. Details: [setup guide §3](docs/development/setup.md#3-environment-variables). |
| `REGISTRATION_ENABLED` | unset (registration open) | Account registration, `POST /auth/register` (`t_527182b2`). Unset, empty or `true`: open to anyone who reaches the API. `false`: every registration gets a generic HTTP 403 (the standard 403 message, no reason). The value is trimmed and case-insensitive; any other value (`flase`, `yes`, `0`…) is refused at startup (exit 1). Read once at startup: restart the API after a change (Docker: `docker compose up -d`). While registration is open, it is limited to 20 requests per minute per client IP, then HTTP 429 with `Retry-After`: same client key as prelogin (`TRUST_PROXY`, IPv6 by /64), separate budget. When closed, every request gets the 403, never a 429. Not a secret. Details: [setup guide §9.10](docs/development/setup.md#910-close-registration-and-the-register-limit). |

The Web UI dev server (Vite) reads one more variable, only under `pnpm dev`:

| Variable | Default | Purpose |
|---|---|---|
| `API_PROXY_TARGET` | unset (then `http://HOST:PORT`, then `http://127.0.0.1:3000`) | API URL the Vite dev proxy forwards `/auth/*` and `/api/v1/*` to. Set it only when the API runs somewhere the API variables do not describe, e.g. `http://127.0.0.1:4000`. |

Nothing in the repository loads a `.env` / `.env.local` file automatically (no
dotenv, no `--env-file`). To override values from a file, copy
[`.env.example`](.env.example) and **export** its variables into your shell
from the repository root, then run the pnpm commands in that same shell:

```bash
cp .env.example .env.local        # edit .env.local (synthetic values only)
set -a; . ./.env.local; set +a    # export every variable defined in the file
pnpm --filter @password-manager/api migrate
pnpm dev
```

The exports only last for that shell session. For a one-off override, prefix the
command instead, e.g. `PORT=3001 pnpm dev`.

`DATABASE_URL` must be a plain file path such as `./dev.db` (the value in
`.env.example`), not a `file:` URL: `better-sqlite3` treats `file:./dev.db` as a
literal path and fails with *"Cannot open database because the directory does not
exist"*.

### Common commands

| Command | Purpose |
|---|---|
| `pnpm dev` | Run API + Web UI together (watch mode) |
| `pnpm build` | Build all workspaces |
| `pnpm lint` / `pnpm typecheck` | Lint and type-check all workspaces |
| `pnpm test` / `pnpm test:unit` | Run unit tests |
| `pnpm test:integration` | Run integration tests |
| `pnpm test:e2e` | Run Playwright end-to-end tests (`pnpm test:e2e:install` first) |
| `pnpm test:security` | Run security-focused tests |
| `pnpm scan:secrets` | Run a gitleaks secret scan (requires `gitleaks` on your `PATH`) |
| `pnpm --filter @password-manager/api migrate` | Apply database migrations |

For the full step-by-step development setup (environment variables, database,
migrations, verification checklist, troubleshooting, and what is still planned), see
[`docs/development/setup.md`](docs/development/setup.md).

## Security

This product stores user secrets. Every architectural and implementation decision is
gate-checked against the threat model.

- Threat model + crypto decisions: [SEC-001](architecture/adr/SEC-001-threat-model.md)
- Vault-key availability decision: [ADR-007](architecture/adr/ADR-007-vault-key-client-availability.md)
- Security overview and disclosure policy: [SECURITY.md](SECURITY.md)

**No real credentials, keys, or secrets are ever committed to this repository.** All
example values in this README are synthetic (`example.test` addresses, placeholder
passwords).

## Architecture Decision Records

| Record | Title | Status |
|---|---|---|
| [ADR-001](architecture/adr/ADR-001-functional-patterns-from-passbolt.md) | Functional patterns inspired by Passbolt | Accepted |
| [ADR-002](architecture/adr/ADR-002-overall-architecture.md) | Overall architecture | Proposed |
| [ADR-003](architecture/adr/ADR-003-data-model.md) | Data model | Proposed |
| [ADR-004](architecture/adr/ADR-004-api-contract.yaml) | API contract (OpenAPI 3.1) | No status line in file |
| [ADR-005](architecture/adr/ADR-005-extension-bridge-protocol.md) | Extension bridge protocol | Proposed |
| [ADR-006](architecture/adr/ADR-006-workspace-manifest-crypto-path.md) | Workspace manifest + crypto package path reconciliation | Proposed |
| [ADR-007](architecture/adr/ADR-007-vault-key-client-availability.md) | Vault key client availability | Accepted — Option B |
| [SEC-001](architecture/adr/SEC-001-threat-model.md) | Threat model + security gate | Signed (Architect) |

See [architecture/kanban/backlog.md](architecture/kanban/backlog.md) for the task graph.

## License

AGPLv3 is the intended license. The `LICENSE` file has **not been added yet**.

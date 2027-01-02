# Component diagram (pm-v1)

This page shows the major components of the password manager, the trust boundaries between them, and the
interfaces they use to talk to each other. It describes the **pm-v1** architecture: the client derives every key, and
the server stores only opaque ciphertext and an authentication verifier.

- **Verified against:** `master` at `415bf2a` (2026-12-30), by reading the code listed in
  [Sources](#sources).
- **Normative references:** [ADR-002](../../architecture/adr/ADR-002-overall-architecture.md) (overall
  architecture), [ADR-007](../../architecture/adr/ADR-007-vault-key-client-availability.md) (Option B: client-side
  key derivation), [ADR-008](../../architecture/adr/ADR-008-auth-protocol-pm-v1.md) (pm-v1 auth protocol; Part C
  overrides Parts A and B), [ADR-009](../../architecture/adr/ADR-009-browser-argon2id-library.md) (browser Argon2id),
  [ADR-010](../../architecture/adr/ADR-010-resource-secret-format.md) (resource secret format, status Proposed),
  [ADR-005](../../architecture/adr/ADR-005-extension-bridge-protocol.md) (extension bridge, planned).
- **Not on this page:** runtime data flows and hosting topology. Those are tracked by separate diagram cards.

If this page and an ADR disagree, the ADR wins. If this page and the code disagree, the code is the current state:
report the gap so the page can be fixed.

## Implemented and planned

Solid boxes and arrows exist on `master`. Dashed boxes and arrows are **planned**: they are decided in an ADR, but the
code does not exist yet.

| Component | Location | State on `master` |
|---|---|---|
| Web app | `apps/web` | Implemented: register, two-step unlock, lock and auto-lock, password change, vault list and search, folders, tags, password generator. |
| Crypto module, client entry | `packages/crypto` → `@password-manager/crypto/client` | Implemented: key derivation, vault-key wrap, unwrap and re-wrap, resource-secret encryption and decryption (`encryptResourceSecret` / `decryptResourceSecret`, ADR-010). |
| Backend API | `apps/services/api` | Implemented: `/auth/*`, `/api/v1/folders`, `/api/v1/resources`, `/api/v1/tags`, `/health`, `/openapi.json`. |
| Database | SQLite file through `better-sqlite3` and Drizzle ORM | Implemented, with migrations `0000` to `0005`. |
| Vault (logical) | Wrapped vault key in `users`, ciphertext in `resources` | Implemented as storage. The crypto module encrypts and decrypts secrets; the web reveal screen uses it, the create/edit screen is planned (see below). |
| Resource-secret encryption in the crypto module | `encryptResourceSecret` / `decryptResourceSecret` in `packages/crypto/src/resource-secret.ts`, exported by `@password-manager/crypto/client` (ADR-010 §8) | Implemented. The Node barrel does not export them, so the API cannot call them. |
| Client-chosen resource id | `POST /api/v1/resources` with a required `id` field (ADR-010 §5) | Implemented. The id must be a canonical lowercase UUID v4. An id that already exists returns 409. A `secretIv` already used in the same vault also returns 409 (unique index, migration `0005`). |
| Resource-secret reveal screen | `apps/web` (`ResourceDetailModal`) | Implemented (FE-003d, #195). Calls `decryptResourceSecret` with the resource id as AAD. |
| Resource-secret create and edit screen | `apps/web` | **Planned** (FE-003e). No web code calls `encryptResourceSecret` yet. |
| Browser extension | `apps/browser-firefox` | **Planned.** Only `manifest.json` (MV3) and `package.json` exist. No code. |
| Extension bridge | ADR-005 | **Planned.** |

## Overview

The six major components, grouped by trust boundary. Arrow labels name the primary interface.

```mermaid
flowchart TB
  user(["User"])

  subgraph DEVICE["Trust boundary: user device (Firefox)"]
    web["Web app<br/>apps/web<br/>React SPA"]
    crypto["Crypto module<br/>@password-manager/crypto/client<br/>Argon2id, HKDF, AES-256-GCM"]
    ext["Browser extension<br/>apps/browser-firefox<br/>MV3 (planned)"]
  end

  subgraph SERVER["Trust boundary: server host"]
    api["Backend API<br/>apps/services/api<br/>Fastify 5"]
  end

  subgraph DATA["Trust boundary: data at rest"]
    db[("Database<br/>SQLite")]
    vault[["Vault (logical)<br/>wrapped vault key +<br/>resource-secret ciphertext"]]
  end

  user -->|"master password<br/>typed, never sent"| web
  web -->|"in-process calls<br/>keys as CryptoKey"| crypto
  web -->|"HTTPS JSON<br/>/auth/* and /api/v1/*"| api
  api -->|"SQL<br/>better-sqlite3 + Drizzle"| db
  db --- vault

  ext -.->|"bridge messages<br/>ADR-005"| web
  ext -.->|"in-process calls"| crypto
  ext -.->|"HTTPS JSON"| api

  classDef planned stroke-dasharray: 5 5
  class ext planned
```

## Inside the user device

The web app and the crypto module. Everything in this diagram runs in the browser tab.

```mermaid
flowchart TB
  subgraph WEB["Web app: apps/web"]
    pages["Pages<br/>Register, Login, Unlock, Vault, Folders,<br/>Tags, Settings, ChangePassword, Generator"]
    authclient["pm-v1 auth client<br/>src/auth/pmV1.ts"]
    session["SessionProvider<br/>memory only: token pair +<br/>vault key (non-extractable CryptoKey)<br/>auto-lock after 15 min"]
    apiclient["ApiClient + in-memory TokenStore<br/>src/api/client.ts"]
    gen["Password generator<br/>local, no network"]
  end

  subgraph CRYPTO["Crypto module: @password-manager/crypto/client"]
    derive["deriveClientKeys<br/>Argon2id, HKDF-SHA256 split,<br/>authProof = HMAC-SHA256"]
    wrap["wrapVaultKey / unwrapVaultKey /<br/>rewrapVaultKey"]
    rsec["encryptResourceSecret /<br/>decryptResourceSecret<br/>ADR-010, AES-256-GCM"]
  end

  argon["argon2-browser 1.18.0<br/>WASM"]
  webcrypto["WebCrypto SubtleCrypto<br/>+ CSPRNG"]
  toapi(["to Backend API"])

  pages --> authclient
  pages --> apiclient
  pages --> gen
  authclient -->|"vault key"| session
  session -->|"access token"| apiclient
  authclient --> derive
  authclient --> wrap
  derive --> argon
  derive --> webcrypto
  wrap --> webcrypto
  pages -->|"reveal secret"| rsec
  pages -.->|"save secret<br/>(planned screen)"| rsec
  rsec --> webcrypto
  authclient -->|"/auth/*: authProof,<br/>wrapped vault key"| toapi
  apiclient -->|"/api/v1/*: Bearer JWT,<br/>ciphertext only"| toapi
```

## Inside the server host

The backend API and its database. Nothing in this diagram holds a vault key or runs a key derivation.

```mermaid
flowchart TB
  fromweb(["from Web app"])
  entry["Same-origin HTTP entry<br/>dev: Vite proxy (apps/web/dev-proxy.ts)<br/>prod: reverse proxy"]

  subgraph API["Backend API: apps/services/api"]
    mw["Envelope + error middleware<br/>ADR-004 envelope on /api/v1"]
    auth["Auth plugin /auth/*<br/>register, prelogin, unlock, lock,<br/>status, refresh, change-password"]
    verify["verifyProof<br/>HMAC(serverSalt, authProof)<br/>vs verifierHash, lockout"]
    guard["Auth guard<br/>HS256 JWT + token_gen check"]
    routes["Data routes /api/v1<br/>folders, resources, tags"]
    perms["Permissions service<br/>Read / Update / Owner,<br/>folder masks"]
    dal["Data access<br/>Drizzle ORM + better-sqlite3"]
  end

  db[("SQLite database<br/>users, vaults, resources, secrets,<br/>folders, tags, resource_tags, permissions,<br/>groups, group_members, sessions, refresh_tokens")]

  fromweb --> entry
  entry --> mw
  mw --> auth
  mw --> guard
  auth --> verify
  guard --> routes
  routes --> perms
  auth --> dal
  verify --> dal
  routes --> dal
  perms --> dal
  dal -->|"SQL"| db
```

## Trust boundaries

| Boundary | What is trusted inside it | What crosses it |
|---|---|---|
| User device | The master password, the Argon2id output, both HKDF keys and the unwrapped vault key. They exist in browser memory only and are never sent or stored. | Only `authProof`, the client-wrapped vault key, `verifierSecret` at registration, and ciphertext. |
| Server host | The JWT signing secret and the prelogin fake key (both from the environment). The API holds no vault key and runs no key derivation (ADR-008 C §8). | Opaque blobs to and from the database. Auth decisions back to the client. |
| Data at rest | Nothing secret in plaintext. A database leak exposes salts, KDF parameters, `verifierSecret`, `serverSalt`, `verifierHash` and ciphertext. ADR-008 A §5 states what an attacker can do with them. | SQL from the API only. |

## Components

### Web app (`apps/web`)

React single-page app. The user types the master password here, and here only.

- **Pages.** One page per route. `RegisterPage`, `LoginPage`/`UnlockPage` and `ChangePasswordPage` drive the pm-v1
  auth flows. `VaultPage`, `FoldersPage` and `TagsPage` call the data API.
- **pm-v1 auth client** (`src/auth/pmV1.ts`). Does the wire encoding (padded base64) and the HTTP calls to `/auth/*`.
  It holds no cryptographic construction of its own: every primitive is a call into the crypto module.
- **SessionProvider** (`src/auth/SessionProvider.tsx`). Holds the access token, the refresh token and the unwrapped
  vault key. The vault key is a non-extractable `CryptoKey`. Nothing is written to `localStorage`, `sessionStorage`
  or IndexedDB. The session locks 15 minutes after the last unlock or refresh (`AUTO_LOCK_TIMEOUT_MS`); other API
  calls do not reset this timer.
- **ApiClient** (`src/api/client.ts`). Calls `/api/v1/*` with relative URLs and a Bearer token, and unwraps the
  ADR-004 response envelope.
- **Password generator** (`src/generator/`). Runs locally and makes no network call.

### Crypto module (`packages/crypto`)

One package, three entry points with different audiences:

| Entry point | Used by | Contents |
|---|---|---|
| `@password-manager/crypto/client` | Web app (later the extension) | `deriveClientKeys`, `wrapVaultKey`, `unwrapVaultKey`, `rewrapVaultKey`, `encryptResourceSecret`, `decryptResourceSecret`, pm-v1 constants. Runs on WebCrypto and `argon2-browser`. |
| `@password-manager/crypto/kdf-params` | Web app | `KDF_PARAMS` (Argon2id m = 64 MiB, t = 3, p = 4, 32-byte output). No other code. |
| `@password-manager/crypto` (Node barrel) | API | The API imports only `KDF_PARAMS` from it. The barrel exports the Argon2id KDF parameters (`KDF_PARAMS`, the `StoredKdfParams` type, `ARGON2_VERSION`, `ARGON2_BROWSER_VERSION`) and the AES-256-GCM `encrypt`/`decrypt` primitives, nothing else: the server runs no key derivation (ADR-008 C §8), and t_5702439c removed the unused Node derivation, vault and JWT helpers. `packages/crypto/tests/server-barrel-surface.test.ts` pins this export list. |

The derivation chain is fixed by ADR-008 Part A §1: Argon2id over the NFC-normalized master password
(ADR-008 C §1), then two HKDF-SHA256 expansions with distinct `info` strings. The first output is the key that wraps
the vault key. The second is the auth verifier key, and `authProof = HMAC-SHA256(authVerifierKey, verifierSecret)`.

Two different keys are both called `vaultKey` in ADR-008. ADR-010 §1 separates them: the **HKDF key** only wraps and
unwraps; the **vault key** is a random 32-byte key drawn at registration. The vault key does not change when the
password changes, because a password change only re-wraps it (ADR-008 Part B §2).

### Backend API (`apps/services/api`)

Fastify 5 server, written in TypeScript. It is blind to secrets: it stores and returns ciphertext as opaque base64
and never decrypts anything.

- **Envelope and error middleware.** Wraps every `/api/v1` response in the ADR-004 envelope and turns every error,
  including 404 and validation failures, into an error envelope with no stack trace.
- **Auth plugin.** Registers the seven `/auth/*` routes. `verifyProof` (`src/auth/verify-proof.ts`) is shared by
  unlock and change-password. It checks `HMAC-SHA256(serverSalt, authProof)` against `verifierHash` with a
  constant-time comparison and applies the per-account failed-attempt lockout. `/auth/prelogin` also has a per-IP
  rate limit (20 requests per minute, ADR-008 A §6.3).
- **Auth guard.** Verifies the HS256 access JWT (`src/auth/jwt.ts`) and rejects any token whose `token_gen` is not
  the user's current one. A password change increments `token_gen`, which revokes every session at once
  (ADR-008 Part B §5).
- **Data routes.** CRUD for folders, resources and tags under `/api/v1`, with cursor pagination and `filter[]` search.
  `POST /api/v1/resources` takes the resource id from the client. Before schema validation it checks the id format
  and the decoded sizes of the secret fields (`src/routes/resource-body.ts`, ADR-010 §5 and §9).
- **Permissions service** (`src/services/permissions.ts`). Resolves the effective level (Read, Update or Owner) from
  ownership, direct grants and group grants, and applies folder permission masks at create or move time.
- **Data access.** Drizzle ORM over `better-sqlite3`. Migrations live in `apps/services/api/migrations/`.

### Database

A single SQLite file (`DATABASE_URL`, default `./dev.db`), opened with `PRAGMA foreign_keys = ON`. ADR-002 keeps a
later move to PostgreSQL possible; that move is not implemented.

### Vault (logical component)

The vault has no process of its own. It is the set of encrypted records that only the user's vault key can open:

- the **wrapped vault key**: `users.vault_key_encrypted`, `vault_key_iv`, `vault_key_tag`, written by the client at
  registration and replaced by the client at every password change;
- the **resource secrets**: `secretCiphertext`, `secretIv`, `secretTag` on each resource, plus the opt-in encrypted
  metadata (ADR-003). The ciphertext is AES-256-GCM under the vault key, with the resource id in the AAD
  (ADR-010 §4). The `secrets` table is reserved for per-user copies for future sharing; no route reads or writes it;
- the **unlocked vault key**: present only in `SessionProvider` memory while the session is unlocked.

### Browser extension (`apps/browser-firefox`), planned

A Firefox Manifest V3 extension for credential capture and controlled autofill. Today only the manifest scaffold
exists (permissions `activeTab`, `scripting`, `storage`). ADR-005 defines the bridge between the extension and the web
app. ADR-008 Part A §1 allows the extension to run the same client derivation as the web app. The dashed arrows show
these intended interfaces; none of them is implemented.

## Primary interfaces

| Interface | Between | Protocol | Carries | State |
|---|---|---|---|---|
| `/auth/register`, `/auth/prelogin`, `/auth/unlock`, `/auth/change-password` | pm-v1 auth client → API | HTTPS JSON | `identifier`, `authProof`, `verifierSecret`, salt and KDF parameters, wrapped vault key. Never the master password. | Implemented |
| `/auth/lock`, `/auth/status` | Web app → API | HTTPS JSON, Bearer JWT | Session state | Implemented |
| `/auth/refresh` | Web app → API | HTTPS JSON, refresh token in the body | New token pair | Implemented |
| `/api/v1/folders`, `/api/v1/resources`, `/api/v1/tags` | ApiClient → API | HTTPS JSON, Bearer JWT, ADR-004 envelope | Resource rows with secret ciphertext as opaque base64 | Implemented |
| `/health`, `/openapi.json` | Operators and tools → API | HTTP JSON | Liveness, OpenAPI contract | Implemented |
| `@password-manager/crypto/client` | Web app → crypto module | In-process TypeScript calls | Keys as `CryptoKey`, byte buffers | Implemented (the reveal screen calls `decryptResourceSecret`; the create/edit screen that will call `encryptResourceSecret` is planned) |
| SQL | API data access → SQLite | `better-sqlite3`, in-process | Rows; crypto material as BLOBs | Implemented |
| Extension bridge | Extension ↔ web app | ADR-005 messages | Lock state, autofill requests | Planned |

## Sources

Code read on `master` at `6d871dd`:

- `apps/web/src/auth/pmV1.ts`, `apps/web/src/auth/SessionProvider.tsx`, `apps/web/src/api/tokenStore.ts`,
  `apps/web/src/api/client.ts`, `apps/web/src/pages/VaultPage.tsx`, `apps/web/src/pages/ResourcePage.tsx`,
  `apps/web/src/constants.ts`, `apps/web/dev-proxy.ts`
- `packages/crypto/package.json` (exports map), `packages/crypto/src/index.ts`,
  `packages/crypto/src/client-derivation.ts`, `packages/crypto/src/resource-secret.ts`
- `apps/services/api/src/server.ts`, `apps/services/api/src/auth/index.ts`,
  `apps/services/api/src/auth/verify-proof.ts`, `apps/services/api/src/auth/jwt.ts`,
  `apps/services/api/src/auth/lock.ts`, `apps/services/api/src/auth/prelogin.ts`,
  `apps/services/api/src/routes/resources.ts`, `apps/services/api/src/routes/resource-body.ts`,
  `apps/services/api/src/db.ts`, `apps/services/api/src/schema.ts`,
  `apps/services/api/migrations/0005_be_res2_resource_iv_unique.sql`
- `apps/browser-firefox/manifest.json`, `apps/browser-firefox/package.json`

# Data flow diagram (pm-v1)

This page shows how secrets and user data move through the password manager. It follows one resource secret through
its whole life: capture, encryption, the API, storage, retrieval, decryption, and finally autofill or reveal. It also
shows where the vault key comes from, because every encryption and decryption step depends on it. Trust boundaries and
encryption zones are marked on every diagram.

- **Verified against:** `master` at `d62460d` (2026-12-30), by reading the code listed in [Sources](#sources).
- **Normative references:** [SEC-001](../../architecture/adr/SEC-001-threat-model.md) (threat model),
  [ADR-007](../../architecture/adr/ADR-007-vault-key-client-availability.md) (Option B: keys derived in the client),
  [ADR-008](../../architecture/adr/ADR-008-auth-protocol-pm-v1.md) (pm-v1 auth protocol; Part C overrides Parts A and
  B), [ADR-010](../../architecture/adr/ADR-010-resource-secret-format.md) (resource secret format, status Proposed),
  [ADR-005](../../architecture/adr/ADR-005-extension-bridge-protocol.md) (extension bridge and autofill, status
  Proposed, not implemented).
- **Related page:** the [component diagram](component-diagram.md) names the components used here. Hosting topology and
  TLS termination points belong to the deployment diagram, which is a separate card.

If this page and an ADR disagree, the ADR wins. If this page and the code disagree, the code is the current state:
report the gap so the page can be fixed. Where SEC-001 still describes the server-side unlock that pm-v1 replaced, this
page follows ADR-007 and ADR-008 (see [Open questions](#open-questions)).

## How to read the diagrams

- **Solid** boxes and arrows exist on `master`. **Dashed** boxes and arrows are **planned**: an ADR or a card defines
  them, but the code does not exist yet.
- **Trust boundaries** are drawn as outlined groups and named "TB1" to "TB5" (see [Trust boundaries](#trust-boundaries)).
- **Encryption zones** are shown by colour:
  - red: **plaintext zone**, where a secret exists in clear (client memory only);
  - green: **ciphertext zone**, where only AES-256-GCM ciphertext of a secret exists;
  - grey: **outside the app**, where the app no longer controls the plaintext (the page DOM after a fill, the system
    clipboard).

## Implemented and planned

| Step | What happens | State on `master` |
|---|---|---|
| 0. Key availability | Two-step pm-v1 unlock in the web app. The client unwraps the vault key and holds it in memory. | Implemented (web app). The extension's own unlock (BR-002b) is planned. |
| 1. Capture | The user types a new secret in the web app create/edit screen, or the extension captures it from a login form. | **Planned.** Web create/edit is FE-003e. Extension capture has no ADR yet (see [Open questions](#open-questions)). |
| 2. Encrypt | `encryptResourceSecret(vaultKey, resourceId, payload)` in `@password-manager/crypto/client`. | The function is implemented (#191). No web or extension code calls it yet. |
| 3. Send to the API | `POST /api/v1/resources` (create) or `PATCH /api/v1/resources/:id` (edit), ciphertext as base64. | The API routes are implemented, with the client-chosen id (#193). The client callers are planned (FE-003e). |
| 4. Store | Size checks, IV uniqueness per vault, then the row is written to SQLite with the secret as BLOBs. | Implemented. |
| 5. Retrieve | `GET /api/v1/resources/:id` returns the ciphertext as base64. | Implemented. |
| 6. Decrypt | `decryptResourceSecret(vaultKey, resourceId, blob)`. | Implemented, called by the web reveal screen (`ResourceDetailModal`, FE-003d, #195). |
| 7a. Reveal or copy | The web app shows the password on Reveal, or writes it to the clipboard on Copy password. | Implemented (FE-003d). |
| 7b. Autofill | The extension background worker sends `{username, password}` to the content script, which fills the form on a user click. | **Planned** (ADR-005 §5, BR-003). Only the extension manifest exists. |

## End-to-end overview

The seven steps of one resource secret, grouped by trust boundary and coloured by encryption zone. Numbers match the
table above.

```mermaid
flowchart LR
  user(["User"])
  site(["Third-party login page<br/>untrusted DOM"])

  subgraph TB1["TB1: user device, web app origin (Firefox tab)"]
    form["1. Create / edit screen<br/>apps/web (planned, FE-003e)"]
    vk["Vault key<br/>non-extractable CryptoKey<br/>SessionProvider memory only"]
    enc["2. encryptResourceSecret<br/>AES-256-GCM, fresh 12-byte IV<br/>AAD = pm-v1/resource-secret/ + id"]
    dec["6. decryptResourceSecret<br/>tag check, one generic error"]
    reveal["7a. Reveal / Copy password<br/>ResourceDetailModal"]
  end

  subgraph TB2["TB2: user device, extension context (planned)"]
    cs["Content script<br/>runs inside the page"]
    bg["Background worker<br/>own unlock, vault key in memory"]
  end

  subgraph TB3["TB3: network"]
    tls["HTTPS in production<br/>dev: HTTP on loopback via Vite proxy"]
  end

  subgraph TB4["TB4: server host"]
    api["Backend API<br/>3. POST / PATCH /api/v1/resources<br/>5. GET /api/v1/resources/:id<br/>never decrypts"]
  end

  subgraph TB5["TB5: data at rest"]
    db[("4. SQLite<br/>resources.secret_ciphertext / iv / tag<br/>as BLOBs")]
  end

  clip(["System clipboard"])

  user -->|"types secret"| form
  site -.->|"1. capture (planned, no ADR)"| cs
  cs -.->|"captured values"| bg
  form -.->|"payload v1"| enc
  vk --> enc
  vk --> dec
  enc -.->|"ciphertext, iv, tag<br/>(client caller planned)"| tls
  bg -.->|"ciphertext only"| tls
  tls --> api
  api -->|"SQL, BLOBs"| db
  db -->|"row"| api
  api -->|"base64 blobs"| tls
  tls --> dec
  dec -->|"payload v1"| reveal
  reveal -->|"shown on Reveal"| user
  reveal -->|"Copy password"| clip
  tls -.->|"ciphertext"| bg
  bg -.->|"7b. username + password only"| cs
  cs -.->|"fill on user click"| site

  classDef plain fill:#fde2e2,stroke:#c0392b,color:#000
  classDef cipher fill:#e2f5e9,stroke:#1e8449,color:#000
  classDef outside fill:#eeeeee,stroke:#666666,color:#000
  classDef planned stroke-dasharray: 5 5
  class form,vk,enc,dec,reveal,cs,bg plain
  class tls,api,db cipher
  class site,clip outside
  class form,cs,bg planned
```

What the colours mean for each box:

- **Plaintext zone (red).** The secret, or the key that opens it, exists in clear here. Every red box is inside TB1 or
  TB2, in browser memory. Nothing in a red box is written to `localStorage`, `sessionStorage`, IndexedDB or a cookie.
- **Ciphertext zone (green).** Only the AES-256-GCM ciphertext, the IV and the tag of a secret exist here. The API
  checks their sizes and stores them, and never holds a key that could open them (ADR-008 C §8).
- **Outside the app (grey).** After a fill or a copy, the plaintext sits in the page DOM or the system clipboard. The
  app cannot protect it there.

## Where the vault key comes from

Steps 2 and 6 need the unwrapped vault key. This sequence shows how the web app gets it at unlock (ADR-008 A §3) and
what crosses each boundary. The master password and every derived key stay inside TB1.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  box rgb(253,226,226) TB1: user device, plaintext zone
    participant W as Web app (pmV1.ts, SessionProvider)
    participant C as crypto/client
  end
  box rgb(226,245,233) TB4 / TB5: server host and data at rest, ciphertext zone
    participant A as Backend API (/auth/*)
    participant D as SQLite (users)
  end

  U->>W: identifier + master password (typed, never sent)
  W->>A: POST /auth/prelogin { identifier }
  A->>D: read salt, kdfParams, verifierSecret
  A-->>W: salt, kdfParams, verifierSecret (fake but stable values for an unknown account)
  W->>C: deriveClientKeys(password, salt, verifierSecret)
  Note over C: NFC, Argon2id (64 MiB, t=3, p=4),<br/>HKDF-SHA256 split into the wrapping key<br/>and authVerifierKey, authProof = HMAC
  C-->>W: wrapping key (CryptoKey), authProof
  W->>A: POST /auth/unlock { identifier, authProof }
  A->>D: read serverSalt, verifierHash, lockout state
  Note over A: HMAC(serverSalt, authProof) compared with<br/>verifierHash in constant time. authProof is not stored.
  A-->>W: access JWT, refresh token, wrapped vault key (ciphertext, iv, tag)
  W->>C: unwrapVaultKey(wrapping key, wrapped vault key)
  C-->>W: vault key (non-extractable CryptoKey)
  Note over W: Held in memory only. Dropped on lock, sign-out,<br/>expiry, and 15 min after the last unlock or refresh.<br/>A token refresh keeps it.
```

At registration the client draws the vault key as 32 random bytes, wraps it, and sends only the wrapped form with the
salt, `verifierSecret` and `authProof` (`POST /auth/register`). A password change re-wraps the same vault key on the
client and sends the new wrapped form in one request (`POST /auth/change-password`, ADR-008 C §6). The vault key itself
never changes, so stored resource secrets stay readable after a password change (ADR-010 §1).

## Save path: capture, encrypt, send, store

Steps 1 to 4. The API side is implemented; the client side is planned (FE-003e for the web app, no card or ADR yet for
extension capture).

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  box rgb(253,226,226) TB1: user device, plaintext zone
    participant F as Create / edit screen (planned)
    participant C as crypto/client
  end
  box rgb(226,245,233) TB4: server host, ciphertext zone
    participant A as Backend API
  end
  box rgb(226,245,233) TB5: data at rest, ciphertext zone
    participant D as SQLite (resources)
  end

  U->>F: name, username, URI, password
  F->>F: id = crypto.randomUUID() (canonical lowercase v4)
  F->>C: encryptResourceSecret(vaultKey, id, { v: 1, password })
  Note over C: Fresh 12-byte IV. AAD = "pm-v1/resource-secret/" + id.<br/>Output split: last 16 bytes = tag.
  C-->>F: secretCiphertext, secretIv, secretTag
  F->>A: POST /api/v1/resources { id, name, username, uri, secretCiphertext, secretIv, secretTag } (Bearer JWT)
  Note over A: Strict base64 decode. iv = 12 bytes, tag = 16 bytes,<br/>ciphertext at least 1 byte, else 400.<br/>Malformed id: 400. Existing id: 409.
  A->>D: INSERT resource (secret as BLOBs)
  alt secretIv already used in this vault
    D-->>A: unique index uq_resources_vault_secret_iv violated
    A-->>F: 409 (logged as a security event, no secret material)
  else stored
    A-->>F: 201, resource with the ciphertext as base64
  end
```

An edit follows the same path with `PATCH /api/v1/resources/:id`. Every re-encryption draws a new IV (ADR-010 §2).

## Retrieval path: retrieve, decrypt, reveal or autofill

Steps 5 to 7. Reveal and copy in the web app are implemented. Autofill through the extension is planned; its order of
steps is fixed by ADR-005 §5.1.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  box rgb(238,238,238) Outside the app
    participant P as Third-party page DOM
  end
  box rgb(253,226,226) TB2: extension context, plaintext zone (planned)
    participant CS as Content script
    participant BG as Background worker
  end
  box rgb(253,226,226) TB1: web app origin, plaintext zone
    participant M as ResourceDetailModal
    participant C as crypto/client
  end
  box rgb(226,245,233) TB4 / TB5: server and data at rest, ciphertext zone
    participant A as Backend API + SQLite
  end

  rect rgb(255,250,240)
    Note over U,A: Implemented: web reveal and copy (FE-003d)
    U->>M: click Reveal or Copy password
    M->>A: GET /api/v1/resources/:id (Bearer JWT, permission Read or higher)
    A-->>M: secretCiphertext, secretIv, secretTag (base64)
    M->>C: decryptResourceSecret(vaultKey, id, blob)
    Note over C: Tag check with AAD = "pm-v1/resource-secret/" + id.<br/>Any failure: one generic "decryption failed".
    C-->>M: { v: 1, password }
    M-->>U: password shown (Reveal) or written to the clipboard (Copy)
    Note over M: Plaintext kept in component state only. Dropped on Hide,<br/>on close, and when the vault key goes away.
  end

  rect rgb(245,245,255)
    Note over U,A: Planned: extension autofill (ADR-005 §5.1, BR-003)
    CS->>P: detect a login form, show an icon
    U->>BG: click the icon, choose a credential in the popup
    BG->>A: GET resource (extension's own JWT session)
    A-->>BG: ciphertext, iv, tag
    BG->>BG: decrypt with its own in-memory vault key
    BG->>CS: { username, password } only, never the full secret object
    CS->>P: fill the fields on this user action
    Note over CS: Pair cleared after the fill. Never persisted.
  end
```

The extension never receives the vault key, a token or ciphertext through the bridge. It authenticates to the API with
its own session (ADR-005 §4.2 and §6). The optional web-mediated path (`AUTOFILL_REQUEST` and `AUTOFILL_RESPONSE`,
ADR-005 §5.2) carries only the `{username, password}` pair, sent on an explicit user action.

## Trust boundaries

| Boundary | What is trusted inside it | What crosses it |
|---|---|---|
| TB1: user device, web app origin | The master password, the Argon2id output, both HKDF keys, the unwrapped vault key and every decrypted secret. They exist in browser memory only. | Out: `authProof`, the wrapped vault key, `verifierSecret` and salt at registration, resource ciphertext, plaintext metadata, tokens. Out to the user: a revealed or copied password. |
| TB2: user device, extension context (planned) | The background worker holds its own vault key in memory (ADR-005 §4.3). The content script runs inside the third-party page and is trusted with nothing but the pair it fills. | Background to content script: one `{username, password}` pair per fill. Bridge to TB1: lock state and autofill orchestration only, with origin checks on both sides (ADR-005 §3). |
| TB3: network | Nothing. In production every request goes over HTTPS through a reverse proxy; in development the Vite proxy forwards to the API on loopback over HTTP. | Resource ciphertext (already encrypted before it leaves TB1), plaintext metadata, `authProof`, tokens. TLS protects the metadata and the tokens; the secret does not depend on it. |
| TB4: server host | The JWT signing secret and `preloginFakeKey`, both from the environment. The API runs no key derivation and holds no vault key (ADR-008 C §8). | Opaque blobs to and from the database; auth decisions back to the client. |
| TB5: data at rest | Nothing secret in plaintext. A database leak exposes salts, KDF parameters, `verifierSecret`, `serverSalt`, `verifierHash`, the wrapped vault key, resource ciphertext and plaintext metadata. ADR-008 A §5 states what an attacker can do with them. | SQL from the API only. |

## Encryption zones

| Zone | Where | What exists there | Protection |
|---|---|---|---|
| Plaintext zone | TB1 browser memory (today); TB2 background worker and content script (planned) | Master password, derived keys, vault key, decrypted `{ v: 1, password }` payload, the autofill pair | Memory only. The vault key is a non-extractable `CryptoKey`. Lock, sign-out, expiry and the 15-minute auto-lock drop it. JavaScript strings cannot be zeroed: SEC-001 D6 accepts this limit. |
| Ciphertext zone | TB3 in transit, TB4 API, TB5 SQLite | `secretCiphertext`, `secretIv`, `secretTag`; the wrapped vault key | AES-256-GCM under the vault key, AAD bound to the resource id (ADR-010 §4). The wrapped vault key is AES-256-GCM under the HKDF wrapping key. The server cannot decrypt either. |
| Not encrypted by the app | TB3, TB4, TB5 | Resource name, username, URI, description, folder and tag names; resource ids; access and refresh tokens in transit | TLS in transit (production). At rest only database access control. The database stores a hash of each refresh token, not the token. |
| Outside the app | Third-party page DOM, system clipboard | A filled or copied password | None from the app once the value is handed over. |

The API also accepts opt-in encrypted metadata per resource (`metadataEncrypted`, ADR-003): when it is set, the server
stores and returns only the metadata ciphertext. No client code on `master` produces encrypted metadata, so in practice
all metadata is plaintext today.

## Data inventory

| Data item | Created by | Travels | Stored | Zone |
|---|---|---|---|---|
| Master password | User | Never leaves TB1 | Never | Plaintext, memory only |
| Argon2id output, HKDF wrapping key, `authVerifierKey` | Client (`deriveClientKeys`) | Never leaves TB1 | Never | Plaintext, memory only |
| `authProof` | Client | `/auth/register`, `/auth/unlock`, `/auth/change-password` bodies | Never: the server HMACs it into `verifierHash` and discards it | Sent over TLS |
| `verifierSecret`, salt, KDF parameters | Client at registration | Registration body; prelogin response | `users`, in clear (not confidential, ADR-008 A §1.3) | Not encrypted |
| `serverSalt`, `verifierHash` | Server | Never sent | `users` | Not encrypted, server only |
| Vault key (unwrapped) | Client at registration (32 random bytes) | Never sent | Never; `SessionProvider` memory while unlocked | Plaintext, memory only |
| Wrapped vault key | Client | Registration and change-password bodies; unlock response | `users.vault_key_encrypted`, `vault_key_iv`, `vault_key_tag` | Ciphertext |
| Resource secret `{ v: 1, password }` | User (capture) | Never sent in clear | Never in clear | Plaintext, memory only |
| `secretCiphertext`, `secretIv`, `secretTag` | Client (`encryptResourceSecret`) | `/api/v1/resources` bodies and responses, base64 | `resources`, BLOBs | Ciphertext |
| Resource id | Client (`crypto.randomUUID()`) | Create body, URLs | `resources.id` | Not encrypted; also the AAD |
| Name, username, URI, description | User | `/api/v1/resources` bodies and responses | `resources`, text | Not encrypted (default) |
| Access JWT, refresh token | Server at unlock and refresh | Responses; `Authorization` header; refresh token in the `/auth/refresh` body | Client: memory only. Server: a hash of the refresh token | TLS in transit |
| Autofill pair `{username, password}` (planned) | Background worker after decryption | Background worker to content script | Never; cleared after the fill | Plaintext, then outside the app |

## Open questions

These gaps came up while drawing the flows. They are product or architecture decisions, so this page does not settle
them. They are raised to `architect` on the card.

1. **Extension capture has no specified flow.** PROJECT_BRIEF lists "controlled capture" for Phase 2, and the component
   diagram names it, but no ADR describes how a credential captured from a form reaches `encryptResourceSecret` and
   `POST /api/v1/resources`. ADR-005 covers autofill only. Step 1 for the extension is therefore drawn dashed and
   marked "no ADR".
2. **SEC-001 D3, D6 and D9 still describe the pre-pm-v1 design.** D3 and D6 say the server runs the KDF and holds the
   vault key; ADR-007 Option B and ADR-008 replaced that. D9 says the extension performs no cryptography and may
   receive the vault key from the web app, while ADR-005 §5.1 and §6, ADR-008 A §1 and ADR-010 §8 have the extension
   decrypt with its own vault key and forbid the vault key on the bridge. This page follows the later ADRs.
3. **TLS termination is not in the repository.** The web app calls the API with relative URLs and expects a reverse
   proxy in production (`apps/web/dev-proxy.ts`). Where TLS ends, and how the proxy reaches the API, is for the
   deployment diagram.

## Sources

Code read on `master` at `d62460d`:

- `apps/web/src/auth/pmV1.ts`, `apps/web/src/auth/SessionProvider.tsx`, `apps/web/src/api/tokenStore.ts`,
  `apps/web/src/components/ResourceDetailModal.tsx`, `apps/web/dev-proxy.ts`
- `packages/crypto/src/client-derivation.ts`, `packages/crypto/src/resource-secret.ts`
- `apps/services/api/src/routes/resources.ts`, `apps/services/api/src/schema.ts`,
  `apps/services/api/src/auth/jwt.ts`, `apps/services/api/src/auth/prelogin.ts`,
  `apps/services/api/src/auth/change-password.ts`, `apps/services/api/src/config.ts`
- `apps/browser-firefox/manifest.json`

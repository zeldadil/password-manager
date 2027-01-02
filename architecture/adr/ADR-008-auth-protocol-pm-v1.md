# ADR-008: Authentication Protocol pm-v1 (Option B)

**Status:** Accepted (2026-12-29)
**Dates:** 2026-10-03 (unified spec) · 2026-10-04 (password change) · 2026-11-03 (open questions decided) ·
2026-12-29 (accepted, implementation released)
**Author:** Architect
**Decision-Makers:** Architect (design) + QA (independent review) + project owner (approval, delegated to
Architect on 2026-11-03 and 2026-12-29)
**References:** ADR-007 (Option B, accepted); SEC-001 Decisions 1–3; kanban `t_aeccec51` (unified spec,
QA pass, attachment 136), `t_8f551794` (password change, QA review `t_ce76ba78`), `t_7c0ce425`
(key separation, QA review `t_6b1528aa`), `t_3f1b0521` (human gate: approval comment #936, closed
2026-12-29)

---

## Why this file exists

The protocol was designed, reviewed and approved on the Kanban board, but its normative text only lived in
two card attachments. Implementation cards need a stable reference inside the repository. Parts A and B
below are copied verbatim from those attachments (architect-authored); only the heading levels changed, plus
one colon replaced by a dash in A §3.1.1 (the `preloginFakeKey` handling sentence) to avoid a gitleaks
false positive on the word "secret" followed by a separator.
**Part C is normative and overrides Parts A and B wherever they differ.** Statements in A and B such as
"Design only", "pending approval" or "still open" are historical: Part C records how each was settled.

## Part C — Decisions and amendments (normative)

1. **Unicode normalization (overrides A §1.4).** The client applies NFC (Unicode Normalization Form C)
   only — not the full RFC 8265 OpaqueString profile — to the master password before Argon2id, at
   registration, unlock and password change. It is frozen in
   `pm-v1`: changing it requires a new protocol version. A test vector with the same password in NFC and
   NFD form must derive identical keys.
2. **`preloginFakeKey` lifecycle (A §7, question 1).** No scheduled rotation. Rotate only on suspected
   compromise, recorded as a security incident.
3. **Browser Argon2id library (A §7, question 3).** `argon2-browser`, exact version pinned, with a
   permanent conformance test in CI (kanban `t_d31b31ee`); `hash-wasm` is the documented fallback.
4. **Recovery kit (A §7, question 4).** Out of V1 (SEC-001: "Recovery: Post-MVP"). The `recovery_kit_*`
   columns stay NULL.
5. **HKDF salt in password change (clarifies B §1–§3).** Every HKDF call uses `salt = user.salt`, exactly
   as in A §1.2. Part B leaves the salt argument out for brevity; that is not a different construction.
6. **Password change is one request (clarifies B §1–§2).** `POST /auth/change-password` carries, in a
   single body: `identifier`, `oldAuthProof`, `newVerifierSecret`, `newAuthProof`, `newVaultKeyEncrypted`,
   `newVaultKeyIv`, `newVaultKeyTag`. The server verifies `oldAuthProof` first, then applies every update
   in one transaction (B §4). There is no second "continuation" request.
7. **Mobile Safari.** The release-blocking phone test could not be run (no device available). The risk is
   carried by the release card `t_bf583105`; development is not blocked by it.
8. **Server-side derivation is removed.** The server runs no Argon2id on any auth path and never calls
   `unlockVaultKey()`. `burnDummyKdf()` is removed together with the old unlock flow.
9. **Fourth new column `token_gen` (reconciles A §4.2 with B §5).** A §4.2 lists the three verifier
   columns. Part B adds `token_gen INTEGER NOT NULL DEFAULT 0` to `users` for immediate session revocation.
   Both migrations are additive; `token_gen` ships with the password-change implementation, not with
   registration/unlock.
10. **Current password checked locally at password change (amends B §1, decision t_09a57d85).** The client must
    open the wrapped vault key with the old HKDF key before it can build the single request of C §6. A wrong current
    password therefore fails locally on the AES-GCM tag, and no `/auth/change-password` request is sent, so the
    server-side lockout of §6 does not count these guesses. To bound them, the client locks the session after
    **3 consecutive local failures** on the change form; the user must unlock again, and unlock is counted by the
    server (§6). The counter lives in memory only and resets on success or on a new unlock. If the reply to
    `/auth/change-password` is lost or malformed after the request was sent, the client reports an unknown outcome
    (not a failure) and locks the session: unlocking with the new password, or else the old one, settles it. No
    "deliberate failure" request is defined, because that would need a body no ADR specifies.
11. **Client IP behind a reverse proxy (clarifies A §6.3, decision t_801ef085).** The per-IP prelogin bucket
    keys on the real client address, not on the socket peer. The API reads an optional setting `TRUST_PROXY`:
    a comma-separated list of the IP addresses or CIDR ranges of the reverse proxies in front of it. Unset or empty
    means no proxy is trusted and `X-Forwarded-For` is ignored (direct exposure, development). Otherwise the list
    is passed to Fastify `trustProxy`, so `request.ip` is the first address not owned by a listed proxy, counted
    from the right of `X-Forwarded-For` (the nearest hop first); the leftmost entries are client-controlled and are
    never used. The value `true` and hop counts are not accepted: they would let any client that reaches the API
    directly pick its own address with a forged header. Bucket key: an IPv4-mapped IPv6 address (`::ffff:0:0/96`,
    which Node reports for IPv4 clients on a dual-stack socket) is first converted to its IPv4 form, and an IPv4
    address is keyed as is. Only native IPv6 addresses are keyed by their /64 prefix, so rotating addresses inside
    one allocation does not reset the bucket. In production with `TRUST_PROXY` unset, the API logs one warning at
    startup, because every client behind an untrusted proxy would share one bucket.
12. **Identifier hygiene at registration (clarifies A §2.1 and A §3.2, decision t_81f9fca6).** A §3.2 looks a user
    up by one `identifier` that may be an email or a username, so the two namespaces must never overlap. A username
    must not contain `@`; registration rejects one with 400 on `/username`. Email and username are trimmed before
    validation and storage, and both are stored in lowercase, as the username already is today. The lookup is
    unchanged: A §3.1.1 trims and lowercases the whole identifier, so it finds what registration stored. An email
    longer than 254 characters is rejected with 400 on `/email`. `vaultKeyEncrypted` is exactly 32 bytes after
    decoding, the size of the random vault key (A §2.1). Existing development accounts that break these rules are
    test data and are not migrated.
13. **Refresh token reuse detection (clarifies ADR-004 `POST /auth/refresh`, decision t_b2f8021e, security review
    t_72879f5b, checklist AUTH-10).** Each unlock starts one session, the token family. Each successful refresh
    replaces the family's refresh token.
    - The server keeps a record of every token it has **replaced** (its hash only, never the token), bound to the
      session, until the session ends.
    - A request that presents a replaced token is a **replay**: either the token was stolen, or the legitimate client
      and an attacker are both using it. The server then:
      - revokes the whole session atomically, so the current refresh token and every access token of that session
        stop working (through the same mechanism as a logout of that session);
      - logs one security event `refresh_token_reuse` with the session id and client IP, without any token, hash or
        secret (SEC-001 Vector 4);
      - answers **exactly the 401 of a never-issued token**: the same status and a byte-identical body ("Invalid
        refresh token" on `master`), not the "revoked or expired" body, so the response does not confirm to an
        attacker that the stolen token was genuine.
    - Other sessions of the same user are not touched: a replay proves the theft of one family, not of the password.
    - A token the server never issued, or one from an already revoked session, gets the plain 401, with no event.
    - **A lost reply counts as a replay.** The client sends `/auth/refresh`, the server rotates, the reply is lost, and
      the client retries with the old token: the session is revoked and the user unlocks again. This is fail-safe and
      accepted. The web client already does single-flight refresh, so concurrent requests in one tab do not trigger
      it. If tabs ever share one session, they must share the refresh too, or this rule logs them out.
    - The records of replaced tokens are deleted when their session ends, is revoked, or expires, so the table does
      not grow without bound.
    - Implementation: t_b2f8021e. Tests:
      - a replay revokes the session and its access token;
      - the replay's 401 body is byte-identical to the body for an unknown token;
      - the event is logged without secrets, and other sessions keep working;
      - records are purged at session end;
      - a mutant that skips the revocation turns a test red.
14. **Session lifetime and the auto-lock delay (clarifies A §3 `expiresIn` and SEC-001 "Auto-lock", decision
    t_d4f78c48).** Found by qa on t_d09c94a9: the access-token lifetime is fixed at 900 s while the operator setting
    `AUTO_LOCK_TIMEOUT_MS` only drives the server's session check, so the client's warning banner follows the wrong
    clock when the operator changes the delay.
    - **One delay.** The access-token lifetime, the `expiresIn` returned by unlock and refresh, and the server's
      session check all use `AUTO_LOCK_TIMEOUT_MS`. The `expiresIn: 900` of A §3 is the default value, not a
      constant.
    - **Bounds.** `AUTO_LOCK_TIMEOUT_MS` must be an integer from 60 000 (1 min) to 3 600 000 (60 min). The API
      refuses to start on a value outside this range or not a number, and names the variable. Today an invalid
      value silently falls back to 15 min; a security setting must not change without a visible error.
    - **What resets the delay.** The session ends `AUTO_LOCK_TIMEOUT_MS` after the unlock or the last refresh.
      Ordinary requests (reading, saving, searching) do **not** reset it. This is the current behaviour and it is
      kept for V1: it is the stricter choice, and it needs no write on every request. The web client shows its
      banner in the last 60 seconds, and **Extend session** (a refresh) is the way to continue without unlocking
      again. SEC-001's "default 15m inactivity" and the operator docs that say "idle timeout" are read with this
      meaning, and the docs are reworded to say it plainly.
    - Implementation: t_05d122b2 (backend). Tests: with a delay shorter and one longer than 15 min, `expiresIn`
      equals the delay and the banner appears in the last 60 s before the server refuses the session; an
      out-of-range value stops the API at startup; a mutant that hard-codes 900 s turns a test red.

## Part A — Unified protocol: registration, two-step unlock, storage, leak statement, rate limiting

### 1. Client-side derivation

All derivation happens in the client (web app or extension). The server performs no
key derivation of any kind in this protocol.

#### 1.1 Step 1 — Argon2id

```text
argon2Output = Argon2id(
    password   = masterPassword (UTF-8 bytes, not normalized — see §1.4),
    salt       = user.salt (16 bytes, from prelogin),
    m          = 65536,        // KiB (64 MiB)
    t          = 3,
    p          = 4,
    outputLen  = 32,           // bytes
    version    = 0x13          // v1.3
)
```

These are exactly `KDF_PARAMS` as exported from `packages/crypto/src/index.ts` on
`origin/master`. No new parameters are introduced by this spec.

`argon2Output` is 32 bytes and is **never** sent anywhere. It is input keying
material (IKM) for step 2 only.

#### 1.2 Step 2 — HKDF-SHA256 key separation

Two independent keys are expanded from the same IKM with distinct info strings
(RFC 5869; same construction pattern as TLS 1.3 §7.1 traffic-secret derivation):

```text
vaultKey        = HKDF-SHA256(ikm = argon2Output,
                              salt = user.salt,
                              info = "pm-v1/vault-encryption-key",
                              L    = 32)

authVerifierKey = HKDF-SHA256(ikm = argon2Output,
                              salt = user.salt,
                              info = "pm-v1/auth-verifier",
                              L    = 32)
```

- `vaultKey` — AES-256-GCM key for vault data. **Client only.** Never transmitted.
- `authVerifierKey` — proof key. **Client only.** Never transmitted.

Info strings are byte-exact ASCII, including the `pm-v1/` prefix. They are frozen
crypto constants: changing either one invalidates every existing account, so any
change is an AR-6-gated crypto decision, not a refactor.

Both HKDF calls use the same `salt` (the user's Argon2id salt). Reusing the salt
across the two Expand calls is safe — RFC 5869 §3.3 — because the independence of
the outputs comes from the distinct `info` strings, not from distinct salts.

#### 1.3 Step 3 — authProof

```text
authProof = HMAC-SHA256(key = authVerifierKey, message = verifierSecret)
```

- `verifierSecret` is a 32-byte random value generated **by the client at
  registration** and stored by the server in cleartext. It is not a secret in the
  confidentiality sense — it is a stable per-user input that makes `authProof`
  specific to this account. The server returns it at prelogin.
- `authProof` is 32 bytes. This is the only derived value that leaves the client.

#### 1.4 Encoding rules

| Item | Rule |
|---|---|
| `masterPassword` | UTF-8 bytes. **No Unicode normalization** — the client sends the bytes the user typed. Normalizing (NFC/NFKC) would be a crypto decision; it is deliberately not applied, so a password containing combining characters must be typed identically each time. |
| All binary fields on the wire | base64 (standard alphabet, with padding) |
| All binary fields at rest | raw bytes (SQLite `BLOB`) |
| Info strings | ASCII bytes, no trailing NUL |

---

### 2. Registration

One request. The master password never appears in it.

#### 2.1 Request

`POST /auth/register`

```jsonc
{
  "email":    "user@example.test",    // string, required, unique
  "username": "user",                 // string, required, unique
  "salt":              "<base64>",    // 16 bytes — client-generated CSPRNG
  "kdfParams": {                      // echoed back by the server; must equal KDF_PARAMS
    "algorithm":   "argon2id",
    "memory":      65536,
    "iterations":  3,
    "parallelism": 4,
    "hashLength":  32
  },
  "verifierSecret":    "<base64>",    // 32 bytes — client-generated CSPRNG
  "authProof":         "<base64>",    // 32 bytes — HMAC-SHA256(authVerifierKey, verifierSecret)
  "vaultKeyEncrypted": "<base64>",    // AES-256-GCM ciphertext of the vault key, under vaultKey
  "vaultKeyIv":        "<base64>",    // 12 bytes
  "vaultKeyTag":       "<base64>"     // 16 bytes
}
```

**Server-side validation (all reject with 400):**

- `kdfParams` must deep-equal the server's `KDF_PARAMS`. A client proposing weaker
  parameters is rejected — the client does not get to choose its own work factor.
- `salt` exactly 16 bytes; `verifierSecret`, `authProof` exactly 32; `vaultKeyIv`
  exactly 12; `vaultKeyTag` exactly 16, after base64 decoding.
- `email` / `username` uniqueness → 409.

#### 2.2 What the server stores

The server generates `serverSalt` itself (32 bytes, CSPRNG — not supplied by the
client) and computes:

```text
verifierHash = HMAC-SHA256(key = serverSalt, message = authProof)
```

It then stores `serverSalt` and `verifierHash`, and **discards `authProof`**. The
received `authProof` is never written to the database, never logged (AR-2).

`serverSalt` is 32 bytes because it is used as an HMAC-SHA256 key, and SHA-256's
block size is 64 bytes: any key of 32 bytes already exceeds the 256-bit security
level of the PRF, while staying under the block size avoids HMAC's internal
pre-hashing of over-long keys. (The previous draft asserted 32 bytes with no
justification; this is the justification.)

#### 2.3 Response

`201 Created`

```jsonc
{
  "id":       "<uuid>",
  "email":    "user@example.test",
  "username": "user",
  "kdfParams": { "algorithm": "argon2id", "memory": 65536, "iterations": 3,
                 "parallelism": 4, "hashLength": 32 }
}
```

No secret material in the response.

---

### 3. Two-step unlock

Step 1 tells the client *how* to derive. Step 2 proves it derived correctly.

#### 3.1 Step 1 — prelogin

`POST /auth/prelogin`

```jsonc
{ "identifier": "user@example.test" }   // email or username
```

Response — `200 OK` **in all cases**, existing account or not:

```jsonc
{
  "salt":           "<base64>",   // 16 bytes
  "kdfParams":      { "algorithm": "argon2id", "memory": 65536, "iterations": 3,
                      "parallelism": 4, "hashLength": 32 },
  "verifierSecret": "<base64>"    // 32 bytes
}
```

##### 3.1.1 Unknown accounts — stable fake parameters

An unknown identifier must receive parameters that (a) look real and (b) are
**identical on every call for that identifier**. Returning fresh randomness each
time is itself an oracle: an attacker calls prelogin twice and learns the account
does not exist because the salt changed.

They are therefore derived deterministically from a server-side key:

```text
fakeSalt           = HMAC-SHA256(preloginFakeKey, "pm-v1/fake-salt/"   || identifier)[0..15]
fakeVerifierSecret = HMAC-SHA256(preloginFakeKey, "pm-v1/fake-secret/" || identifier)[0..31]
fakeKdfParams      = KDF_PARAMS                       // byte-identical to the real ones
```

- `preloginFakeKey` is a 32-byte server secret, generated once at deployment and
  held in server configuration (same handling class as the JWT signing secret —
  environment/secret store, never in the repo, never logged).
- `identifier` is lowercased and trimmed before being fed to the HMAC, so that
  `User@Example.test` and `user@example.test` yield the same fake parameters.
- The outputs are deterministic, so repeated calls are byte-identical, and an
  attacker cannot distinguish them from a real record without knowing
  `preloginFakeKey`.

Prelogin is rate limited (§6.3). It is intentionally not authenticated — it must be
callable before the user has proved anything.

#### 3.2 Step 2 — prove

The client derives per §1 using the prelogin values, then:

`POST /auth/unlock`

```jsonc
{
  "identifier": "user@example.test",
  "authProof":  "<base64>"      // 32 bytes
}
```

**Server processing, in this order:**

1. Look up the user by `identifier` (lowercased, trimmed; email or username).
2. If the account is locked out (§6.2), return the generic 401 without comparing
   anything.
3. Compute `candidate = HMAC-SHA256(serverSalt, authProof)` — for an unknown
   account, use a per-request random 32-byte `serverSalt` so the work performed is
   the same shape.
4. Compare `candidate` with the stored `verifierHash` using `timingSafeEqual`
   (lengths are both 32, so no length-based early exit leaks).
   For an unknown account, compare against a random 32-byte value so the comparison
   always executes and always fails.
5. On mismatch: increment `failedAttempts`, apply lockout if the threshold is
   reached, return the generic 401.
6. On match: reset `failedAttempts` to 0, clear `lockedUntil`, issue tokens.

Success — `200 OK`:

```jsonc
{
  "accessToken":       "<jwt>",
  "refreshToken":      "<opaque>",
  "expiresIn":         900,          // seconds (15 min)
  "tokenType":         "Bearer",
  "vaultKeyEncrypted": "<base64>",   // the client decrypts this with its own vaultKey
  "vaultKeyIv":        "<base64>",
  "vaultKeyTag":       "<base64>"
}
```

The wrapped vault key is returned to the **client**, which unwraps it locally. The
server does not unwrap it and never holds the plaintext vault key — this is the
concrete difference from the current `unlock.ts` on `origin/master`, which calls
`unlockVaultKey()` server-side (the defect recorded on t_dd9eb295).

Failure — `401 Unauthorized`, one single body for every failure cause (unknown
account, wrong password, lockout):

```jsonc
{ "error": "Invalid credentials" }
```

#### 3.3 Why Argon2id is no longer a server cost

Under this protocol the server runs no Argon2id at all on the unlock path — only
one HMAC-SHA256. This removes the dummy-KDF burn that `unlock.ts` currently needs
for timing symmetry (`burnDummyKdf()`), because there is no longer an expensive
branch to hide: every unlock costs one HMAC, whether the account exists or not.

---

### 4. Stored fields

#### 4.1 Existing columns — unchanged

From `users` on `origin/master` (`apps/services/api/src/schema.ts`):

| Column | Type | Null | Note |
|---|---|---|---|
| `salt` | `BLOB` (16 B) | NOT NULL | unchanged — still the Argon2id salt |
| `kdf_params` | `TEXT` (JSON) | NOT NULL | unchanged |
| `vault_key_encrypted` | `BLOB` | NOT NULL | unchanged; now returned to the client at unlock |
| `vault_key_iv` | `BLOB` (12 B) | NOT NULL | unchanged |
| `vault_key_tag` | `BLOB` (16 B) | NOT NULL | unchanged |
| `failed_attempts` | `INTEGER` | NOT NULL default 0 | unchanged; reused by §6 |
| `locked_until` | `INTEGER` (ts) | NULL | unchanged; reused by §6 |

#### 4.2 New columns

| Column | Type | Null | Size | Content |
|---|---|---|---|---|
| `verifier_secret` | `BLOB` | NOT NULL | 32 B | client-generated random; returned at prelogin |
| `server_salt` | `BLOB` | NOT NULL | 32 B | server-generated random; HMAC key for `verifier_hash` |
| `verifier_hash` | `BLOB` | NOT NULL | 32 B | `HMAC-SHA256(server_salt, authProof)` |

Additive only: three `ALTER TABLE ... ADD COLUMN` statements, no column is dropped
or retyped. Because the three are `NOT NULL` and no real users exist (Ze, #337),
the migration can add them without a backfill default; test accounts are recreated.

#### 4.3 Never stored

`masterPassword`, `argon2Output`, `vaultKey`, `authVerifierKey`, `authProof`.
None of these is written to the database, to logs, or to any cache (AR-2).

---

### 5. What a database leak allows

Assume the attacker has a full dump of `users`: `salt`, `kdf_params`,
`vault_key_encrypted`, `vault_key_iv`, `vault_key_tag`, `verifier_secret`,
`server_salt`, `verifier_hash`.

**What they cannot do:**

- **Impersonate a user directly.** `verifier_hash` is not a bearer token. Logging in
  requires sending `authProof`, and the server recomputes
  `HMAC-SHA256(server_salt, authProof)` from it. Recovering a valid `authProof` from
  `verifier_hash` means inverting HMAC-SHA256, which is a PRF (2^256 work).
  This is the specific property Ze asked for: **a database leak alone does not allow
  impersonation.**
- **Decrypt the vault.** That needs `vaultKey`, which is an HKDF output of
  `argon2Output`, which is never stored in any form.
- **Get from the auth material to the vault key.** `authVerifierKey` and `vaultKey`
  are two HKDF-Expand outputs with different info strings; recovering one from the
  other is infeasible (RFC 5869 §3.3).

**What they can do:**

- **Mount an offline brute-force / dictionary attack on the master password.** With
  `salt`, `verifier_secret`, `server_salt` and `verifier_hash`, a candidate password
  can be tested entirely offline: derive → HKDF → HMAC → HMAC → compare. Each guess
  costs one full Argon2id at 64 MiB / t=3 / p=4. This is the designed, residual cost
  — it is why `KDF_PARAMS` is sized as it is, and it is not eliminated by this
  protocol. A weak master password remains breakable given the dump.
- **Learn the account inventory** — emails, usernames, timestamps are plaintext.
- **See vault size and shape** — ciphertext lengths and row counts are not hidden.

**Attack-tree note.** The applicable analysis is condition 1's five-path proof
(t_7c0ce425), unchanged, because this spec keeps condition 1's construction
(`verifierHash = HMAC-SHA256(serverSalt, authProof)`). Condition 3's plain-SHA-256
variant and its Q1 analysis (t_42ecc3e6 #328) are **superseded** and do not apply.

---

### 6. Rate limiting and lockout

#### 6.1 Carried over unchanged

From `unlock.ts` on `origin/master`:

- `MAX_FAILED_ATTEMPTS = 5` consecutive failures.
- `LOCKOUT_DURATION_MS = 15 * 60 * 1000` (15 minutes).
- `failed_attempts` resets to 0 on success or when the lockout expires.
- Generic `401 Invalid credentials` for every failure cause — no user enumeration.

#### 6.2 Lockout behaviour on the prove step

While `locked_until > now`, `POST /auth/unlock` returns the generic 401 without
performing the comparison. The counter is per account, not per IP.

#### 6.3 Prelogin rate limiting (new)

`POST /auth/prelogin` is unauthenticated and enumerable by construction, so it needs
its own limit, keyed by **client IP**: 20 requests per minute, then `429`. It
deliberately does **not** touch `failed_attempts` — otherwise an attacker could lock
a victim out of their own account just by calling prelogin repeatedly, turning the
lockout into a denial-of-service primitive.

---

### 7. Open questions carried forward

Resolved by Ze's decision #337 and by this spec: info-string values (frozen with the
`pm-v1/` prefix), HMAC-SHA256 over plain SHA-256 for `verifierHash`, 2-step over
1-step unlock, `verifierSecret` stability, migration scope (dropped).

Still open:

1. **`preloginFakeKey` lifecycle.** Rotating it changes every unknown-account
   response. Harmless for real users, but it means an attacker who samples before
   and after a rotation sees fake records change while real ones do not — a slow
   enumeration oracle across a rotation boundary. Proposal: never rotate it on a
   schedule; rotate only on suspected compromise. Needs a decision.
2. **Unicode normalization of the master password** (§1.4). Currently none. This is
   a usability-vs-crypto-stability trade-off and should be an explicit decision
   rather than an implicit default.
3. **Browser Argon2id library.** `argon2-browser` is Ze's choice (#388) but
   condition 1 is unmet — it is maintained-but-stale (last commit 2021-11-13, last
   release 1.18.0, upstream reference frozen at 2019; no known CVE). Per Ze's own
   condition, the choice returns to Ze. Tracked on t_bc8335fe.
4. **Recovery kit.** `recovery_kit_*` columns exist and are nullable. How the
   recovery kit interacts with `authProof` is not specified here and needs its own
   card.

---

### 8. Checklist for QA

Each item is verifiable against this document and against `origin/master`:

1. §1.1 `KDF_PARAMS` match `packages/crypto/src/index.ts` exactly.
2. §1.2 both info strings carry the `pm-v1/` prefix and are distinct.
3. §2.1 the registration body contains no master-password field.
4. §2.2 `authProof` is explicitly discarded, not stored, and `serverSalt`'s 32-byte
   size is justified.
5. §3.1.1 fake prelogin parameters are deterministic per identifier and derived from
   a named server key.
6. §3.2 comparison uses `timingSafeEqual`; all failure causes return one identical
   401 body.
7. §3.2 the vault key is unwrapped client-side; the server never calls
   `unlockVaultKey()`.
8. §4.2 exactly three new columns, additive, with types and sizes stated.
9. §5 states both what a leak prevents and what it still allows (offline
   brute-force), not only the favourable half.
10. §6.3 prelogin limiting does not feed `failed_attempts`.

## Part B — Password change

### 1. Proving the old password (client-side only)

Same construction as unlock (§3.2 of unified spec), performed entirely in the client:

```text
oldVaultKey = HKDF-SHA256(ikm=Argon2id(oldMasterPassword, user.salt, KDF_PARAMS),
                        info="pm-v1/vault-encryption-key", L=32)
oldAuthVerifierKey = HKDF-SHA256(ikm=Argon2id(oldMasterPassword, user.salt, KDF_PARAMS),
                                 info="pm-v1/auth-verifier", L=32)
oldAuthProof = HMAC-SHA256(key=oldAuthVerifierKey,
                         message=user.verifierSecret)
```

The **client sends only `oldAuthProof`**; the old master password and both derived keys stay local. The server verifies
with the stored `verifierHash` exactly as unlock does (`HMAC-SHA256(serverSalt, authProof)` vs `timingSafeEqual`), then
proceeds only on match.

Request shape:

```jsonc
POST /auth/change-password
{
  "identifier":     "user@example.test",
  "oldAuthProof":   "<base64 32 bytes>"   // proof derived from OLD password
}
```

The server never receives `masterPassword`, `argon2Output`, `vaultKey`, or `authVerifierKey`.

Response on proof failure: generic `401 { "error":"Invalid credentials" }`; same lockout / rate-limit rules as unlock (§6).

---

### 2. Vault-key re-wrap (entirely client-side)

After the old proof passes:

1. Client derives **new** `vaultKey` from the **new** master password (same `salt`, same `KDF_PARAMS`, same info strings
   `"pm-v1/vault-encryption-key"`). `salt` and `kdfParams` stay the same (no rotation).
2. Client unwraps the vault (AES-256-GCM) using the old `vaultKey`, then re-wraps the same plaintext with the new
   `vaultKey` (new random `vaultKeyIv` 12 B, new `vaultKeyTag` 16 B).
3. Client sends the new wrapped record to the server; the server stores it, never unwrapping it.

Request continuation (same endpoint, after proof succeeds):

```jsonc
{
  "newVaultKeyEncrypted": "<base64>",
  "newVaultKeyIv":        "<base64 12 bytes>",
  "newVaultKeyTag":       "<base64 16 bytes>"
}
```

`salt` and `kdfParams` are unchanged; the user does not change their account salt or Argon2 parameters.

---

### 3. Verifier rotation (new `verifierSecret`, new `authProof`, new `serverSalt`, new `verifierHash`)

Per Ze C3-4: `verifierSecret` is **rotated** on every password change, not kept stable.

Who generates what:

- **Client**: new random `verifierSecret` (32 B CSPRNG) and new
  `newAuthProof = HMAC-SHA256(authVerifierKey, newVerifierSecret)` derived from the **new** master password.
- **Server**: new random `newServerSalt` (32 B CSPRNG) and computes `newVerifierHash = HMAC-SHA256(key=newServerSalt, message=newAuthProof)`.

The server stores `newServerSalt` and `newVerifierHash`, discards `newAuthProof` (same as registration; never written,
never logged, AR-2).

---

### 4. Atomic replacement (no both-valid / neither-valid window)

All updates happen in a single atomic DB transaction on the server:

```text
UPDATE users SET
  verifier_secret = <new>,
  server_salt     = <new>,
  verifier_hash   = <new>,
  vault_key_encrypted = <new>,
  vault_key_iv       = <new>,
  vault_key_tag      = <new>,
  failed_attempts = 0,
  locked_until = NULL
WHERE id = <user>
```

The old `verifierSecret` + `verifierHash` are overwritten in the same commit; there is no interval where both records or
neither is present. Because `verifierSecret` rotated, any replay of an `oldAuthProof` fails (hash no longer matches).

---

### 5. Immediate revocation of all sessions and refresh tokens

Choice kept from previous spec: **revoke everything immediately** (not a phased revocation). Implementation: per-user
token-generation counter (`token_gen INTEGER NOT NULL default 0`).

On successful password change, atomically with the update above: `token_gen = token_gen + 1`. Every JWT and refresh
token carries `jti` + the user's `token_gen` at issuance; validation rejects any token whose `token_gen < current`. No
separate revocation list table required; the counter makes all pre-change tokens invalid instantly.

---

### 6. Full flow summary (request / response)

```text
POST /auth/change-password
  -> oldAuthProof verified (server: HMAC compare, timingSafeEqual)
  -> new vaultKeyEncrypted/iv/tag stored
  -> new verifierSecret / authProof / serverSalt / verifierHash stored (atomic)
  -> token_gen incremented (all sessions/revoked immediately)
  -> 200 OK

Response:
{
  "id":        "<uuid>",
  "email":     "user@example.test",
  "username":  "user",
  "kdfParams": { ...KDF_PARAMS... }
}
```

No `masterPassword`, `argon2Output`, `vaultKey`, or `authVerifierKey` appears in any request or response; the server
never derives or receives any of them (Option B preserved).

---

### 7. What a database leak allows (post-change record)

Same threat statement as §5 of unified spec, applied to the new record: attacker has `salt`, `kdfParams`,
`vault_key_encrypted`, `vault_key_iv`, `vault_key_tag`, `verifier_secret` (new), `server_salt` (new), `verifier_hash`
(new). Cannot impersonate (invert HMAC-SHA256), cannot decrypt vault (no `vaultKey`), can mount offline brute-force at
one Argon2id per guess against the new master password.

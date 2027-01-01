# ADR-015: Operator backup and restore of the Docker deployment

- **Status:** Proposed. qa review required before any implementation card starts.
- **Date:** 2027-01-01
- **Card:** `t_1ef5e5c8`. Implementation: `t_41f1c1ec` (backend). Verification: `t_148caf70` (qa). Documentation:
  `t_d09c94a9` (docs, user guide, backup section).
- **Decider:** architect (delegated by the project owner, who started Phase 3 on 2027-01-01).
- **Normative inputs:**
  - SEC-001 Vector 1 (local file and backup access) and Vector 7 (corrupted backup, failed migration);
  - SEC-001 Crypto Decision 8 (backup strategy), as superseded in part by `t_48a60ab5`;
  - ADR-012 (Docker deployment: `pm_data` volume, secrets in `.env`, no secret in images);
  - ADR-013 (dependency policy; the backup tooling is outside the browser scope).
- **Origin:** this decision is original to this project.

## Context

Phase 3 of the brief asks for backup. The Docker stack keeps every account and vault in one SQLite file on the
named volume `pm_data`. `docker compose down -v`, a disk failure, or a bad host operation loses everything. Today the
only protection is that `down` without `-v` keeps the volume.

Two kinds of backup must be kept apart:

| | Operator backup (this ADR) | User vault export (Crypto Decision 8) |
|---|---|---|
| Purpose | Disaster recovery of the whole server | One user takes their own vault elsewhere |
| Scope | The whole database: every account | One vault |
| Who runs it | The operator, on the host | The user, in the browser |
| Keys involved | None of the users' keys. The database already holds only ADR-010 ciphertext and wrapped keys | The vault key (client-side) |
| Phase | 3 (now) | 4, together with export |

Crypto Decision 8 as amended says user backups are produced client-side only, and voids the server-side option,
because the server never holds the vault key. **This ADR does not reopen that option.** No vault key is involved: the
operator backup copies data that is already encrypted per user, and adds a second layer of encryption for the parts
that are not: plaintext metadata (names, usernames, URIs, descriptions), e-mail addresses, verifiers and salts. That
data is as sensitive as the live database (SEC-001 Vector 1). A backup must never be weaker than the live system.

## Decision

### §1 What is backed up, and how it stays consistent

- The SQLite database `pm.db` on `pm_data`, taken **hot** while the API runs, as a consistent snapshot: the SQLite
  online backup API, or `VACUUM INTO`. A plain file copy of a live database is refused, because it can capture a
  half-written page.
- The copy is checked with `PRAGMA integrity_check` before anything else. If the result is not `ok`, there is no
  archive and the command exits non-zero.
- Caddy's internal certificate authority (`caddy_data`) is **not** backed up by default: it can be re-created, and
  users then accept a new certificate once. The operator may include it with an option, documented with that
  trade-off.
- `.env` (the API secrets) is **never** in the archive. The operator keeps it separately: losing `JWT_SECRET` only
  ends the current sessions, and losing `PRELOGIN_FAKE_KEY` only changes the fake parameters for unknown accounts.

### §2 Encryption: `age`, public-key, the private key never on the server

- The snapshot is compressed, then encrypted with **`age`** (X25519 recipients, the age v1 format): a standard,
  audited tool. **No project cryptography** is written for this.
- The host holds only the **recipient public key** (`PM_BACKUP_RECIPIENT` in `.env`; it is not a secret). The
  **private key stays offline** with the operator: on another machine, a password manager, or printed. So an attacker
  who takes the server, including all old archives, cannot decrypt the backups.
- Several recipients are allowed (for example the operator and a second administrator), and the docs recommend a
  second key kept in a separate place.
- `age` is installed in the backup image only, from the distribution package, with its version pinned. It never ships
  to the browser, so ADR-013 §2 does not apply, but its version appears in the implementation card's evidence.

### §3 Integrity and naming

- Archive name: `pm-backup-<UTC timestamp>-<schema version>.db.age`. The schema version is the last applied
  migration, so a restore knows what it holds.
- A `.sha256` file next to each archive holds the SHA-256 of the **encrypted** archive. It detects corruption and
  truncation before any decryption. age's own authentication detects tampering when the archive is decrypted.

### §4 Where the archives go, and retention

- Output goes to a directory the operator chooses (`PM_BACKUP_DIR`, bind-mounted into the backup container). The docs
  say in bold that a backup on the same disk as `pm_data` does not protect against disk loss. The directory should be
  another disk, a NAS share or a synced folder.
- Retention: keep the last **7 daily** and **4 weekly** archives by default, configurable. Pruning deletes only files
  that match the naming scheme.
- Scheduling is the host's job (cron or a systemd timer that calls the backup command). The docs give both. The
  containers do not run their own scheduler.

### §5 Restore

- A restore command takes an archive path and the private key file, mounted read-only **only for the duration of the
  command** and never copied.
- Steps, each one required, with a stop on the first failure:
  1. verify `.sha256`;
  2. decrypt with age;
  3. run `PRAGMA integrity_check` on the result;
  4. refuse while the `api` container runs;
  5. keep the current `pm.db` aside as `pm.db.before-restore-<timestamp>` instead of deleting it (SEC-001 Vector 7:
     no destructive in-place change);
  6. put the restored file in place.
- On the next start, the API's startup migrations bring an older backup up to the current schema (ADR-012 §4). A
  backup **newer** than the running code is refused, with a message.

### §6 Tested, not assumed

- An automated test, run in CI, does a full cycle with a throw-away age key pair:
  1. start the stack;
  2. create an account and an entry;
  3. back up;
  4. `down -v`;
  5. restore;
  6. start the stack again;
  7. the account signs in and decrypts its entry.
- It also checks that a modified archive is refused at step 1 or 2, and that a wrong private key is refused.
- The docs ask operators to run a restore drill on a spare machine after setup and periodically (SEC-001 Vector 7:
  "restore tested periodically").

### §7 What stays out of scope

- The user vault export (Crypto Decision 8) belongs to Phase 4, with import and export.
- Point-in-time recovery and continuous replication (for example Litestream) are not needed for a single-host LAN
  deployment. They can be reconsidered with the PostgreSQL move.
- Off-site upload (S3, rclone) is left to the operator's tooling, pointed at `PM_BACKUP_DIR`.

## Consequences

- One command makes an encrypted, verified backup, and one command restores it, with a tested cycle.
- A stolen server does not expose old backups, because their private key is not on it.
- Losing every age private key makes the backups useless. This is the price of the property above. The docs insist
  on keeping two keys in two places.

## Rejected alternatives

- **Symmetric encryption with a passphrase in `.env`:** rejected. Whoever takes the server would also take the key to
  every backup.
- **Project-written encryption (for example AES-GCM in a Node script):** rejected under the project's
  no-invented-cryptography rule. age is standard and reviewed.
- **Plain copy of the volume (`docker cp`, tar of the directory):** rejected. Neither consistent nor encrypted.
- **Relying only on the per-user encryption:** rejected. Metadata, e-mail addresses and verifiers are not encrypted
  per user (SEC-001 Vector 1).

## Acceptance mapping

| Card | Sections |
|---|---|
| `t_41f1c1ec` (backend) | §1 to §6 |
| `t_148caf70` (qa) | §2 (no clear data in the archive, wrong key refused), §3 (altered archive refused), §5 (cycle on a clean clone), §1 (`.env` not in the archive) |
| `t_d09c94a9` (docs) | §2 (key generation, two keys, private key offline), §4 (off-disk destination, scheduling), §5 (restore), §6 (drills) |

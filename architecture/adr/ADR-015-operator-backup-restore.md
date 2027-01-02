# ADR-015: Operator backup and restore of the Docker deployment

- **Status:** Accepted (revision 4, qa pass 1785 on `t_1ef5e5c8`, 2027-01-01). §12 (card `t_d25c3026`): **Proposed,
  revision 6.** Revision 5 was merged by mistake over qa fail 1827. Revision 6 answers that fail. **No implementation
  of §12 may start before qa passes revision 6.**
- **Date:** 2027-01-01
- **Card:** `t_1ef5e5c8`. Implementation: `t_41f1c1ec` (backend). Verification: `t_148caf70` (qa). Documentation:
  `t_d09c94a9` (docs, user guide, backup section).
- **Decider:** architect (delegated by the project owner, who started Phase 3 on 2027-01-01).
- **Normative inputs:**
  - SEC-001 Vector 1 (local file and backup access) and Vector 7 (corrupted backup, failed migration);
  - SEC-001 Crypto Decision 8, amended by this PR (see §9);
  - SEC-001 AR-5, amended by `t_80e31cae` (PR #274), which cites §8 of this ADR;
  - ADR-012 (Docker deployment: `pm_data` volume, secrets in `.env`, no secret in images, migrations at start);
  - the file modes set by `t_8ec891a1` (`/data` 0700, `pm.db` 0600, `umask 077` in `docker-start.sh`).
- **Origin:** this decision is original to this project.
- **Revision 5** (`t_d25c3026`) specifies the option of §1 that includes Caddy's internal certificate authority, in
  a new §12. The backend card `t_41f1c1ec` left it out and asked for the design. Nothing in §1 to §11 changes, except
  the pointer in §1, one line in §10, one consequence, four rejected alternatives and the acceptance mapping.
- **Revision 4** answers qa fail B6 (the 7-day limit is enforced by the daily backup job, not only at start)
  and aligns SEC-001 V7 on backup integrity.
- **Revision 3** answers qa fail B5 on revision 2 (old key wraps in the §8 snapshot) and its notes 1 to 3.
- **Revision 2** answers qa fail 1700 on `t_1ef5e5c8` (B1 to B4 and notes 1 to 5), qa fail B1 on `t_80e31cae` (the
  pre-migration backup is now defined here, in §8), and the file-mode constraint from backend on `t_1ef5e5c8`.

## Context

Phase 3 of the brief asks for backup. The Docker stack keeps every account and vault in one SQLite file, `pm.db`, on
the named volume `pm_data`. `docker compose down -v`, a disk failure, or a bad host operation loses everything.

Two kinds of backup must be kept apart:

| | Operator backup (this ADR) | User vault export (Crypto Decision 8) |
|---|---|---|
| Purpose | Disaster recovery of the whole server | One user takes their own vault elsewhere |
| Scope | The whole database: every account | One vault |
| Who runs it | The operator, on the host | The user, in the browser |
| Keys involved | None of the users' keys. The database already holds only ADR-010 ciphertext and wrapped keys | The vault key (client-side) |
| Phase | 3 (now) | 4, together with export |

No vault key is involved in the operator backup, so the server-side option that `t_48a60ab5` voided is not reopened.
The backup copies data that is already encrypted per user, and adds a second layer of encryption for what is not:
plaintext metadata (names, usernames, URIs, descriptions), e-mail addresses, verifiers and salts. That data is as
sensitive as the live database (SEC-001 Vector 1), so **a backup must never be weaker than the live system**.

## Decision

### §1 What is backed up, and how it stays consistent

- `pm.db` is taken **hot** while the API runs, as a consistent snapshot: the SQLite online backup API, or
  `VACUUM INTO`. A plain file copy of a live database is refused, because it can capture a half-written page.
- The snapshot is checked with `PRAGMA integrity_check`, then `PRAGMA foreign_key_check`. If either reports a problem,
  there is no archive and the command exits non-zero.
- The snapshot is written on the `pm_data` volume (mode 0600, under the 0700 `/data`), or on a tmpfs, and never in
  `PM_BACKUP_DIR` in clear. It is deleted as soon as it is encrypted, and on any failure.
- Caddy's internal certificate authority (`caddy_data`) is **not** backed up by default: it can be re-created, and
  users then accept a new certificate once. An option includes it, documented with that trade-off (§12).
- `.env` is **never** in the archive. Losing it has consequences that the docs state:
  - losing `JWT_SECRET` ends the current sessions;
  - losing `PRELOGIN_FAKE_KEY` changes the fake prelogin parameters of unknown accounts. Someone who watched prelogin
    before and after can then tell unknown accounts (whose parameters changed) from real ones (unchanged). The docs
    therefore recommend keeping `.env` in a separate encrypted backup (for example, encrypted to the same age
    recipients, in another file).

### §2 Encryption: `age`, public key on the server, private key offline

- The snapshot is compressed, then encrypted with **`age`** (X25519 recipients, the age v1 format), a standard and
  reviewed tool. **No project cryptography** is written for this.
- The host holds only the **recipient public key** (`PM_BACKUP_RECIPIENT` in `.env`; not a secret). The **private key
  stays offline** with the operator. An attacker who takes the server, including every old archive, cannot decrypt
  the backups.
- Several recipients are allowed. The docs recommend a second key kept in a separate place.
- `age` runs in a dedicated `backup` service of `compose.yaml` (profile `backup`, so it never starts by default). It is
  installed from the distribution package with its version pinned. It never ships to the browser, and its version is
  recorded in the implementation card's evidence.
- Every file the backup command writes (archive, record file) is mode 0600 in a 0700 directory. The command sets
  `umask 077` itself, because `docker exec` and `compose run` do not inherit the start command's umask.

### §3 Integrity and origin

- Archive name: `pm-backup-<UTC timestamp>-<schema tag>.db.age`. The schema tag is the `created_at` of the last applied
  migration, so a restore knows what it holds.
- A `.sha256` file next to each archive holds the SHA-256 of the encrypted archive. **It detects corruption and
  truncation only.** It proves nothing about origin: anyone who can write `PM_BACKUP_DIR` can replace both files.
- **age does not prove origin either.** With X25519 recipients, anyone who holds the public key, and it sits in
  `.env`, can produce a valid archive. So whoever controls the server or `PM_BACKUP_DIR` could plant a forged
  archive.
- **Origin control, off the host:** the backup command prints the archive's SHA-256 at the end of each run. The
  operator records it off the host, in the same place as the private key or in their password manager (the schedule
  can mail it, or the operator copies it from the job log). **The restore requires that value as an argument**
  (`--expect-sha256 <hex>`), and never reads it from the `.sha256` next to the archive. A mismatch refuses the
  restore.

### §4 Where the archives go, and retention

- Output goes to `PM_BACKUP_DIR`, bind-mounted into the backup service. It is mode 0700, and the archives 0600. The
  docs say in bold that a backup on the same disk as `pm_data` does not protect against disk loss: use another disk, a
  NAS share, or a synced folder.
- Retention: keep the last **7 daily** and **4 weekly** archives by default, configurable. Pruning runs **only after a
  new archive has been written and verified**, so a series of failed backups never removes the last good one. It
  deletes only files that match the naming scheme.
- Scheduling is the host's job (cron or a systemd timer that calls the backup command). The docs give both.

### §5 Restore

The restore command takes the archive path, the private key file (mounted read-only for the duration of the command
and never copied), and `--expect-sha256`. Each step is required, and the command stops at the first failure:

1. The archive's SHA-256 matches `--expect-sha256` (§3).
2. age decrypts the archive to the `pm_data` volume or a tmpfs (mode 0600), never to `PM_BACKUP_DIR`. The clear file is
   deleted on any later failure.
3. `PRAGMA integrity_check` and `PRAGMA foreign_key_check` pass.
4. The schema of the backup is **not newer** than the code (see §7). If it is, the restore is refused with a message.
5. The `api` container is stopped. The restore refuses to run while it is up.
6. The current `pm.db` **and its `-journal`, `-wal` and `-shm` files** are moved aside together as
   `*.before-restore-<timestamp>`, never deleted (SEC-001 Vector 7). A leftover hot journal would otherwise be
   replayed onto the restored file.
7. The restored file is put in place, and then **every session is invalidated**, as described in §6.

During a restore, the private key is present on the host for the time of the command. The docs offer an alternative
for operators who do not accept that: decrypt and verify on the offline machine (steps 1 to 4), then bring back only
the verified database file.

### §6 What a restore brings back, and what it invalidates

A restore returns the database to the moment of the backup. This has two consequences:

- **Everything since the backup is lost:** new entries, edits, deletions, new accounts and **master password
  changes**. A user who changed their master password after the backup gets the old one back, and that may be a
  password they changed because it had leaked. The restore output and the docs say this in plain words. The operator
  must tell every user, and users who changed their password since the backup must change it again.
- **Sessions revoked since the backup would come back** (logout, a lost device). So step 7 deletes every row of
  `sessions` and `refresh_tokens` in the restored database before the API starts, inside one transaction. Every user
  must unlock again. Rotating `JWT_SECRET` is not required for that, because the access guard checks the session row
  (ADR-008 C §13). The docs still recommend rotating it after a restore that follows a compromise.

**A password change does not reach existing backups.** Every archive taken before a master password change holds the
old wrap of the same vault key (ADR-008 B re-wraps, it does not re-key). Whoever has the old master password **and**
an old archive **and** the offline age private key can decrypt the entries as they were, and unwrap the current
vault key. The age private key is what keeps this out of reach, so this is a documented residual risk and not a new
control. The docs tell users who change their password because it leaked to also ask the operator to delete
archives older than the change, once a new backup has been verified. The §8 snapshot, which has no age layer, is
limited to 7 days for the same reason.

### §7 Refusing a database newer than the code

Drizzle's `migrate()` applies only the local migrations newer than the last applied one. A database ahead of the code
applies nothing and raises no error, so today the API would start on a schema it does not know. The check is added
in the migration runner, not only in the restore:

- Before migrating, `migrate.ts` reads the newest `created_at` in `__drizzle_migrations` and compares it with the
  newest entry of `migrations/meta/_journal.json`. If the database is ahead, the runner exits non-zero with
  `database schema is newer than this build`, and the API does not start (ADR-012 §4 already stops the container when
  migrations fail).
- The restore (§5 step 4) runs the same comparison on the decrypted file, before it touches the live database.

### §8 Automatic backup before a migration (used by SEC-001 AR-5)

SEC-001 AR-5 (amended by `t_80e31cae`) makes migrations forward-only, with rollback by restore. This section defines
that backup:

- **Who, where:** the API start command (`docker-start.sh`), in the `api` container, before `migrate.ts`, and only
  when at least one migration is pending (same comparison as §7, in the other direction). When the schema is up to
  date, nothing is copied.
- **How:** a hot-consistent snapshot (§1), written as `/data/pm.db.pre-migration-<schema tag>` under the start
  command's `umask 077` (0600 in the 0700 `/data`). **It is not encrypted and needs no age and no recipient.** It
  sits on the same volume, with the same modes and the same owner as the live `pm.db`. It protects against a bad
  migration, not against disk loss, which is the job of §2 to §4.
- **It is weaker than the live file over time, so it is short-lived.** A master password change re-wraps the same
  vault key and does not re-encrypt entries (ADR-008 B). A snapshot taken before the change still holds the **old**
  wrap. Someone who reads the volume and knows the old master password could unwrap the current vault key from the
  snapshot, and then decrypt every current entry in the live file. So:
  - **at most 1** pre-migration snapshot exists at any time (a new one replaces the previous one);
  - it is **deleted 7 days after the migrated version first started successfully**. The start command records that
    date next to the snapshot. Two paths delete an expired snapshot, reading that same date: the API start command,
    and **the daily host-scheduled backup command (§4)**, which already has access to `pm_data`. The backup job is
    what enforces the 7 days in practice, because a healthy API is not restarted on a schedule
    (`restart: on-failure:5`). The docs say that without the scheduled backup job, the snapshot is only deleted at
    the next API start. Rollback is only useful right after a migration.
- **First start:** when `pm.db` does not exist yet, migrations are pending but there is nothing to copy. No snapshot
  is taken, and the start goes on.
- **Disk space:** before copying, the start checks that the free space on `/data` is at least the size of `pm.db`
  plus 10 %. If it is not, the start stops with a clear message before migrating, instead of failing halfway.
- **Failure:** if the snapshot or its `integrity_check` fails, the start stops before migrating, and the container
  does not serve.
- **Rollback:** the operator stops `api`, moves the current `pm.db` and its journal files aside (§5 step 6), renames
  the pre-migration snapshot to `pm.db`, purges the sessions (§6), and starts an image of the previous version. The
  docs give the exact commands.

### §9 Amendments to SEC-001 in this PR

- **Crypto Decision 8 note (`t_48a60ab5`):** "Backups are produced client-side only" now reads "**User vault
  backups** are produced client-side only". The operator backup of the whole database is defined by ADR-015, and
  involves no vault key.
- **Vector 1 control** "Backups encrypted with a separate backup key (see Crypto Decision 8)" now points to ADR-015
  §2 (age recipients, private key offline).
- **Vector 7 control** "Backup strategy (per Crypto Decision 8)" now points to ADR-015 (operator backup, tested
  restore §10) and to CD8 for the user export.

### §10 Tested, not assumed

An automated test, run in CI in the `docker-images` job, does a full cycle with a throw-away age key pair:

1. Start the stack, create an account and an entry, and keep the account's refresh token.
2. Back up, and record the printed SHA-256.
3. `down -v`, then restore with `--expect-sha256`.
4. Start the stack. The account signs in and decrypts its entry, and **the refresh token kept at step 1 is refused**
   (§6).

The same test checks these refusals:

- a modified archive, or a wrong `--expect-sha256` (§3);
- a wrong private key;
- a database whose schema is newer than the code, at restore and at API start (§7);
- a restore while `api` runs (§5 step 5).

It also checks §8: with a pending migration, the start leaves exactly one `pm.db.pre-migration-*` file in mode 0600;
a **backup run** with the recorded date moved back 8 days deletes it (and so does a start); a first start without
`pm.db` succeeds without a snapshot. It checks
that every file written by the backup is 0600, and that `.env` is not in the archive. The tests of the §12 option are
listed in §12.6.

The docs ask operators to run a restore drill on a spare machine after setup, and periodically (SEC-001 Vector 7).

### §11 What stays out of scope

- The user vault export (Crypto Decision 8) belongs to Phase 4.
- Point-in-time recovery and continuous replication are not needed for a single-host LAN deployment. They can be
  reconsidered with the PostgreSQL move.
- Off-site upload is left to the operator's tooling, pointed at `PM_BACKUP_DIR`.

### §12 Optional backup of Caddy's internal certificate authority (revision 6)

This section defines the option announced in §1. It applies only to the default TLS mode of ADR-012 §2 (`tls
internal`). In the operator-certificate mode, the operator owns the certificate and key and backs them up with their
own tooling.

#### §12.1 What the option protects against, and what it costs

Without the option, a lost `caddy_data` volume makes Caddy create a new certificate authority at the next start. Each
user then sees a new certificate warning, or must install the new root again on every device that trusted the old one.
The option avoids that, at a real cost:

- Caddy's local root is **not name-constrained**. A device that installed it into its trust store trusts it for
  **every** HTTPS site, not only this server.
- So whoever holds a CA archive **and** one of the age private keys can impersonate any HTTPS site to those devices.
  Without the option, the root key exists only on the `caddy_data` volume. With it, encrypted copies exist in
  `PM_BACKUP_DIR` and wherever the operator copies the archives.
- The age private key stays offline (§2), so this adds no exposure against someone who only takes the server. It
  raises the value of the offline key, and of every off-site copy of the archives.

The option is therefore **off by default**. The docs state this trade-off, recommend the option only when installing a
new root on every device is a real burden, and point to the operator-certificate mode for larger deployments.

#### §12.2 How the option is set

- A `.env` variable: `PM_BACKUP_INCLUDE_CADDY_CA`. Empty or `false`: no CA archive (the default). `true`: every backup
  run also writes the CA archive. Any other value stops the command before any work, with an error that names the
  variable.
- **Refused in the operator-certificate mode.** Measured on the project web image: Caddy creates its local root in
  that mode as well, so "the root files exist" does not tell the two modes apart (qa fail 1827). The `backup` service
  therefore receives `PM_TLS_CERT` from `.env`, the same variable `web` uses to choose the mode (ADR-012 §2). If
  `PM_TLS_CERT` is set and `PM_BACKUP_INCLUDE_CADDY_CA=true`, the command stops **before any work**, with an error
  that names both variables and says that in this mode the operator backs up their own certificate and key. No
  archive is written in that run, not even the `.db.age`, so a misconfiguration is seen on the first scheduled run.
- Not a flag of `pm-backup.sh backup`. The daily run is started by the host scheduler (§4), and the other backup
  settings already live in `.env`. A flag would have to be repeated in each cron or timer line, and a manual run could
  silently differ from the scheduled one.

#### §12.3 What is archived, and the format

- **Only the root certificate and the root private key** of Caddy's local authority:
  `caddy/pki/authorities/local/root.crt` and `root.key` on the `caddy_data` volume. Nothing else: not the
  intermediate, not the site certificates, not the locks.
  - At its next start, Caddy loads the restored root, creates a new intermediate signed by it, and issues a new site
    certificate under it. Devices that trust the root therefore see no warning. Architect checked this on
    `caddy:2.11-alpine`, the image named by `deploy/web/Dockerfile`: with only these two files on a fresh volume,
    the root files were unchanged after the start, the intermediate was new, and the new site certificate verified
    against the old root with `openssl verify`. The §12.6 test re-checks this in CI.
  - The root files are written once, when the authority is created. Copying them while Caddy runs cannot catch a
    half-written file, unlike the site certificates, which Caddy renews. This is why no snapshot is needed here,
    unlike `pm.db` in §1.
- **A companion archive, not a change of the §3 format.** The `.db.age` archive stays exactly as §3 defines it. Next
  to it, the same run writes `pm-backup-<UTC timestamp>-<schema tag>.caddy-ca.tar.age`, with the **same** timestamp
  and schema tag. It is a plain tar (no compression) of exactly two regular files, `root.crt` and `root.key`, with
  no directory part. It is encrypted by `age` to the **same** recipients (§2), and gets its own `.sha256` file.
  Everything in §2 and §3 applies to it: mode 0600, `umask 077`, the plaintext tar only on a tmpfs, deleted as soon
  as it is encrypted and on any failure.
- The run prints **both** SHA-256 values, each with a label saying which archive it belongs to. The operator records
  both off the host (§3).
- **Order and failure.** The `.db.age` archive is written and verified first (§1 to §3). The CA archive comes next.
  If the option is `true` and the two root files are missing (a `web` service that never started; the
  operator-certificate mode is already refused by §12.2), or if any step of the CA archive fails, the command
  **exits non-zero** and removes the partial CA
  files. The verified `.db.age` archive is kept, and **nothing is pruned** in that run (§4). A silent skip would give
  the operator false confidence in a backup they asked for.
- **Retention.** A CA archive, and its `.sha256`, is kept exactly as long as the `.db.age` archive with the same
  timestamp and schema tag. When pruning removes that archive, it removes the companion too. A companion whose
  `.db.age` archive no longer exists is removed at the next successful run. Pruning still deletes only names that
  match the naming scheme (§4).

#### §12.4 Volumes

- The `backup` service mounts `caddy_data` **read-only** (at `/caddy`, for example). Compose cannot mount a volume
  only when a variable is set, so the mount is always there. The backup code reads the two root files only when the
  option is `true`. The `backup` service already reads `pm.db` and has no network (`network_mode: none`), so the
  read-only mount adds no new exposure path.
- The restore (§12.5) runs in a **separate** service of the same image, in the `backup` profile, for example
  `caddy-ca-restore`. It is the only service besides `web` that mounts `caddy_data` **read-write**. It mounts
  `PM_BACKUP_DIR` read-only and does **not** mount `pm_data`. It has the same hardening as `backup`: no network,
  read-only root file system, a tmpfs at `/tmp`, `cap_drop: ALL`, `no-new-privileges`, user 10001.

#### §12.5 Restore: a `restore-caddy` command

`deploy/backup/pm-backup.sh restore-caddy --archive <file> --identity <key file> --expect-sha256 <value>` takes the
CA archive, the private key (streamed on stdin as for §5, never copied), and the CA archive's own recorded SHA-256. A
documented manual procedure was rejected: it would repeat by hand the checks below, which are exactly the ones an
operator skips under pressure. Each step is required, and the command stops at the first failure:

1. The archive's SHA-256 matches `--expect-sha256` (§3). The adjacent `.sha256` is never read for this.
2. `age` decrypts the archive to the tmpfs (mode 0600), never to `PM_BACKUP_DIR` or to `caddy_data`.
3. The tar is checked **before anything is extracted**. It must hold exactly two entries, `root.crt` and `root.key`,
   both regular files of at most **64 KiB** each. Any other entry is refused: a link, a directory, an absolute path,
   a `..` component, a third file, or an entry over the size cap.
4. `root.crt` parses as one PEM X.509 certificate that is **self-signed** (issuer equals subject, and it verifies with
   its own public key) and has `basicConstraints CA:TRUE`. `root.key` parses as one PEM private key, and the key
   matches the certificate's public key (Node's `X509Certificate` and `checkPrivateKey`, standard library checks; no
   project cryptography).
5. The `web` container is stopped. As in §5 step 5, any state other than stopped refuses, and so does a failing
   `docker compose ps`.
6. The current `caddy/pki/authorities/local` directory **and** the site certificates issued by it
   (`caddy/certificates/local`) are renamed `*.before-restore-<timestamp>` **if present**, never deleted. On a fresh
   `caddy_data` (after `down -v`, or on a new host) they do not exist, and the step is skipped. Without the second rename,
   Caddy would keep serving a site certificate from the replaced authority until it renews it.
7. The two files are written under `caddy/pki/authorities/local/`, mode 0600. Any missing directory on that path
   (`caddy/`, `pki/`, `authorities/`, `local/`) is created with mode 0700. Everything is owned by uid 10001 (the
   `web` user). The `caddy-ca-restore` image declares the `/caddy` mount point itself, so a fresh volume mounts with
   the right owner.

The command output then says: start `web`; Caddy creates a new intermediate and site certificate under the restored
root; delete the `*.before-restore-*` directories once the site works, because they hold another root private key.

#### §12.6 Tests

The §10 cycle test gets a run with `PM_BACKUP_INCLUDE_CADDY_CA=true`:

1. Before the backup, save the root certificate from `caddy_data` and check that the served chain verifies against it.
2. Back up; record both printed SHA-256 values; `down -v`; restore the database (§5) and the CA (`restore-caddy`).
3. Start the stack. The served chain verifies against the root saved at step 1 (for example `openssl s_client
   -CAfile <saved root> -verify_return_error`), and the root's SHA-256 fingerprint is unchanged. So no new warning
   appears on a device that trusted the old root.

It also checks these refusals and properties:

- `restore-caddy` while `web` runs (step 5), and with a wrong `--expect-sha256` (step 1);
- an archive encrypted with the test key whose tar holds a third entry, a `../` entry, or a symbolic link (step 3);
- a key that does not match the certificate (step 4);
- the option set to `true` with no root files: the command exits non-zero, the `.db.age` archive is kept, nothing is
  pruned (§12.3);
- the option set to `true` with `PM_TLS_CERT` set: the command stops before any work, names both variables, and
  writes no file (§12.2);
- `restore-caddy` onto a fresh `caddy_data`: the missing directories are created 0700 and owned by uid 10001, and the
  served chain verifies against the restored root (§12.5 steps 6 and 7);
- a tar entry over 64 KiB, and a certificate that is not self-signed or lacks `CA:TRUE`, are refused (steps 3 and 4);
- an invalid value of `PM_BACKUP_INCLUDE_CADDY_CA` stops the command before any work;
- with the option off, no `.caddy-ca.tar.age` file is written;
- every file the option writes is mode 0600.

Unit tests cover the pairing rule of retention (§12.3): a companion goes with its `.db.age` archive, and an orphan
companion is removed.

## Consequences

- One command makes an encrypted, verified backup. One command restores it, with an origin check the server cannot
  forge and a tested cycle.
- A stolen server does not expose old backups, because their private key is not on it.
- A restore logs everyone out and loses everything since the backup, including password changes. The operator is
  told, and tells the users.
- Losing every age private key makes the backups useless. That is the price of the property above, so the docs
  insist on two keys kept in two places.
- The API refuses to start on a database newer than its code. This protects against a downgrade after a restore or
  by mistake.
- With the §12 option, a lost `caddy_data` no longer means a new certificate on every device. The price is a copy of
  an unconstrained root private key in every CA archive, protected by the offline age keys.

## Rejected alternatives

- **Symmetric encryption with a passphrase in `.env`:** rejected. Whoever takes the server also takes the key to every
  backup.
- **Project-written encryption:** rejected under the project's no-invented-cryptography rule.
- **Plain copy of the volume:** rejected. It is neither consistent nor encrypted.
- **Trusting the `.sha256` next to the archive for origin:** rejected (§3). It is stored where an attacker can write.
- **Signing archives with a key on the server:** rejected. A key on the server proves nothing against whoever controls
  the server. An off-host signature is equivalent to the recorded SHA-256, and heavier to operate.
- **Encrypting the pre-migration snapshot:** rejected for §8. It would need the recipient inside the `api` container
  and add a failure mode at every start. The 7-day limit bounds the old-wrap exposure instead.
- **Deleting snapshots on every password change:** rejected. It would couple the auth code to backup files, and the
  7-day limit already bounds the exposure.
- **§12: one archive holding both `pm.db` and the CA:** rejected. It changes the §3 format, makes every database
  restore touch `caddy_data`, and ties the CA copies to a file that also holds every account.
- **§12: archiving the whole `caddy_data` volume:** rejected. The site certificates and locks change while Caddy runs,
  so a hot copy could catch a half-written file. Caddy re-creates them from the root anyway.
- **§12: archiving the intermediate too:** rejected. It is not needed (Caddy creates a new one from the root), and an
  old intermediate may have expired by the time of the restore.
- **§12: a `backup` flag instead of a `.env` variable:** rejected (§12.2).

## Acceptance mapping

| Card | Sections |
|---|---|
| `t_41f1c1ec` (backend) | §1 to §8 and §10 |
| `t_148caf70` (qa) | §2 (no clear data in the archive, wrong key refused), §3 (forged archive refused without the recorded SHA-256), §6 (old refresh token refused), §7 (newer schema refused), §1 (`.env` not in the archive, file modes) |
| `t_d09c94a9` (docs) | §1 (`.env` backup), §2 (key generation, two keys), §3 (recording the SHA-256 off the host), §4 (off-disk destination, scheduling), §5 and §6 (restore, telling users), §8 (rollback commands), §10 (drills) |
| `t_80e31cae` (amendments) | AR-5 cites §8 |
| `t_d25c3026` follow-up cards (backend, docs) | §12: backup side (§12.2 to §12.4), `restore-caddy` and its tests (§12.5, §12.6), docs (§12.1 trade-off, §12.5 steps) |

# Evidence — t_148caf70: QA verification of the ADR-015 backup and restore

Target: `master` at `1d5c66768202d69760190d628945ecaf4ef6183d` (PR #288, t_41f1c1ec), from a fresh clone
(`git clone` + `pnpm install --frozen-lockfile`, Node 22.23.4), run on the qa host on 2027-01-01.
Every stack runs from a `git archive` export of that commit (`export.sh`). The export changes only the compose
network (`172.31.250.x` → `172.31.254.x`) and the image tags (`pm-qa148-*`), so it cannot touch the operator
stack on the host. Each transcript starts with the diff. Only synthetic, throw-away material is used (AR-4). age
keys are generated per run and never printed (transcripts show a SHA-256 fingerprint only), and they are deleted on exit.
The host's LAN address is redacted as `<host-ip>`.

## Verdict per acceptance criterion

| AC | Result | Where |
|---|---|---|
| 1. From a clean clone: backup, simulated loss (`down -v`), restore; accounts and entries come back identical | **pass** | `qa-cycle.txt` §AC1, `drill-master.txt` |
| 2. No clear data in the archive (no password, no unwrapped vault key; only ADR-010 ciphertext and wrapped keys); an altered archive or a wrong key is refused | **pass** | `qa-cycle.txt` §AC2 |
| 3. The backup key appears in no image, no log, and not in the repository | **pass**, one guard gap found (follow-up `t_e8647881`) | `qa-cycle.txt` §AC3, `repo-scan.txt`, `image-hits.txt`, `full-key-location.txt` |

### AC1 — identical after restore (`qa-cycle.txt`)

- Two synthetic accounts: 4 and 3 entries, with name, username, URI and description all filled. Each account's refresh
  token is checked valid before the backup.
- `dump.cjs` computes a canonical digest of `pm.db` inside the backup image: per table, every column, rows sorted by
  every column, BLOBs in hex, with one SHA-256 over all tables except `sessions`/`refresh_tokens`. In run 3 the four
  digests are all `453a4fa700f2a9867a5a89f542500359e484a08a77700849c172745eb831aa33` (non-empty, printed in full):
  before the backup, after the backup, the restored file before the API starts, and after the API restart. The
  schema (tables + indexes) digest is also equal. `sessions` / `refresh_tokens` hold 0 rows after the restore
  (2 sessions and 4 refresh tokens purged, ADR-015 §6).
- Through the API (`qa-client.mts`, the shipped pm-v1 client crypto), each account unlocks with the same master
  password. Its full list (`per_page=100`) has exactly the created entries: same ids, same metadata, nothing extra,
  and every secret decrypts to the same value. The refresh token kept before the backup now gets **401**.
- The project's own drill (`run-drill.sh` → `drill-master.txt`) passed unmodified on the same export, images rebuilt:
  **57 PASS, 0 FAIL, `== result: 0 failure(s)`, exit 0**. The CI run of the merge commit passed too (run 53210252634,
  job `docker-images` 164777210602, conclusion success): `ci-drill-excerpt.txt`, built by `ci-excerpt.sh`, 57 PASS,
  0 FAIL. The full job log's sha256 is in its header.

### AC2 — nothing in clear, refusals (`qa-cycle.txt`)

- Archive (8.5 KB): age v1, one X25519 recipient stanza, no SQLite header, none of `CREATE`, `users`, `resources`,
  `vault_key`, `refresh_tokens`, `example.test`, `qa148`. The needle scan finds **0** master passwords, clear entry
  secrets, unwrapped vault keys (raw / base64 / hex) and refresh tokens. It also finds **0/2** e-mails, **0/7** names,
  **0/21** usernames/URIs/descriptions and **0/2** wrapped keys: the metadata is not readable in the archive either.
  gzip -9 does not shrink the archive (run 3: 8628 / 8597 bytes). No `.env` value, no private key.
- Decrypted with the private key (offline path): a SQLite database. It holds **0** master passwords, clear
  entry secrets, **unwrapped vault keys** (the synthetic client keeps the raw key it generated, so the search is
  exact) and refresh tokens. Positive controls prove the scan sees the file: 2/2 e-mails, 7/7 names, 21/21
  metadata values, and **2/2 wrapped vault keys** found. The database therefore holds the wrapped key and the
  ADR-010 ciphertext, and nothing else of the secrets. No `.env` value.
- Refusal matrix after `down -v`: 22 cases. Each exits 1 with the expected message, and the 21 that reach the
  restore container leave the fresh volume empty (checked after each one):
  - a wrong `--expect-sha256` on the genuine archive;
  - 8 alterations, each tried with the recorded SHA-256 (→ `SHA-256 mismatch`) **and** with its own SHA-256 (→ age
    refuses): version byte, recipient stanza, header MAC, first payload chunk, last chunk tag, truncated by 1 KiB,
    64 bytes appended, empty file. The age errors are `unexpected intro`, `no identity matched`, `bad header MAC`,
    `failed to decrypt and authenticate payload chunk` and `failed to read intro: EOF`;
  - a **forged** archive: valid age to the same public recipient, holding a real SQLite database, refused by the
    recorded SHA-256 (ADR-015 §3 origin control);
  - a wrong private key, a public key given as the identity, and an empty identity file;
  - a missing identity file, refused by the wrapper.

### AC3 — the backup key (`qa-cycle.txt`, `repo-scan.txt`, `image-hits.txt`, `full-key-location.txt`)

- This run's private key (and the wrong key) appears **nowhere**: not on the data volume after the restore (every
  file), not in `PM_BACKUP_DIR` (11 files), not in the 30 container log lines, not in the 295 lines of this run's
  output (backup, restore, refusals), and not in any blob of the three images (`docker save`: layers, gzip
  decompressed, config, manifests). It is not in `Config.Env` and not in the build history either. The key reaches
  the restore on stdin only (`deploy/backup/pm-backup.sh:96`). The image check has a positive control: the key
  planted in a gzip'ed layer is caught by both checks.
- Full-shape age keys in the images: exactly **one**, in `/usr/bin/age-keygen` (Debian `age 1.1.1-1+b3`). It is the
  example printed by `age-keygen --help` (same fingerprint
  `b3571d478999b981716036d9e624f7965d8e1748c991ed3eefe1aca14ff97bb8`, "created: 2021-01-02"), a published example
  and not a secret (`full-key-location.txt`). The other prefix literals are code: the age binaries and the
  `archive.ts` refusal of a pasted private key (`image-hits.txt`).
- Repository (`repo-scan.txt`, a fresh `git clone --mirror` with 512 refs, `refs/pull/*` included): 3 commits touch the
  prefix. All of them are code: the drill's `grep '^AGE-SECRET-KEY-1'`, a unit fixture built at run time
  (`'Q'.repeat(58)`), and a QA probe. **0** full-shape keys. gitleaks over the full history finds **0** age findings.
- **Finding (not an AC3 failure): the guard is missing.** The repo's `.gitleaks.toml` (7 custom rules, no
  `[extend] useDefault`) does **not** flag a real age private key, while gitleaks' default config does
  (`age-secret-key`). CI `secret-scan` would therefore not stop a committed backup key. The `repo-scan.txt`
  "0 age findings" line rests on the pickaxe and the full-shape grep, not on gitleaks. Follow-up card
  **`t_e8647881`** (backend, triage).

## Run history (nothing hidden)

- `qa-cycle-run1.txt` (script `qa-cycle-run1.sh`): the first run. It has **3 FAIL** lines, all in AC3:
  - the image checks searched for the bare prefix `AGE-SECRET-KEY-`, which the age binaries and `archive.ts` contain
    as code;
  - the gitleaks control failed, which is the finding above.
  
  `classify-image-hits.sh` → `image-hits.txt` and `locate-full-key.sh` → `full-key-location.txt` classified every hit.
  Run 2 (`qa-cycle.sh` → `qa-cycle-run2.txt`) searches for this run's key values and for full-shape keys, allowing
  only the upstream example by fingerprint. It records the gitleaks gap as `FINDING`: **77 PASS, 0 FAIL**. Its AC1/AC2
  results match run 1 (run 1 digest `62443053…`, different random data, same 4-way equality).
- Before the commit, the repo's gitleaks (`generic-api-key`) flagged two lines of `qa-client.mts`: each passed the
  refresh token as a property read straight from the state object. Both now destructure it into a local first and use
  the shorthand property, which is the same request. Runs 1 and 2 used the old spelling. **Run 3** (`qa-cycle.txt`) runs the committed
  bytes of every script: **77 PASS, 0 FAIL, `== result: 0 failure(s)`**, 22 refusals, the same `FINDING` line. The
  two `control→ FAIL` lines are the positive control firing as intended (indented, not counted).
- `ops-specs.txt`: the 51 ADR-015 specs (`tests/ops-*.test.ts`) pass on this master (3 files).

## Reproduce

From a clone of `master` with `pnpm install --frozen-lockfile` done, with the operator stack left untouched, in
this order. Each script needs Docker and writes only its named output:

```
bash tests/evidence/t_148caf70/run-drill.sh 1d5c667 <abs export dir A> <abs out>/drill-master.txt   # builds pm-qa148-*
bash tests/evidence/t_148caf70/qa-cycle.sh  1d5c667 <abs export dir B> <abs out>/qa-cycle.txt        # reuses those images
bash tests/evidence/t_148caf70/repo-scan.sh <abs scratch> <abs out>/repo-scan.txt
bash tests/evidence/t_148caf70/classify-image-hits.sh <export dir B> <abs out>/image-hits.txt
bash tests/evidence/t_148caf70/locate-full-key.sh <abs out>/full-key-location.txt
```

`qa-cycle.sh` leaves the host address in its output: redact it afterwards (`sed -i "s/<ip>/<host-ip>/g"`).

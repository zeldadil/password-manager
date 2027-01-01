# Evidence: t_8ec891a1 (pm.db 0600, /data 0700 in the API container)

Gap found by the security review t_72879f5b (SEC-001 Vector 1: "Database file
permissions restricted to the API process user only"). On master the API image
ran `chown 10001:10001 /data` but set neither the directory mode nor an umask.
A clean clone showed `-rw-r--r-- pm pm 217088` for `pm.db` (evidence of
t_d91d323b).

## Change

- `apps/services/api/Dockerfile`: `chmod 0700 /data` in the image. Docker
  copies that mode into a fresh named volume. The start command is now
  `/usr/local/bin/pm-api-start`, which is `apps/services/api/docker-start.sh`
  copied in at mode 0755 and owned by root.
- `apps/services/api/docker-start.sh` does three things:
  1. It sets `umask 077`, so every file the API process tree creates is 0600
     and every directory is 0700.
  2. It runs `chmod 0700` on the database directory and `chmod 0600` on
     `pm.db`, `-journal`, `-wal` and `-shm` when they exist. This tightens a
     volume left by an older image. If a chmod fails, the container refuses
     to start.
  3. It runs the migrations, then `exec`s the server. Both steps are
     unchanged from master.
- `compose.yaml` is unchanged: `read_only: true`, `tmpfs /tmp`,
  `cap_drop: ALL` and the HEALTHCHECK still apply. The smoke waits for
  `healthy`.
- `deploy/smoke/compose-smoke.sh`, phase 1, has these new checks:
  - 1c: `stat` of `/data` and of every entry in it. `/data` must be 700 and
    every file 600, all owned by `10001:10001`, and `pm.db` must be present.
  - 1d: loosen the volume to the modes an older image left (`/data` 755,
    `pm.db` 644), restart `api`, wait for `healthy`, then run check 1c again.

## Mutation proof (local, 2027-01-01, commit 2899645)

`mutation-run.sh` runs the smoke on `git archive` exports in `$TMPDIR` and
rebuilds the image for each run. For isolation, each export uses network
172.31.251.0/29, image tags `pm-t8ec891a1-*:local` and port 18443. An
operator stack was running on the host and was not touched.

| run | mutation | smoke | exit | PASS / FAIL |
| --- | --- | --- | --- | --- |
| `control.txt` | none | branch | 0 | 41 / 0 |
| `m1-master.txt` | Dockerfile of master (old CMD, no chmod, no umask) | branch | **1** | 37 / 4 |
| `m2-no-umask.txt` | `umask 077` removed | branch | **1** | 40 / 1 |
| `m3-no-chmod.txt` | chmod block removed from the start script | branch | **1** | 39 / 2 |
| `m4-no-dir.txt` | no `chmod 0700 /data` in the image, no chmod at start | branch | **1** | 38 / 3 |
| `old-smoke.txt` | Dockerfile of master | master | 0 | 35 / 0 |

Each mutant fails only on the new checks:

- m2: `fresh volume: /data/pm.db mode 644`.
- m3: passes on a fresh volume, because the umask and the image's `/data`
  0700 cover it. It fails after the restart on the loosened volume: `/data`
  755 and `pm.db` 644.
- m4: `fresh volume: /data mode 755`, plus both files after the restart.

`old-smoke.txt` reproduces the reviewed gap: the master smoke stays green on
the master image. The `*.diff` files show each exact mutation.

## Extra probes (`probe-run.sh` → `probe.txt`, branch image)

- **P1.** A process with umask 022, as under `docker exec`, forces WAL mode
  on the volume's database. `pm.db-wal` and `pm.db-shm` are created 600,
  because SQLite gives its side files the mode of the main database. So
  `-journal`, `-wal` and `-shm` stay 0600 whoever opens the database.
- **P2.** With a root-owned 0755 host directory mounted as `/data`, the
  container prints
  `startup refused: cannot restrict /data to mode 0700 (must be owned by uid 10001)`
  and exits 1. The server never starts.
- **P3.** Under a read-only root filesystem with tmpfs `/tmp`, the start
  command runs the migrations and reaches the server's own startup refusal
  (no secrets are given). This shows the script works under `read_only`.

## ADR-015 (backups), acceptance criterion 3

ADR-015 (t_1ef5e5c8) is not written yet; its card is in triage. The
constraint for backups was posted on t_1ef5e5c8 and on the implementation
card t_41f1c1ec:

- A backup taken by the API start command inherits `umask 077` and is created
  at 0600. This covers the pre-migration backup decided in t_b92bb423.
- A backup run through `docker exec` / `docker compose exec` does NOT inherit
  the umask: exec starts from 022. Inside `/data` the 0700 directory still
  shields it, but such a tool must set `umask 077` itself (or `chmod 0600`),
  and so must any copy written outside the volume.
- The smoke's 1c check fails on any file in `/data` that is not 0600. If a
  backup lands in the volume at a looser mode, the smoke catches it.

No secret is printed: the smoke generates and deletes its own throw-away
secrets, and the transcripts contain none.

# QA review — t_8ec891a1 / PR #277 (round 1, reviewer: qa)

Reviewed head: `5f9d90626af557746265640d1a9b5a51137909fe` (PR #277, branch
`fix/t_8ec891a1-db-file-modes`). Its base `aa80fa1417ab8b87a5e8a70dedc3890d3569e9dd`
equals `origin/master` at review time, so the head tree is the merge result.
CI run 53150022686 on that head: conclusion `success`, 13/13 checks green.
docker-images job log (sha256
`f65e078c57e3aad9390e5ceba4c54d4946e8137c55bdeab0b2327f9ef9a613db`) shows the new
checks ran in CI: `fresh volume: /data mode 700`, `/data/pm.db mode 600`, loosen,
restart, the same two after the restart, `== result: 0 failure(s)`.

## Independent mutation run (`qa-mutants.sh`, none of these are in the implementer's set)

Each run: `git archive` export of the head, one mutation in
`apps/services/api/docker-start.sh` (`<name>.diff`), image rebuilt, full
`deploy/smoke/compose-smoke.sh` (network 172.31.252.0/29, port 18543, own project).

| run | mutation | exit | PASS/FAIL | failing check |
| --- | --- | --- | --- | --- |
| control | none | 0 | 41/0 | — |
| q1-loose-bak | after migrations, write a 0644 copy `/data/pm.db.bak` (umask 022) | 1 | 41/2 | `fresh volume: /data/pm.db.bak mode 644` + same after restart |
| q2-loose-dot | same, dot-file `/data/.pm.db.bak` (hidden-glob coverage) | 1 | 41/2 | `fresh volume: /data/.pm.db.bak mode 644` + same after restart |
| q3-no-dirchmod | drop only the start-time `chmod 0700 $data_dir` | 1 | 40/1 | `after restart on a loosened volume: /data mode 755` |
| q4-no-filechmod | drop only the start-time file loop | 1 | 40/1 | `after restart on a loosened volume: /data/pm.db mode 644` |
| q5-umask-late | move `umask 077` after the migrations | 1 | 40/1 | `fresh volume: /data/pm.db mode 644` |

Every mutant is killed, and only by the check that pins the dropped behaviour
(one mutant per conjunct of the start-time hardening: dir chmod, file chmod,
umask ordering; plus the "any file in /data" claim of AC3).

## Probes (`qa-probes.sh` → `qa-probes.txt`)

- Image: CMD `["/usr/local/bin/pm-api-start"]`, user `10001:10001`, start
  script `755 root:root` (not writable by the app user), `/data` `700 pm:pm`.
- compose.yaml api service unchanged: `read_only: true`, `tmpfs`, `DATABASE_URL: /data/pm.db`, `pm_data:/data`.
- P2: bind-mounted `/data` not owned by 10001, mode 0755 → `startup refused: cannot restrict /data to mode 0700 (must be owned by uid 10001)`, exit 1.
- P2b: same dir at 0777 (writable, not owned) → same refusal, exit 1, nothing written.
- P3: fresh named volume, `--read-only --tmpfs /tmp`: migrations applied, the
  server reaches its own secret refusal; volume then holds `/data 700`, `pm.db 600`.
- P5 (caveat for ADR-015, not a defect of this card): a backup *subdirectory*
  created under umask 077 is `700`; smoke check 1c requires `600` for every
  `/data/*` entry, so a backup layout with a subdirectory in `/data` must adapt 1c.

## Acceptance criteria

1. AC1 — met: fresh volume `/data 700`, `pm.db 600`; older volume tightened on
   restart; `-wal/-shm` take the db mode (implementer P1; journal mode is the
   default DELETE, no pragma in `apps/services/api/src`). `read_only` and the
   healthcheck unchanged; the smoke waits for `healthy` before and after restart.
2. AC2 — met: smoke checks 1c/1d, killed by 4 implementer mutants + 5 QA mutants.
3. AC3 — met as far as possible before ADR-015 exists: constraint posted on
   t_1ef5e5c8 (comment 1727) and t_41f1c1ec (comment 1728), content read back.

Non-blocking notes: behaviour change — a bind mount not owned by uid 10001 is now
refused even when writable (deliberate, documented in the script; docs only use
the named volume). `docker exec` tools start from umask 022 (documented).

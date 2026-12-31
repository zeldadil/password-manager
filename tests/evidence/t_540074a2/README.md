# Evidence: t_540074a2 (compose smoke asserts the startup migrations ran)

Follow-up to the qa review of t_d91d323b (PR #249). The qa review found mutant
M5 surviving: the API image started without `src/migrate.ts` and the smoke
still passed (33 PASS), because `/health` does not touch the database.

## Change

`deploy/smoke/compose-smoke.sh`, phase 1, two new checks right after `/health`:

1. Through the proxy, `POST /auth/prelogin {"identifier":"smoke@example.test"}`
   must return 200 with a `salt`. The route reads the `users` table, so on an
   unmigrated database it answers 500.
2. `docker compose exec -T api` opens the database read-only and counts the rows
   of `__drizzle_migrations`. The count must equal the number of entries in
   `apps/services/api/migrations/meta/_journal.json` (6 today). This also catches
   an image that ships an incomplete migrations folder.

## Mutation proof (local, 2026-12-31, commit 4d8dc5c)

The mutation script in this folder (`mutation-run.sh`) runs the smoke three
times on `git archive` exports in `$TMPDIR`. It never touches the checkout.

| run | Dockerfile CMD | smoke version | exit | PASS / FAIL |
| --- | --- | --- | --- | --- |
| `control.txt` | unmodified (`migrate.ts && exec index.ts`) | this branch | 0 | 35 / 0 |
| `mutant.txt` | `exec node --import tsx src/index.ts` (M5) | this branch | **1** | 33 / 2 |
| `mutant-old.txt` | same mutant image, no rebuild | master (pre-fix) | 0 | 33 / 0 |

The mutant fails on exactly the two new checks:

```text
FAIL  POST /auth/prelogin → 500 {"header":{...,"action":"CreatePrelogin","message":"An internal server error occurred.","code":500},... (database not migrated?)
FAIL  api database migrations, expected 6: SqliteError: no such table: __drizzle_migrations
```

`mutant-old.txt` reproduces the qa finding: the pre-fix smoke stays green on
the same mutant image. `mutant.Dockerfile.diff` is the exact mutation.

### Isolation from other stacks on the host

An operator deployment (project `password-manager`, network 172.31.250.0/29,
images `password-manager-*:local`) was running on the agent host and was left
untouched. In the exports only, the mutation script moves the stack to
172.31.251.0/29 (TRUST_PROXY and both fixed addresses follow), tags the images
`pm-t540074a2-*:local` and uses port 18443 and the compose projects
`pm-t540-<run>`. The committed `compose.yaml` is unchanged.

Secrets: the smoke generates throw-away values into a 0600 env file that it
deletes on exit. No transcript contains `JWT_SECRET=` or `PRELOGIN_FAKE_KEY=`
(checked with grep).

## CI

Job `docker-images` on the PR runs the updated smoke (see the PR checks and
the `docker-smoke` artifact).

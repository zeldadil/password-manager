# QA independent review — PR #249 (t_d91d323b, ADR-012 Docker deployment)

Reviewer: qa. Reviewed head `3aa8afb`, merged locally onto `origin/master` `eb307c4` (merge `e4908a4`, no
conflict). Host: Docker on the agent host. Port 8443 there is held by an unrelated container (`pm-lan-https`,
host network), so the local runs use port 28443. CI ran the smoke on 8443. The host LAN address is replaced by
`LAN-HOST`. Synthetic secrets were generated per run, never printed (16-hex sha256 prefixes only), and deleted
with the stacks (`down -v`).

| File | What it shows |
|---|---|
| `qa-clean-up.sh` / `.out.txt` | Clean clone, `cp .env.example .env` + generated secrets, `docker compose up -d --build` (default project name). /health, `/`, `/login`, `/vault`, a nested deep link: 200 with exactly one CSP header equal to `apps/web/csp.ts`. App assets served. `/auth/prelogin` 200 and `/api/v1/resources` 401 through the proxy. `/openapi.json` not proxied. TLS without SNI. Plain HTTP refused. API has no published port. Both containers uid 10001, read-only rootfs, `cap_drop: ALL`, no-new-privileges. API image: Node 22, no gcc/g++/cc/make/python/npm/npx/corepack/yarn/pnpm. 13 tables after the startup migration. `pm_data` survives `down`/`up`. No secret bytes in `docker history`, `inspect`, any layer or the logs. No `.env`/`.db`/`.git` file in any layer. Result: 0 failures. |
| `qa-probes.sh` / `.out.txt` | P1: a marker row written to `/data/pm.db` survives `down`/`up`. P2: the layer scanner finds a planted `.env` and a planted secret (it is not vacuous). P3: with a corrupt DB, the migration fails, the API exits 1 after 5 restarts (`on-failure:5`), web stays `created`, and the proxy serves nothing. |
| `qa-probes2.sh` / `.out.txt` | Clean rebuild, then the PR's `deploy/smoke/web-tls-modes.sh`: 10 PASS. Proxy matcher probes: dot-segment and encoded variants of `/openapi.json` (`--path-as-is`) all reach the SPA fallback, never the API. |
| `qa-mutants.sh` / `.out.txt`, `mut-*.pass-fail.txt` | Mutation check of the CI smoke `deploy/smoke/compose-smoke.sh`. Control: 33 PASS. Killed: M1 CSP drift (4 FAIL), M2 API port published, M3 `Server` kept, M4 `JWT_SECRET` fallback default (phase 2 fails), M6 HSTS in internal mode, M7 `/openapi.json` proxied. **Survivor: M5**, which drops `migrate.ts` from the API CMD. The smoke does not check that migrations ran (ADR-012 §7 does not require it). Follow-up card `t_540074a2`. The first mutant run was invalid (my harness used an upper-case compose project name, rejected by compose), so it is not published and not counted. It was re-run. |
| `ci-52986812011-docker-images.pass-fail.txt`, `ci-log-digest.txt` | CI job `docker-images` on head `3aa8afb`: images built with `docker compose build --pull` (no push step), smoke 33 PASS / 0 FAIL on `https://<runner IP>:8443`. |

Publication note: in `qa-mutants.sh` the M4 mutant's fallback literal (a plain synthetic word, not a secret) is shown as `<M4-FALLBACK-LITERAL>`, because the repo's gitleaks `generic-api-key` rule matches `JWT_SECRET: ${JWT_SECRET:-<word>}`. Every other file is byte-for-byte the run output, with the LAN address replaced and ANSI codes stripped.

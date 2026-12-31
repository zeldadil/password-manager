# Evidence: t_9153d518 (docs: run the app with Docker)

Verification of the Docker commands in `docs/development/setup.md` §9 and of the
README "Docker quick start (LAN)", on 2026-12-31, against `master` at `fd9ccb9`
(PR #249, `t_d91d323b`).

Host: Ubuntu 24.04 (Linux 6.8), Docker Engine 29.8.0, Docker Compose v5.5.1,
OpenSSL 3.0.13. The LAN address is replaced by `<LAN-IP>` in every log.

## Why the run differs from the documented commands

The host already runs a permanent stack from another clone, with the default
project name `password-manager`, host port 8443 and subnet `172.31.250.0/29`.
architect asked not to touch it. So this run used, in a throw-away clone:

- project name `-p pm-docs`;
- host port `28543` (`PM_HTTPS_PORT` and the port in `PM_SITE_ADDRESS`);
- [`pmv-net.override.yaml`](pmv-net.override.yaml), which moves the network to
  `172.31.253.0/29` and `TRUST_PROXY` to the new `web` address (setup.md §9.7).

Everything else is `compose.yaml` and `.env.example` as merged.

## Files

| File | What it is |
|---|---|
| [`t9153-up.sh`](t9153-up.sh) | `.env` from `.env.example`, `chmod 600`, secrets with `openssl rand`, `PM_SITE_ADDRESS` from `hostname -I`, then `docker compose up -d --build` and `ps`. Prints secret lengths only. |
| [`t9153-verify-up.log`](t9153-verify-up.log) | Its output. |
| [`t9153-checks.sh`](t9153-checks.sh) | `/health` with `-k`, without trust (curl exit 60), root certificate copied with `docker compose cp`, `curl --cacert`, leaf certificate, headers, plain HTTP, `localhost` vs `127.0.0.1`, API port bindings, `down` (volumes kept), `up -d`, same root still trusted. |
| [`t9153-verify-checks.log`](t9153-verify-checks.log) | Its output. |
| [`t9153-update.sh`](t9153-update.sh) | The §9.6 update commands, run after review round 1: `.env` rebuilt from the env of the running `pm-docs` containers (mode 600, never printed, removed at the end), `git pull`, `docker compose up -d --build`, then status, image IDs, volumes and `/health`. |
| [`t9153-verify-update.log`](t9153-verify-update.log) | Its output. |

Note on the key length: `t9153-verify-up.log` prints `PRELOGIN_FAKE_KEY=<43 chars>`.
That is an artifact of the script: `read` with `IFS='='` drops the trailing `=`
padding. `awk` in `t9153-checks.sh` measures the real value: 44 characters. The API
accepted it (healthy), and it refuses any key that is not 44-character padded base64.

## Commands run by hand (outputs copied from the terminal)

The images are the ones built by `t9153-up.sh` at `fd9ccb9`. The first command was
re-run after review round 1, with `JWT_SECRET=""` written explicitly, on the image
rebuilt by `t9153-update.sh` (same commit). The output did not change.

```text
$ docker run --rm -e NODE_ENV=production -e PRELOGIN_FAKE_KEY="$(openssl rand -base64 32)" -e JWT_SECRET="" password-manager-api:local
[migrate] All migrations applied successfully.
[api] startup refused: JWT_SECRET must be set in production
exit=1

$ docker run --rm -e NODE_ENV=production -e JWT_SECRET=test-secret-x -e PRELOGIN_FAKE_KEY= password-manager-api:local 2>&1 | tail -1
[api] startup refused: PRELOGIN_FAKE_KEY must be set in production
exit=1

$ docker run --rm -e NODE_ENV=production -e JWT_SECRET=test-secret-x -e PRELOGIN_FAKE_KEY="$(openssl rand -hex 32)" password-manager-api:local 2>&1 | tail -1
[api] startup refused: PRELOGIN_FAKE_KEY must be the standard base64 encoding of exactly 32 bytes
exit=1

$ docker run --rm -e PM_SITE_ADDRESS=http://192.0.2.10:8443 password-manager-web:local
[web] startup refused: PM_SITE_ADDRESS must start with https:// (plain HTTP is never served)
exit=1

$ docker run --rm -e PM_SITE_ADDRESS=https://192.0.2.10:8443 -e PM_TLS_CERT=/x password-manager-web:local
[web] startup refused: set both PM_TLS_CERT and PM_TLS_KEY, or neither (Caddy's internal CA)
exit=1

$ docker compose -p pm-docs-x config     # in a directory holding only compose.yaml, no .env
error while interpolating services.web.environment.PM_SITE_ADDRESS: required variable PM_SITE_ADDRESS is missing a value: set PM_SITE_ADDRESS in .env, for example https://192.0.2.10:8443
exit=1

$ docker network create --subnet 172.31.250.0/29 t9153probe
Error response from daemon: invalid pool request: Pool overlaps with other one on this address space
exit=1

$ docker compose -p pm-docs ... logs web
web-1  | [web] site host <LAN-IP>, TLS mode internal
```

The CSP header of `GET /vault` through Caddy was compared, as a whole string, with
the SEC-001 value quoted in `docs/architecture/deployment-diagram.md`: equal.
`/openapi.json` through Caddy returned `content-type: text/html; charset=utf-8`
(the web app fallback, not the API contract).

## Not run

- Any browser step: opening the page, accepting the warning, importing the root
  certificate into Firefox or the system store (`update-ca-certificates`).
- The operator-certificate mode (`PM_TLS_CERT`, `PM_TLS_KEY` both set).
- An update to a newer `master` (new code, new migrations): there is none yet.
  `git pull` + `docker compose up -d --build` were run with no newer commit
  (`t9153-update.sh`).
- The documented commands with the default project name, port 8443 and the default
  subnet, for the reason above.
- A cold build: the Docker build cache on this host already held the layers, so the
  12 s of `up -d --build` in the log is not a first-build time.

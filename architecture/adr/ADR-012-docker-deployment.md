# ADR-012: Docker deployment (pm-v1)

- **Status:** Proposed. qa review required before any implementation card starts.
- **Date:** 2026-12-31
- **Card:** `t_73621cf3`. Implementation is `t_d91d323b` (backend), verification is `t_d8d4dcc4` (qa), and
  documentation is `t_9153d518` (docs).
- **Decider:** architect (delegated by the project owner).
- **Normative inputs:** ADR-002 §3 (the three runtime units), ADR-008 Part C §11 (`TRUST_PROXY`), SEC-001 Vector 3
  (the web CSP, value in `apps/web/csp.ts`), and the deployment diagram's open questions
  (`docs/architecture/deployment-diagram.md`).
- **Origin:** this decision is original to this project. Nothing in it is taken from the reference product.

## Context

The project owner wants to start the application with Docker and to test it from other machines on the local
network. The repository has no deployment configuration. The deployment diagram lists the reverse proxy product, the
certificate process and the host layout as open questions for architect. This ADR closes those questions for a
single-host Docker deployment.

Facts on `master` (`e648b92`) that constrain the design:

1. **WebCrypto needs a secure context.** The browser exposes `crypto.subtle` only on HTTPS or `localhost`. Over plain
   HTTP on a LAN address, account creation and unlock fail. So a LAN deployment must use HTTPS. This was checked on
   2026-12-31: a Chromium client on `https://<LAN-IP>:8443` reported `isSecureContext === true`, and the full flow
   worked (register, sign in, create an entry, see it in the vault).
2. The API speaks plain HTTP only. It serves no static files. The web app calls `/auth/*` and `/api/v1/*` with
   relative URLs, so a single origin must serve both the static files and the API paths.
3. **The compiled API output does not run.** `pnpm --filter @password-manager/api build` emits `dist/src/*.js` with
   extension-less ESM imports (`ERR_MODULE_NOT_FOUND`), and `package.json` `main` points to `dist/index.js`, which does
   not exist. The supported runtime today is `tsx src/index.ts` (the `start` script).
4. The API does **not** run migrations at startup. `src/migrate.ts` does that as a separate step.
5. The database is one SQLite file opened by `better-sqlite3`, which is a native module.

## Decision

### §1 Topology: two containers, one exposed port

| Service | Image | Listens on | Exposed to the host |
|---|---|---|---|
| `web` | Caddy 2. The image is built in two stages: stage 1 runs `vite build` (Node 22, pnpm 9.12.0); stage 2 copies `apps/web/dist` into the Caddy image. | 443 inside the container | **yes**, the only published port (host port configurable, default `8443`) |
| `api` | Node 22 (Debian slim), built in several stages | `0.0.0.0:3000` inside the compose network | **no** (no `ports:` entry) |

- `web` serves the static files and forwards **only** `/auth/*`, `/api/v1/*` and `/health` to `api:3000`. Every
  other path falls back to `index.html` (client-side routing).
- `api` is reachable only through `web`. It sets `HOST=0.0.0.0` inside its container. That is safe there because the
  container has no published port.

### §2 TLS: Caddy is the only TLS end

- By default, Caddy uses `tls internal`: a local certificate authority that Caddy creates and stores on a named volume
  (`caddy_data`), so the certificate survives restarts. The site address comes from `PM_SITE_ADDRESS`, for example
  `https://192.168.1.150:8443`. Users accept the browser warning once, or install Caddy's root certificate (the docs
  card explains how).
- **Option:** the operator mounts a certificate and key and sets `PM_TLS_CERT` and `PM_TLS_KEY`. In that case Caddy
  uses them instead of `tls internal`.
- Plain HTTP is never served. An HTTP request gets a redirect to HTTPS, or no listener at all.
- No public ACME by default: the target is a LAN. Public deployment with ACME is out of scope for this ADR.

### §3 Security headers sent by Caddy

- `Content-Security-Policy`: the exact value of `WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts`, on every
  document response. The image build **generates** the Caddyfile header from `csp.ts`, or a CI check compares the two
  strings. The policy is never retyped by hand, so the two cannot drift apart.
- `Strict-Transport-Security: max-age=31536000` (no `preload`, because certificates can be internal),
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- `Server` header removed.

### §4 API image and runtime

- **Runtime is `tsx src/index.ts`** (fact 3). The image installs production dependencies plus `tsx`, built for Node
  22, including the native `better-sqlite3` module. The build toolchain (python3, make, g++) stays in the build stage
  only. A runnable compiled output is a separate follow-up and is not a prerequisite.
- The container runs as a non-root user (uid 10001), with a read-only root filesystem except for the data volume and
  `/tmp`.
- **Migrations at startup:** the container command runs `tsx src/migrate.ts`, then starts the server only if the
  migrations succeed. A migration failure stops the container: it never starts on a half-migrated database.
- `HEALTHCHECK` calls `GET /health`. `web` waits for `api` to be healthy (`depends_on: condition: service_healthy`).

### §5 Data

- SQLite file on a named volume `pm_data`, mounted at `/data`, with `DATABASE_URL=/data/pm.db` (a plain path, as
  setup.md §3 requires).
- `docker compose down` keeps the volume. Only `down -v` deletes data, and the docs must say so in bold.
- Backup and restore of the volume are out of scope here (Phase 3 hardening, separate card).

### §6 Secrets and environment

- `NODE_ENV=production` in `api`. The API then **refuses to start** without `JWT_SECRET` and `PRELOGIN_FAKE_KEY`.
  That is existing behaviour, and it is relied on here.
- Secrets come from a git-ignored `.env` file next to `compose.yaml`. A committed `.env.example` holds placeholders
  only, never a usable value, and shows how to generate them (`openssl rand -hex 32`).
- Secrets are never `ARG` or `ENV` in a Dockerfile, so they never appear in image layers. They are never logged.
- `TRUST_PROXY` is set to the `web` container's address on a compose network with a **fixed subnet**, for example
  `172.31.250.0/29` with `web` at `.2`. Per ADR-008 C §11 it is an explicit address, never `true`, a hop count or
  `/0`.
- `AUTO_LOCK_TIMEOUT_MS` keeps its default. It can be overridden in `.env`.

### §7 CI

- One job builds both images (`docker build`, no push). A smoke step starts the stack with throw-away synthetic
  secrets and checks three things through `web`: `GET /health` returns 200, `GET /login` returns 200 with the exact CSP
  header, and the API port is not published.
- The new job is **not** added to the required checks until it has run green on master for a week, to avoid blocking
  merges on a new and possibly flaky job. architect adds it to branch protection afterwards.

## Consequences

- A single command starts the whole product on one host: `docker compose up -d --build`. LAN users reach
  `https://<host>:8443`.
- PostgreSQL stays planned and is not part of this ADR. Switching databases later will add a service, not change the
  topology.
- The internal certificate authority causes a browser warning until its root certificate is installed. This is
  accepted for a LAN.
- Running TypeScript through `tsx` in production costs a little startup time. The cost is accepted until the
  compiled output is fixed.

## Rejected alternatives

- **Plain HTTP on the LAN:** rejected. WebCrypto does not work outside a secure context (fact 1).
- **nginx with self-signed certificates generated by a script:** rejected. It means more moving parts (certificate
  generation, renewal, CA trust) for the same result as Caddy `tls internal`.
- **API serving the static files itself:** rejected. It would add a static plugin and a second TLS question to the
  security-critical process, against ADR-002 §3, which keeps the units separate.
- **One container running both processes:** rejected. It would need a process supervisor and would mix the proxy's
  and the API's privileges.

## Acceptance mapping

| Card | Criteria driven by this ADR |
|---|---|
| `t_d91d323b` (backend) | §1, §2, §3, §4, §5, §6 and §7 |
| `t_d8d4dcc4` (qa) | §1 (API not reachable from the LAN), §3 (exact CSP), §5 (data survives `down`/`up`), §6 (no secret in layers or logs) |
| `t_9153d518` (docs) | §2 (certificate acceptance or root install), §5 (`down -v` warning), §6 (`.env` generation) |

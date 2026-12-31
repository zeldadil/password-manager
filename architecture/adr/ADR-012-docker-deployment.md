# ADR-012: Docker deployment (pm-v1)

- **Status:** Proposed (revision 2). qa review required before any implementation card starts. Revision 2 answers
  the qa fail in comment 1564 on `t_73621cf3`.
- **Date:** 2026-12-31
- **Card:** `t_73621cf3`. Implementation is `t_d91d323b` (backend), verification is `t_d8d4dcc4` (qa), and
  documentation is `t_9153d518` (docs). The startup check of `JWT_SECRET` (§6) is backend card `t_44832853`,
  which comes before `t_d91d323b`.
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
- Caddy sets **no** `trusted_proxies`, and must keep that default. With it, Caddy drops any `X-Forwarded-For` the
  client sends and writes the real client address itself. So `TRUST_PROXY=<web address>` (§6) gives correct
  per-client rate-limit buckets (ADR-008 C §11), and a client cannot spoof its address. `t_d8d4dcc4` tests a spoofed
  `X-Forwarded-For`.
- `/openapi.json` is **not** proxied, on purpose: the API contract is not served to LAN clients. `/health` is
  proxied. It shows the API version, which is accepted.

### §2 TLS: Caddy is the only TLS end

- By default, Caddy uses `tls internal`: a local certificate authority that Caddy creates and stores on a named volume
  (`caddy_data`), so the certificate survives restarts. The site address comes from `PM_SITE_ADDRESS`, for example
  `https://192.168.1.150:8443`. Users accept the browser warning once, or install Caddy's root certificate (the docs
  card explains how).
- **An IP address as the site address needs `default_sni`.** Browsers send no SNI for an IP literal (RFC 6066).
  Without a default, Caddy aborts the TLS handshake (qa reproduced this: curl exit 35, openssl "internal error").
  Whenever `PM_SITE_ADDRESS` holds an IP, the Caddyfile sets the global option `default_sni <that IP>`. The §7 smoke
  step connects to the IP itself, so no SNI is sent. qa reproduced the same failure with the Caddy CLI
  `reverse-proxy` command, so the CLI does not remove this need. Why the 2026-12-31 client test succeeded is not
  established, and this ADR does not rely on it.
- **Option:** the operator mounts a certificate and key and sets `PM_TLS_CERT` and `PM_TLS_KEY`. In that case Caddy
  uses them instead of `tls internal`.
- Plain HTTP is never served. An HTTP request gets a redirect to HTTPS, or no listener at all.
- No public ACME by default: the target is a LAN. Public deployment with ACME is out of scope for this ADR.

### §3 Security headers sent by Caddy

- `Content-Security-Policy`: the exact value of `WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts`, on every
  document response. The image build **generates** the Caddyfile header from `csp.ts`, or a CI check compares the two
  strings. The policy is never retyped by hand, so the two cannot drift apart.
- `Strict-Transport-Security` **only when the operator provides the certificate** (`PM_TLS_CERT`/`PM_TLS_KEY`):
  `max-age=31536000`, no `preload`. With `tls internal`, no HSTS is sent. Losing `caddy_data` creates a new local
  certificate authority, and HSTS would then turn the bypassable warning into a certificate error that users cannot
  get past for the whole max-age. On an IP literal, browsers ignore HSTS anyway.
- `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- These headers, CSP included, are on every document response, deep links included (for example `GET /vault`
  through the fallback to `index.html`).
- `Server` header removed.

### §4 API image and runtime

- **Runtime is `tsx src/index.ts`** (fact 3). The image installs production dependencies plus `tsx`, built for Node
  22, including the native `better-sqlite3` module. The build toolchain (python3, make, g++) stays in the build stage
  only. A runnable compiled output is a separate follow-up and is not a prerequisite.
- The container runs as a non-root user (uid 10001), with a read-only root filesystem except for the data volume and
  `/tmp`.
- **Migrations at startup:** the container command runs `tsx src/migrate.ts`, then starts the server only if the
  migrations succeed. A migration failure stops the container: it never starts on a half-migrated database.
- Restart policy: `api` uses `restart: on-failure:5`, so a failing migration or a refused secret stops after 5
  attempts instead of looping forever. Each attempt is safe, because the migrator rolls back. `web` uses
  `restart: unless-stopped`.
- `HEALTHCHECK` calls `GET /health`. `web` waits for `api` to be healthy (`depends_on: condition: service_healthy`).

### §5 Data

- SQLite file on a named volume `pm_data`, mounted at `/data`, with `DATABASE_URL=/data/pm.db` (a plain path, as
  setup.md §3 requires).
- `docker compose down` keeps the volume. Only `down -v` deletes data, and the docs must say so in bold.
- Backup and restore of the volume are out of scope here (Phase 3 hardening, separate card).

### §6 Secrets and environment

- `NODE_ENV=production` in `api`.
  - **On `master` today**, the API refuses to start without a valid `PRELOGIN_FAKE_KEY`. **It still starts without
    `JWT_SECRET`**: `/health` answers 200, and the error appears only at the first token signature (qa, comment
    1564).
  - **Decision: fail fast.** In production, the API must refuse to start when `JWT_SECRET` is missing or empty, with
    the same kind of message as for `PRELOGIN_FAKE_KEY`. Backend card `t_44832853` makes this change before
    `t_d91d323b`. Without it, the healthcheck would report healthy an API that cannot open a session.
- Secrets come from a git-ignored `.env` file next to `compose.yaml`. A committed `.env.example` holds placeholders
  only, never a usable value, and shows how to generate them:
  - `PRELOGIN_FAKE_KEY`: `openssl rand -base64 32`. The API requires the standard padded base64 encoding of exactly
    32 bytes. A hex key is refused at startup, as setup.md §3 says.
  - `JWT_SECRET`: `openssl rand -hex 32`. It has no format rule.
- Secrets are never `ARG` or `ENV` in a Dockerfile, so they never appear in image layers. They are never logged.
- **The build context excludes secrets.** A `.dockerignore` at the root excludes `.env*` (except `.env.example`),
  `.git`, `node_modules` and `*.db`. Without it, a `COPY . .` would put an operator's local `.env` into a layer.
  `t_d8d4dcc4` checks every layer.
- `TRUST_PROXY` is set to the `web` container's address on a compose network with a **fixed subnet**, for example
  `172.31.250.0/29` with `web` at `.2`. Per ADR-008 C §11 it is an explicit address, never `true`, a hop count or
  `/0`.
- `AUTO_LOCK_TIMEOUT_MS` keeps its default. It can be overridden in `.env`.

### §7 CI

- One job builds both images (`docker build`, no push). A smoke step starts the stack with throw-away synthetic
  secrets and connects to an **IP address**, so no SNI is sent (§2). Through `web`, it checks four things:
  - `GET /health` returns 200;
  - `GET /login` and the deep link `GET /vault` return 200 with the exact CSP header;
  - the API port is not published;
  - started **without** `JWT_SECRET`, `api` refuses to start and `web` does not become healthy (§6).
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
| `t_44832853` (backend, before `t_d91d323b`) | §6 fail fast |
| `t_d91d323b` (backend) | §1, §2 (`default_sni`), §3, §4, §5, §6 (`.dockerignore`, key formats) and §7 |
| `t_d8d4dcc4` (qa) | §1 (API not reachable from the LAN, spoofed `X-Forwarded-For` ignored), §3 (exact CSP, deep links included), §5 (data survives `down`/`up`), §6 (no secret in layers or logs, no `.env` in any layer) |
| `t_9153d518` (docs) | §2 (certificate acceptance or root install), §3 (no HSTS with `tls internal`), §5 (`down -v` warning), §6 (`.env` generation, base64 for `PRELOGIN_FAKE_KEY`). It also closes the open questions of `deployment-diagram.md` (proxy, certificate, host layout, HSTS). |

# Deployment diagram (pm-v1)

This page shows where the parts of the password manager run, which network zones they sit in, and where TLS starts
and ends. It covers the browser extension (client), the web app (static files), the backend API (a Node process), the
database, and external services.

- **Verified against:** `master` at `312fc0c` (2026-12-30), by reading the code listed in [Sources](#sources). The
  [Content-Security-Policy section](#content-security-policy-header-on-the-reverse-proxy) was checked against SEC-001
  at `f6a5aa3` (2026-12-30).
- **Normative references:** [ADR-008](../../architecture/adr/ADR-008-auth-protocol-pm-v1.md) Part C §11 (client IP
  behind a reverse proxy, `TRUST_PROXY`), [ADR-002](../../architecture/adr/ADR-002-overall-architecture.md) §3 (the
  three runtime units), [ADR-005](../../architecture/adr/ADR-005-extension-bridge-protocol.md) §3 and §7 (extension
  origin and transport, status Proposed, not implemented), SEC-001
  [Vector 3](../../architecture/adr/SEC-001-threat-model.md#vector-3-hostile-browser-extension--malicious-web-page)
  (web app Content-Security-Policy).
- **Related pages:** the [component diagram](component-diagram.md) shows what is inside each unit. The
  [data flow diagram](data-flow-diagram.md) shows what data crosses each boundary.

If this page and an ADR disagree, the ADR wins. If this page and the code disagree, the code is the current state:
report the gap so the page can be fixed.

## What the repository decides, and what it does not

The repository has **one deployment configuration**: a single-host Docker stack (`compose.yaml`, decided by
[ADR-012](../../architecture/adr/ADR-012-docker-deployment.md), card `t_d91d323b`). Caddy is the reverse proxy and the
only TLS end, with its internal certificate authority by default, and the API runs in a second container on the same
host, never published. How to run it: [setup guide §9](../development/setup.md#9-run-the-app-with-docker-lan). There is
no deployment pipeline (the CI only builds and tests). The production topology on this page stays a **reference
topology** for any other layout: each part of it is either fixed by code and ADRs, or marked as an open question (see
[Open questions](#open-questions)).

| Fact | Source | State on `master` |
|---|---|---|
| The API speaks plain HTTP only. Fastify is created without TLS options, so the API cannot end TLS itself. | `apps/services/api/src/server.ts`, `src/index.ts` | Implemented |
| The API binds `HOST`:`PORT`, default `127.0.0.1:3000` (loopback only). | `apps/services/api/src/config.ts` | Implemented |
| The web app calls the API with relative URLs (`/auth/*`, `/api/v1/*`). So in production one origin must serve both the static files and the API paths: a reverse proxy. | `apps/web/dev-proxy.ts` (header comment), `apps/web/src/api/client.ts` | Implemented (client side) |
| The API serves no static files. The web app build (`vite build`, output `apps/web/dist`) must be served by something else. | `apps/services/api/package.json` (no static plugin), `apps/web/package.json` | Implemented |
| A reverse proxy in front of the API is the production case. The API trusts `X-Forwarded-For` only from the proxy addresses listed in `TRUST_PROXY`. | ADR-008 C §11 | **Decided, not implemented.** Card `t_61eb3e4a` (backend, todo). Today `trustProxy` is off and `request.ip` is the socket peer. |
| The database is one SQLite file opened in the API process by `better-sqlite3`. There is no database server and no network hop. | `apps/services/api/src/db.ts` | Implemented |
| PostgreSQL is the production database target. | PROJECT_BRIEF.md, README.md | **Planned** |
| The Firefox extension calls the API directly over HTTPS from its background worker. The manifest scaffold asks for the host permission `https://api.example.test/*`. | ADR-002 §3.3, ADR-005 §7, `apps/browser-firefox/manifest.json` | **Planned.** Only the manifest exists. |
| Secrets come from the environment: `JWT_SECRET` and `PRELOGIN_FAKE_KEY`. Both are required when `NODE_ENV=production`. | `apps/services/api/src/auth/jwt.ts`, `src/auth/prelogin-key.ts`, README.md | Implemented |
| Logs go to stdout; the API writes no log file and does not rotate. With any `NODE_ENV` other than `development`, unset or `test`, it writes pino JSON at level `warn` with redaction: one line per error response (route pattern, never the URL) and security events such as `resource_secret_iv_reuse` (SEC-001 Decision 4). Docker collects the log; rotation is the Docker log driver's job, and `compose.yaml` sets none. | `apps/services/api/src/logger.ts` (card `t_3dde3705`), [setup guide §9.9](../development/setup.md#99-logs) | Implemented. Alerting on the security event is left to the operator. |

## How to read the diagrams

- **Solid** boxes and arrows exist on `master`, or follow directly from code on `master`.
- **Dashed** boxes and arrows are **planned** (decided in an ADR or a card, code not written yet), or are an **open
  question** (written as "open" in the label).
- **Zones** are drawn as outlined groups and named Z1 to Z5 (see [Network zones](#network-zones)).
- **TLS** is marked with a lock word in the arrow label: "HTTPS" means TLS on that hop, "HTTP" means no TLS.
- Host names and IP addresses are synthetic (`*.example.test`, RFC 5737 documentation ranges).

## Production reference topology

```mermaid
flowchart LR
  subgraph Z1["Z1: user device (untrusted network side)"]
    tab["Firefox tab<br/>web app (apps/web)<br/>origin https://vault.example.test"]
    ext["Firefox extension<br/>apps/browser-firefox, MV3<br/>background worker (planned)"]
  end

  subgraph Z2["Z2: public network (untrusted)"]
    net(("Internet / LAN"))
  end

  subgraph HOST["Server host (reference layout: one host)"]
    subgraph Z3["Z3: edge, the only exposed listener"]
      rp["Reverse proxy<br/>TLS ENDS HERE (port 443)<br/>serves apps/web/dist as static files<br/>forwards /auth/* and /api/v1/* only<br/>appends client IP to X-Forwarded-For<br/>sends the SEC-001 CSP header<br/>product and config: open"]
      cert[["TLS certificate + private key<br/>issuance and renewal: open"]]
    end

    subgraph Z4["Z4: application, loopback only"]
      api["Backend API<br/>Node 22 + Fastify 5<br/>HTTP on 127.0.0.1:3000<br/>env: NODE_ENV=production,<br/>JWT_SECRET, PRELOGIN_FAKE_KEY,<br/>TRUST_PROXY (planned)"]
    end

    subgraph Z5["Z5: data at rest, local disk"]
      db[("SQLite file<br/>DATABASE_URL<br/>better-sqlite3, in-process")]
    end
  end

  pg[("PostgreSQL<br/>production target (planned)<br/>placement and TLS: open")]

  tab -->|"HTTPS: GET / (static files)<br/>POST /auth/*, /api/v1/*"| net
  ext -.->|"HTTPS: /auth/*, /api/v1/*<br/>own JWT session (planned)"| net
  ext -.->|"postMessage bridge<br/>in the browser, no network (planned)"| tab
  net -->|"HTTPS, TCP 443"| rp
  cert --- rp
  rp -->|"HTTP, no TLS<br/>loopback 127.0.0.1:3000"| api
  api -->|"file I/O, no network"| db
  api -.->|"SQL over the network (planned)"| pg

  classDef planned stroke-dasharray: 5 5
  classDef tlsend fill:#fff3cd,stroke:#b7950b,color:#000
  class ext,pg planned
  class rp tlsend
```

Why the layout looks like this:

- **TLS has one termination point: the reverse proxy.** The API has no TLS listener, so TLS cannot reach it. The
  proxy is the only component that holds a certificate and a private key.
- **The proxy reaches the API over plain HTTP on loopback.** With the API default `HOST=127.0.0.1`, only a process on
  the same host can connect, so the unencrypted hop never leaves the machine. This is why the reference layout puts
  the proxy and the API on one host. Running them on two hosts needs `HOST` set to a non-loopback address, and the
  proxy-to-API hop then crosses a network in clear: that layout is an open question, not a supported one.
- **The API is never exposed directly in production.** ADR-008 C §11 describes direct exposure (`TRUST_PROXY` unset)
  as the development case, and asks the API to log a warning when it runs in production without `TRUST_PROXY`.
- **What TLS protects.** Resource secrets and the wrapped vault key are already AES-256-GCM ciphertext when they leave
  the browser, so their confidentiality does not depend on TLS. TLS protects `authProof`, the access and refresh
  tokens, and the plaintext metadata (names, usernames, URIs). See the
  [data flow diagram](data-flow-diagram.md#encryption-zones).

## TLS termination points

| Hop | Protocol | TLS | Where TLS ends | State |
|---|---|---|---|---|
| Browser tab → reverse proxy | HTTPS | Yes | Reverse proxy (Z3) | Reference topology. Docker deployment: Caddy in the `web` container (ADR-012 §2). |
| Extension background worker → reverse proxy | HTTPS | Yes | Reverse proxy (Z3), under the API host name of the manifest | **Planned.** Host name: see [Open questions](#open-questions). |
| Reverse proxy → API | HTTP | **No** | Not applicable: plain HTTP on loopback, or on the private compose network in the Docker deployment | Follows from code (no TLS in Fastify, default bind `127.0.0.1`). In Docker, the API binds `0.0.0.0` inside a container that has no published port (ADR-012 §1). |
| API → SQLite | File I/O | Not applicable | No network hop | Implemented |
| API → PostgreSQL | SQL over TCP | Open | Open | **Planned** |
| Extension ↔ web app | `postMessage` | Not applicable | Inside the browser, origin-checked (ADR-005 §3) | **Planned** |
| Development: browser → Vite → API | HTTP | **No** | No TLS anywhere | Implemented (see below) |

## Request path through the reverse proxy

How one request crosses the zones, and how the API should learn the real client address. Steps marked "planned" depend
on card `t_61eb3e4a` (ADR-008 C §11).

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (Z1)<br/>client 203.0.113.7
  participant P as Reverse proxy (Z3)<br/>TLS ends here
  participant A as Backend API (Z4)<br/>127.0.0.1:3000
  participant D as SQLite file (Z5)

  B->>P: HTTPS POST /auth/prelogin (TLS session with the proxy)
  Note over P: TLS ends. Path matches /auth/*, so forward.<br/>Static paths are served by the proxy itself.
  P->>A: HTTP POST /auth/prelogin<br/>X-Forwarded-For: 203.0.113.7<br/>socket peer = 127.0.0.1
  alt Today (master): trustProxy off
    Note over A: request.ip = 127.0.0.1 (the proxy).<br/>Every client shares one prelogin bucket (20 per minute).
  else Planned (t_61eb3e4a): TRUST_PROXY=127.0.0.1
    Note over A: request.ip = rightmost X-Forwarded-For entry<br/>not in TRUST_PROXY = 203.0.113.7.<br/>Leftmost (client-written) entries are never used.<br/>IPv4-mapped IPv6 is keyed as IPv4, native IPv6 by /64.
  end
  A->>D: read salt, kdfParams, verifierSecret
  D-->>A: row
  A-->>P: HTTP 200 (JSON)
  P-->>B: HTTPS 200 (JSON)
```

The proxy must **add** the address of its TCP peer to `X-Forwarded-For`, not trust or rewrite what the client sent.
`TRUST_PROXY` must list exactly the proxy's own address as the API sees it (here `127.0.0.1`). ADR-008 C §11 forbids
the value `true` and hop counts: with them, any client that reaches the API directly could choose its own address.

## Development topology (implemented)

Under `pnpm dev`, the Vite dev server plays the role of the reverse proxy. Nothing uses TLS. Every listener is on
loopback by default. This is the setup that [the setup guide](../development/setup.md) §7.3 describes.

```mermaid
flowchart LR
  subgraph DEV["Developer machine, loopback only"]
    tab["Firefox tab<br/>http://localhost:5173"]
    vite["Vite dev server :5173<br/>serves the SPA from source<br/>proxies ^/auth/ and ^/api/v1/<br/>apps/web/dev-proxy.ts"]
    api["Backend API<br/>HTTP 127.0.0.1:3000<br/>NODE_ENV=development"]
    db[("SQLite file<br/>./dev.db")]
  end

  tab -->|"HTTP, no TLS"| vite
  vite -->|"HTTP, no TLS<br/>API_PROXY_TARGET, else http://HOST:PORT,<br/>else http://127.0.0.1:3000"| api
  api -->|"file I/O"| db
```

In development the API accepts a missing `JWT_SECRET` (built-in fallback) and a missing `PRELOGIN_FAKE_KEY` (random
key per process, with a warning). In production both are required, and the API refuses to start without
`PRELOGIN_FAKE_KEY`.

## Network zones

| Zone | What runs there | Inbound traffic allowed | Trust |
|---|---|---|---|
| Z1: user device | Firefox: the web app tab; the extension (planned). The master password, derived keys and the unwrapped vault key live here, in memory only. | None from the network: the browser starts every connection. | Trusted by the user. Untrusted by the server, which checks every request. |
| Z2: public network | Internet or LAN between the device and the server | Not applicable | Untrusted. Everything crossing it is HTTPS. |
| Z3: edge | Reverse proxy, TLS certificate and key, the built static files of the web app | HTTPS on TCP 443 from Z2 only. The only listener exposed beyond the host. | Holds the TLS private key, so a compromise exposes tokens and plaintext metadata in transit, but not resource secrets (already encrypted). |
| Z4: application | Backend API, one Node process. `JWT_SECRET` and `PRELOGIN_FAKE_KEY` in its environment. | HTTP on `127.0.0.1:3000` from the reverse proxy only (loopback). | Holds no vault key and runs no key derivation (ADR-008 C §8). |
| Z5: data at rest | SQLite file on the host's local disk (planned: PostgreSQL) | None: the file is opened by the API process. | Nothing secret in plaintext; see the [data flow diagram](data-flow-diagram.md#trust-boundaries). The file is the whole vault store. |

## Runtime units

| Unit | Artifact | How it runs | Listens on | Configuration |
|---|---|---|---|---|
| Web app | `apps/web/dist` from `pnpm --filter ./apps/web build` (`tsc -b && vite build`) | Static files served by the reverse proxy. The Argon2id WASM ships as a bundled asset, not from a CDN. | Through the proxy only | None at runtime: relative API URLs. |
| Backend API | `apps/services/api` | `pnpm --filter @password-manager/api start` (`tsx src/index.ts`). Stops cleanly on `SIGTERM`. Migrations: `pnpm migrate`. Container image: `apps/services/api/Dockerfile`, which runs the migrations, then the server (ADR-012 §4). | `HOST`:`PORT`, default `127.0.0.1:3000`, HTTP | `NODE_ENV`, `HOST`, `PORT`, `DATABASE_URL`, `AUTO_LOCK_TIMEOUT_MS`, `JWT_SECRET`, `PRELOGIN_FAKE_KEY`, `TRUST_PROXY`. Variable names only: never put a value in a file under version control. |
| Database | SQLite file | Opened by the API with `PRAGMA foreign_keys = ON` | No listener | `DATABASE_URL` (a file path, default `./dev.db`) |
| Reverse proxy | Docker deployment: Caddy 2, `deploy/web/` (ADR-012). Any other layout: not in the repository. | Docker: the `web` container. Otherwise open. | TCP 443 (HTTPS); host port `PM_HTTPS_PORT`, default 8443, in Docker | Open. Must forward only `/auth/*` and `/api/v1/*` to the API, must append to `X-Forwarded-For`, and must send the SEC-001 `Content-Security-Policy` header on every document of the web app ([below](#content-security-policy-header-on-the-reverse-proxy)). |
| Browser extension | `apps/browser-firefox` (manifest only) | Installed in Firefox. Distribution channel: open. | No listener | Web app origin fixed at build time (ADR-005 §3.1); API host permission in the manifest. |

## Content-Security-Policy header on the reverse proxy

[SEC-001](../../architecture/adr/SEC-001-threat-model.md#vector-3-hostile-browser-extension--malicious-web-page)
Vector 3 fixes the web app policy (decision `t_c1c9b52e`, 2026-12-30). In production, the **reverse proxy** sends it
as an HTTP response header on **every document of the web app**: `index.html` and every path that the proxy answers
with the single-page app (for example `/login` or `/vault`).

Header name: `Content-Security-Policy`. Value, copied from SEC-001 without change, on one line:

```text
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

What SEC-001 decides with it, and what the proxy configuration must respect:

- **Header only, no `<meta>` copy.** A `<meta>` tag cannot carry `frame-ancestors`, and two copies would drift apart.
  `apps/web/index.html` has no CSP `<meta>` tag, and must not get one.
- **`'wasm-unsafe-eval'` is required.** The Argon2id key derivation is a WebAssembly module
  ([ADR-009](../../architecture/adr/ADR-009-browser-argon2id-library.md)). Without this source the browser refuses to
  compile it, and register and unlock never finish. It allows WebAssembly compilation only: JavaScript `eval`,
  `new Function`, inline scripts and inline event handlers stay blocked. `'unsafe-eval'` is refused.
- **No reporting endpoint.** In V1, violations are visible in the browser only (the console and the
  `securitypolicyviolation` event). Do not add `report-uri` or `report-to`: it would be a new unauthenticated API
  surface that no ADR defines.
- **Same origin for everything.** `'self'` everywhere works because one origin serves the static files and the API
  paths (see the table at the top of this page). If the API ever gets its own host name ([open question
  3](#open-questions)), `connect-src` must change, and that change goes through SEC-001 first.

The Docker deployment's Caddy configuration (ADR-012 §3) does not retype the value: the `web` image build generates
the header from `WEB_CONTENT_SECURITY_POLICY` in `apps/web/csp.ts` (`deploy/web/csp-snippet.ts`). Checked on
2026-12-31 at `fd9ccb9`: `GET /vault` through Caddy returned a `Content-Security-Policy` header equal, character for
character, to the value above. For any other proxy, this page gives the header and its scope, not a configuration
file. A guide for another proxy must copy the value above from SEC-001, not write a new one.

**Outside production:** `vite preview` (the built bundle, which the E2E suite runs) sends the same header on every
response, documents included: `preview.headers` in `apps/web/vite.config.ts`, with the constant
`WEB_CONTENT_SECURITY_POLICY` from `apps/web/csp.ts` as the value (card `t_8e08359a`, PR #226). That constant is the code
copy of the SEC-001 policy; the reverse proxy must send the same value.
The Vite **dev** server does not send the policy, by decision: it injects an inline React Refresh script and inline
`<style>` elements that the policy forbids. See [the setup guide](../development/setup.md#75-content-security-policy-in-local-runs)
§7.5.

## External services

**None at runtime on `master`.** The API makes no outbound calls: no e-mail, no telemetry, no third-party API. The web
app loads no script, font or WASM from a third-party host. The only external link in the web app is a plain hyperlink
to the EFF wordlist page in the password generator, opened only when the user clicks it.

Outside runtime: GitHub hosts the repository and runs CI. It is not part of a deployment. How the extension will be
distributed (signed add-on or self-distributed file) is not decided.

## Open questions

These gaps came up while drawing the topology. They are architecture or operations decisions, so this page does not
settle them. They are raised to `architect` on the card.

1. **Reverse proxy and TLS certificates.** *Closed for the single-host Docker deployment* by
   [ADR-012](../../architecture/adr/ADR-012-docker-deployment.md) §2: Caddy 2 is the proxy and the only TLS end. By
   default it issues the certificate from its internal certificate authority and renews it itself; the operator can
   mount a certificate instead (`PM_TLS_CERT`, `PM_TLS_KEY`). No public ACME. See
   [setup guide §9.5](../development/setup.md#95-the-certificate-accept-the-warning-or-install-caddys-root).
   *Still open:* a public deployment, which ADR-012 leaves out of scope.
2. **Proxy and API on one host or two.** *Closed for the Docker deployment* by ADR-012 §1: one host, two containers.
   The API listens on `0.0.0.0:3000` inside its container but has no published port, so the proxy-to-API hop stays on
   a private compose network. *Still open:* a two-host layout, which would need a decision on that hop (the API has
   no TLS option today).
3. **The extension's API host name.** The web app uses one origin for the SPA and the API. The extension manifest
   scaffold asks for `https://api.example.test/*`, a different host, and ADR-005 §7 calls the extension-to-API
   transport "cross-origin". Decide whether the API gets its own host name on the proxy, or the extension uses the web
   app origin. A separate host name also raises the question of CORS, which the API does not configure.
4. **Security headers other than the CSP.** *Content-Security-Policy: closed* by
   [SEC-001](../../architecture/adr/SEC-001-threat-model.md#vector-3-hostile-browser-extension--malicious-web-page)
   Vector 3 (decision `t_c1c9b52e`): the reverse proxy sends the web app policy, see
   [Content-Security-Policy header on the reverse proxy](#content-security-policy-header-on-the-reverse-proxy).
   *HSTS and the other proxy headers: closed for the Docker deployment* by ADR-012 §3. Caddy sends
   `Strict-Transport-Security: max-age=31536000` only with an operator certificate, and **no HSTS with the internal
   certificate authority**, on purpose: losing the `caddy_data` volume creates a new authority, and HSTS would turn the
   browser warning into an error users cannot get past. It also sends `X-Content-Type-Options: nosniff` and
   `Referrer-Policy: no-referrer`, and removes the `Server` header. The API itself still sets none of them.
5. **PostgreSQL placement.** When the production database moves to PostgreSQL, decide whether it runs on the same host
   or another, and whether the API-to-database hop uses TLS.
6. **Production build and process model.** The API `start` script runs TypeScript through `tsx`. The built output does
   not match `"main"` in `package.json` (known issue, card `t_f8a5c949`). The Docker image runs `tsx src/index.ts`
   after `tsx src/migrate.ts` (ADR-012 §4); there is no service unit for a non-Docker install. The Docker guide is
   [setup guide §9](../development/setup.md#9-run-the-app-with-docker-lan); a separate `docs/ops` guide (decision
   `t_801ef085`) does not exist.
7. **Backup of the SQLite file.** The file holds every user's wrapped vault key and resource ciphertext. No backup or
   restore procedure is documented.

## Sources

Code and documents read on `master` at `312fc0c`:

- `apps/services/api/src/server.ts`, `apps/services/api/src/index.ts`, `apps/services/api/src/config.ts`,
  `apps/services/api/src/db.ts`, `apps/services/api/src/migrate.ts`, `apps/services/api/src/auth/prelogin.ts`,
  `apps/services/api/src/auth/jwt.ts`, `apps/services/api/package.json`
- `apps/web/dev-proxy.ts`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/package.json`,
  `apps/web/src/api/client.ts`
- `apps/browser-firefox/manifest.json`
- `.env.example`, `.github/workflows/ci.yml`, `README.md` (environment variables, prerequisites),
  `docs/development/setup.md` §7.3 and §7.4
- ADR-008 Part C §8 and §11, ADR-002 §3, ADR-005 §3 and §7, PROJECT_BRIEF.md (database decision)
- Kanban: decision `t_801ef085` (ADR-008 C §11, PR #197), implementation card `t_61eb3e4a` (status todo when this page
  was written)
- For the CSP section, on `master` at `f6a5aa3`: SEC-001 Vector 3 (decision `t_c1c9b52e`, PR #215) and
  `apps/web/index.html` (no CSP `<meta>`). For "Outside production", on `master` at `e5be7ad`: `apps/web/csp.ts`,
  `apps/web/vite.config.ts` (`preview.headers`) and card `t_8e08359a` (PR #226, merged)

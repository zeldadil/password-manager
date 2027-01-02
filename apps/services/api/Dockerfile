# syntax=docker/dockerfile:1
#
# API image — ADR-012 §4 (t_d91d323b). Build context: the repository root
# (compose.yaml `context: .`, or `docker build -f apps/services/api/Dockerfile .`).
#
#   stage `deps`    Node 22 + pnpm 9.12.0 + the native build toolchain
#                   (python3, make, g++). Installs the API's production
#                   dependencies from the frozen lockfile, native modules
#                   (better-sqlite3) included. The native `argon2` binding is
#                   a devDependency of packages/crypto (t_cc710d48), so it is
#                   neither fetched nor compiled here.
#   stage `runtime` Node 22 slim with NO toolchain, NO package manager
#                   (npm/npx/corepack/yarn removed), non-root user 10001.
#   stage `backup`  runtime + the pinned `age` package: the ADR-015 backup /
#                   restore image (compose service `backup`, t_41f1c1ec).
#   stage `api`     the default (last) target: the runtime image unchanged.
#
# Runtime is `tsx src/index.ts` (ADR-012 fact 3: the compiled output does not
# run), so `tsx` is a production dependency of @password-manager/api.
#
# No secret is ever an ARG or ENV here: PRELOGIN_FAKE_KEY / JWT_SECRET come
# from the container environment at run time (compose.yaml, .env).

ARG NODE_IMAGE=node:22-bookworm-slim

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps

ARG PNPM_VERSION=9.12.0

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g "pnpm@${PNPM_VERSION}" \
 && pnpm --version

WORKDIR /app

# Manifests first, so the dependency layer is cached until they change. Every
# workspace manifest is copied so the frozen lockfile matches the workspace.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/services/api/package.json apps/services/api/
COPY apps/web/package.json apps/web/
COPY apps/browser-firefox/package.json apps/browser-firefox/
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/

# Production dependencies of the API and of its workspace dependencies only
# (`...` = the API plus everything it depends on). Native modules are built or
# fetched here, where the toolchain exists.
RUN pnpm install --frozen-lockfile --prod --filter "@password-manager/api..." \
 && rm -rf /root/.cache /root/.local/share/pnpm/store

# Sources the API needs at run time (TypeScript, run by tsx).
COPY packages/crypto/src packages/crypto/src
COPY apps/services/api/src apps/services/api/src
COPY apps/services/api/migrations apps/services/api/migrations
# Read at startup by src/routes/openapi.ts (served by the API, not proxied by web).
COPY apps/services/api/openapi.json apps/services/api/openapi.json

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime

# No package manager in the final image: the app never installs anything.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && groupadd --system --gid 10001 pm \
 && useradd --system --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent \
      --shell /usr/sbin/nologin pm \
 && mkdir -p /data \
 && chown 10001:10001 /data \
 && chmod 0700 /data
# /data 0700: Docker copies this mode into a fresh named volume, so the
# database directory is private to uid 10001 from the first start
# (SEC-001 Vector 1, t_8ec891a1; the start command re-asserts it).

# Code and dependencies stay owned by root: the app user can read, not modify.
COPY --from=deps /app /app
COPY --chmod=0755 apps/services/api/docker-start.sh /usr/local/bin/pm-api-start

WORKDIR /app/apps/services/api

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_URL=/data/pm.db

USER 10001:10001
VOLUME ["/data"]
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# apps/services/api/docker-start.sh: `umask 077` and chmod of /data (0700) and
# of the database files (0600) first (SEC-001 Vector 1, t_8ec891a1), then the
# migrations; the server starts only if they succeed (ADR-012 §4). A failed
# migration exits non-zero, so the container never serves a half-migrated
# database. The script `exec`s node, so SIGTERM reaches the server's graceful
# shutdown.
CMD ["/usr/local/bin/pm-api-start"]

# ---------------------------------------------------------------------------
# ADR-015 §2 (t_41f1c1ec): image of the `backup` compose service (profile
# `backup`, never started by default). Same code, same user 10001, same
# /data as the API, plus `age` from the Debian package, version pinned and
# printed at build time. No key is ever baked in: the recipient PUBLIC key
# comes from .env at run time, the private key only on the restore's stdin.
# Entry point: src/ops/backup-cli.ts (`backup` | `restore ...`); operators
# call it through deploy/backup/pm-backup.sh.
FROM runtime AS backup

ARG AGE_DEB_VERSION=1.1.1-1+b3

USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends "age=${AGE_DEB_VERSION}" \
 && rm -rf /var/lib/apt/lists/* \
 && echo "age $(age --version) (Debian package ${AGE_DEB_VERSION})"
USER 10001:10001

HEALTHCHECK NONE
ENTRYPOINT ["node", "--import", "tsx", "src/ops/backup-cli.ts"]
CMD ["backup"]

# ---------------------------------------------------------------------------
# Default target (a plain `docker build` of this file): the API runtime
# image, unchanged. compose.yaml names its targets explicitly.
FROM runtime AS api

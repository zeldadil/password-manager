# syntax=docker/dockerfile:1
#
# Web image — ADR-012 §1–§3 (t_d91d323b). Build context: the repository root
# (compose.yaml `context: .`, or `docker build -f deploy/web/Dockerfile .`).
#
#   stage `build`   Node 22 + pnpm 9.12.0: `vite build` of apps/web, and the
#                   Caddy CSP snippet generated from apps/web/csp.ts (§3).
#   stage `runtime` Caddy 2 (Alpine): the static bundle, the Caddyfile, the
#                   generated CSP snippet. No Node, no sources.
#
# No secret is an ARG or ENV here; the web app holds none.

ARG NODE_IMAGE=node:22-bookworm-slim
ARG CADDY_IMAGE=caddy:2.11-alpine

# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build

ARG PNPM_VERSION=9.12.0
RUN npm install -g "pnpm@${PNPM_VERSION}" && pnpm --version

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/services/api/package.json apps/services/api/
COPY apps/web/package.json apps/web/
COPY apps/browser-firefox/package.json apps/browser-firefox/
COPY packages/shared/package.json packages/shared/
COPY packages/crypto/package.json packages/crypto/

# The web app and its workspace dependencies, dev dependencies included (the
# build needs tsc and vite). `--ignore-scripts`: no install script runs; the
# browser bundle needs no native module (argon2-browser is WebAssembly).
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@password-manager/web..."

COPY packages/crypto packages/crypto
COPY apps/web apps/web
COPY deploy/web/csp-snippet.ts deploy/web/csp-snippet.ts

RUN pnpm --filter @password-manager/web build \
 && node --experimental-strip-types --no-warnings deploy/web/csp-snippet.ts /app/csp.caddy \
 && cat /app/csp.caddy

# ---------------------------------------------------------------------------
FROM ${CADDY_IMAGE} AS runtime

COPY deploy/web/Caddyfile deploy/web/tls-internal.caddy deploy/web/tls-operator.caddy /etc/caddy/
COPY --from=build /app/csp.caddy /etc/caddy/csp.caddy
COPY deploy/web/pm-site.sh /usr/local/lib/pm-site.sh
COPY --chmod=0755 deploy/web/docker-entrypoint.sh /usr/local/bin/pm-web-entrypoint
COPY --chmod=0755 deploy/web/healthcheck.sh /usr/local/bin/pm-web-healthcheck
COPY --from=build /app/apps/web/dist /srv

# Non-root (uid/gid 10001). Binding 443 needs no capability: Docker sets
# net.ipv4.ip_unprivileged_port_start=0 in the container's network namespace.
# /data (caddy_data volume: CA + certificates) and /config are owned by it, so
# a fresh named volume inherits that ownership. Everything else stays root's.
RUN addgroup -S -g 10001 pm \
 && adduser -S -D -H -u 10001 -G pm -s /sbin/nologin pm \
 && chown -R 10001:10001 /data /config \
 && cp /usr/bin/caddy /usr/bin/caddy.nocap && mv /usr/bin/caddy.nocap /usr/bin/caddy \
 && caddy version
# (The copy drops the file capability cap_net_bind_service the base image sets
# on the binary: it is not needed, and with `cap_drop: ALL` the kernel would
# refuse to exec a binary whose file capabilities it cannot grant.)

# Fail the build if the configuration does not parse (synthetic site values).
# `adapt`, not `validate`: validate provisions the TLS app, which would create
# a local CA private key under /data inside an image layer.
RUN PM_SITE_HOST=192.0.2.10 PM_TLS_MODE=internal \
      caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile > /dev/null \
 && test -z "$(find /data /config -type f)"

EXPOSE 443
USER 10001:10001
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/usr/local/bin/pm-web-healthcheck"]

ENTRYPOINT ["/usr/local/bin/pm-web-entrypoint"]
CMD []

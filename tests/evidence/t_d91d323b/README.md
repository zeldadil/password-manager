# Evidence — t_d91d323b (ADR-012 Docker deployment)

The images under test were built from code commit `239416c` (branch `backend/t_d91d323b-docker`). The last
commit changes only the TLS test script: the operator-certificate directory must be readable by uid 10001. Every
run used throw-away secrets that the scripts generate and delete. No secret value was printed. The host's LAN
address appears as `<LAN-IP>`.

| File | What it shows |
|---|---|
| `compose-smoke.local.txt` | The CI smoke script (`deploy/smoke/compose-smoke.sh`) run on the agent host: 33 PASS, 0 FAIL |
| `web-tls-modes.local.txt` | Script `deploy/smoke/web-tls-modes.sh`: entry-point refusals, operator certificate + HSTS, internal CA without SNI and without HSTS. 10 PASS, 0 FAIL |
| `clean-clone-up.sh` + `clean-clone-up.local.txt` | AC3: a clean clone, then `cp .env.example .env`, then `docker compose up -d --build`. Shows `/health` and the `/vault` deep link through Caddy with the exact CSP, the data volume surviving `down`/`up`, both containers running as 10001 (read-only, `cap_drop: ALL`), and the image checks |

## Host port

On the agent host, port 8443 is held by an unrelated `caddy reverse-proxy --from https://<LAN-IP>:8443` process,
which runs as root and is not part of this repository. The local runs therefore used `PM_HTTPS_PORT=18443`
(`PM_SMOKE_PORT=18443`). The CI job `docker-images` runs on the default port 8443.

## Not covered here (qa card t_d8d4dcc4)

These checks were not run by backend: access from another LAN machine, browser flows (Chromium, Firefox), and the
spoofed `X-Forwarded-For` test.

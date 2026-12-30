# Evidence — t_e5c6920f (docs: `TRUST_PROXY` in README + setup guide §3)

Runs made on 2026-12-30 against `master` at `af4e63c` (which contains the
implementation, t_61eb3e4a / PR #208), Node 22.23.4, pnpm 9.12.0, from a fresh
clone with `pnpm install --frozen-lockfile` and `pnpm --filter @password-manager/api migrate`.
All values are synthetic (documentation IP ranges, `example.test`, a throw-away
`openssl rand -base64 32` key that is never printed).

| File | What it shows |
|---|---|
| `tp-probe.sh` / `tp-probe.out` | Every value the docs list as refused (`true`, `1`, `2`, `loopback`, `10.0.0.0/255.0.0.0`, `127.0.0.1,`, `127.0.0.1,,10.0.0.1`, a host name, `10.0.0.0/33`) exits 1 with the quoted `[api] startup refused: …` message, in `development` and `production`; `true` also in `test`. Production with `TRUST_PROXY` unset or empty prints the one warning line and keeps listening (exit 124 = stopped by `timeout`, i.e. it was still running). A valid list starts with no warning. |
| `tp-probe2.sh` / `tp-probe2.out` | Production, `TRUST_PROXY=127.0.0.1`: 21 prelogin requests with `X-Forwarded-For: 198.51.100.1, 203.0.113.7` → 20 × 200 then 429; another client (`…, 203.0.113.8`) with the same forged leftmost entry → 200 (the leftmost entry is not the key); 21 requests from different addresses of `2001:db8:1:2::/64` → 20 × 200 then 429; another /64 → 200. Only the first block of the script's output is kept: the script's second block (`TRUST_PROXY` unset) hit the server of the first block, which was still bound to the port, so it is invalid and replaced by `tp-probe3`. |
| `tp-probe3.sh` / `tp-probe3.out` | Production, `TRUST_PROXY` unset: 20 requests with 20 different `X-Forwarded-For` values → 200, the 21st → 429 (header ignored, one shared bucket), plus the startup warning. |
| `tp-probe4.sh` / `tp-probe4.out` | Production, `TRUST_PROXY=127.0.0.1`: 10 requests with `X-Forwarded-For: 203.0.113.50` plus 10 with `::ffff:203.0.113.50` → 20 × 200, then the 21st `203.0.113.50` → 429 (the IPv4-mapped address counts as the same IPv4 address). |
| docs-lint | `npx --yes markdownlint-cli2@0.14.0` → `Summary: 0 error(s)`; `validate-docs.mjs --checks=links --all-md` → `RESULT: PASS`; `--checks=policy-hygiene --all-md --include-evidence` → `RESULT: PASS`; `validate-mermaid.mjs` → all 12 blocks rendered. |

#!/bin/bash
# QA mutation checks for t_0e20920b (PR #165 head ea967e3). Each mutation must turn a spec RED.
set -u
W=/home/sap/.hermes/kanban/workspaces/t_0e20920b
export PATH="$W/shim:$PATH"
export TMPDIR=/home/sap/.hermes/profiles/qa/cache/scratch
R="$W/repo"; A="$R/apps/services/api"; OUT="$W/ev/mutations.txt"
SQL="$A/migrations/0003_be_opb2_verifier_columns.sql"
: > "$OUT"
run_spec() {
  ( cd "$A" && npx vitest run tests/migration-be-opb2.test.ts tests/migration.test.ts 2>&1 ) > "$W/ev/mut-last.txt"
  rc=$?
  echo "  vitest rc=$rc :: $(grep -E '^ +Tests ' "$W/ev/mut-last.txt" | tr -s ' ')" >> "$OUT"
  grep -E '^ +(FAIL|×)' "$W/ev/mut-last.txt" | sed 's/^ */    /' | sort -u | head -8 >> "$OUT"
}
restore() { git -C "$R" checkout -q -- apps/services/api; git -C "$R" status --porcelain >> "$OUT"; }

echo "M0 control (no mutation)" >> "$OUT"; run_spec

echo "M1 drop the verifier_hash ALTER from 0003" >> "$OUT"
printf 'ALTER TABLE `users` ADD `verifier_secret` blob NOT NULL;--> statement-breakpoint\nALTER TABLE `users` ADD `server_salt` blob NOT NULL;' > "$SQL"
run_spec; restore

echo "M2 add DEFAULT x'00' (backfill default) to server_salt" >> "$OUT"
sed -i "s/ADD \`server_salt\` blob NOT NULL/ADD \`server_salt\` blob NOT NULL DEFAULT x'00'/" "$SQL"
run_spec; restore

echo "M3 make verifier_secret nullable in SQL and schema.ts" >> "$OUT"
sed -i 's/ADD `verifier_secret` blob NOT NULL/ADD `verifier_secret` blob/' "$SQL"
sed -i "s/verifierSecret: blob('verifier_secret', { mode: 'buffer' }).notNull(),/verifierSecret: blob('verifier_secret', { mode: 'buffer' }),/" "$A/src/schema.ts"
grep -n "verifierSecret: blob" "$A/src/schema.ts" >> "$OUT"
run_spec; restore

echo "M4 schema.ts only: verifierHash nullable (schema/SQL drift)" >> "$OUT"
sed -i "s/verifierHash: blob('verifier_hash', { mode: 'buffer' }).notNull(),/verifierHash: blob('verifier_hash', { mode: 'buffer' }),/" "$A/src/schema.ts"
grep -n "verifierHash: blob" "$A/src/schema.ts" >> "$OUT"
run_spec; restore

echo "M5 append a destructive statement (DROP COLUMN username) to 0003" >> "$OUT"
printf ';--> statement-breakpoint\nALTER TABLE `users` DROP COLUMN `deleted_at`;' >> "$SQL"
run_spec; restore

echo "M6 retype: server_salt as text instead of blob" >> "$OUT"
sed -i 's/ADD `server_salt` blob NOT NULL/ADD `server_salt` text NOT NULL/' "$SQL"
run_spec; restore

echo "M7 types aligned: remove the 3 filler fields from register.ts -> typecheck must fail" >> "$OUT"
sed -i '/verifierSecret: randomBytes(32),/d; /serverSalt: randomBytes(32),/d; /verifierHash: randomBytes(32),/d' "$A/src/auth/register.ts"
grep -c randomBytes "$A/src/auth/register.ts" >> "$OUT"
( cd "$A" && pnpm typecheck 2>&1 ) > "$W/ev/mut-last.txt"; echo "  typecheck rc=$?" >> "$OUT"
grep -E 'error TS' "$W/ev/mut-last.txt" | head -3 | sed 's/^/    /' >> "$OUT"
restore

echo "M8 register.ts filler zeroed (Buffer.alloc(32)) -> full API suite (expected to stay green: no spec pins filler randomness)" >> "$OUT"
sed -i 's/verifierHash: randomBytes(32),/verifierHash: Buffer.alloc(32),/' "$A/src/auth/register.ts"
( cd "$A" && npx vitest run 2>&1 ) > "$W/ev/mut-last.txt"; echo "  vitest rc=$? :: $(grep -E '^ +Tests ' "$W/ev/mut-last.txt" | tr -s ' ')" >> "$OUT"
restore
echo "final porcelain:" >> "$OUT"; git -C "$R" status --porcelain >> "$OUT"
cat "$OUT"

#!/usr/bin/env bash
# BE-RES-2 (t_7d75c413) mutation run. Each mutant: sed on a src file, run the
# targeted suites, record whether at least one test failed (KILLED), restore.
set -u
cd "$(dirname "$0")/../../../apps/services/api"
BACKUP="$TMPDIR/t7d-src-backup-$$"
cp -r src "$BACKUP"
TESTS="tests/resources-client-id.test.ts tests/resource-body.unit.test.ts tests/error-handler.test.ts tests/resources.test.ts"
OUT="$1"
: > "$OUT"

run() {
  local name="$1" file="$2" expr="$3"
  cp "$BACKUP/${file#src/}" "$file"
  sed -i "$expr" "$file"
  if cmp -s "$BACKUP/${file#src/}" "$file"; then
    echo "$name: NOT APPLIED (sed matched nothing)" | tee -a "$OUT"
    return
  fi
  local log
  log=$(npx vitest run $TESTS 2>&1 | grep -E "Tests +[0-9]" | tail -1)
  cp "$BACKUP/${file#src/}" "$file"
  if echo "$log" | grep -q "failed"; then
    echo "$name: KILLED ($log)" | tee -a "$OUT"
  else
    echo "$name: SURVIVED ($log)" | tee -a "$OUT"
  fi
}

run "M1 server rewrites the client id" src/routes/resources.ts "s/const id = body.id;/const id = body.id.split('').reverse().join('');/"
run "M2 no id-exists check (PK only)" src/routes/resources.ts "s/if (existing) return 'id-conflict' as const;/void existing;/"
run "M3 id regex accepts any UUID version" src/routes/resource-body.ts "s/-4\[0-9a-f\]{3}-/-[0-9a-f]{4}-/"
run "M4 id regex accepts uppercase in the first group" src/routes/resource-body.ts "s/\/\^\[0-9a-f\]{8}-/\/^[0-9a-fA-F]{8}-/"
run "M5 IV check not scoped to the vault" src/routes/resources.ts "s/.where(and(eq(resources.vaultId, vaultId), eq(resources.secretIv, iv)))/.where(eq(resources.secretIv, iv))/"
run "M6 secretIv size 12 -> 16" src/routes/resource-body.ts "s/  secretIv: 12,/  secretIv: 16,/"
run "M7 secretTag size 16 -> 12" src/routes/resource-body.ts "s/  secretTag: 16,/  secretTag: 12,/"
run "M8 security event logged at debug, not warn" src/routes/resources.ts "s/request.log.warn(/request.log.debug(/"
run "M9 PATCH skips the IV check" src/routes/resources.ts "s/if (newIv \&\& ivTaken(/if (false \&\& newIv \&\& ivTaken(/"
run "M10 IV checked before id (retry raises alarm)" src/routes/resources.ts "s/if (existing) return 'id-conflict' as const;/if (ivTaken(tx, vault.id, values.secretIv as Buffer)) return 'iv-reuse' as const; if (existing) return 'id-conflict' as const;/"
run "M11 PATCH preValidation skipped" src/routes/resources.ts "s/const secrets = validateSecretFields(request.body, 'update');/const secrets = { ok: true as const, value: {} };/"
run "M12 lenient base64 (Buffer.from)" src/routes/resource-body.ts "s/const bytes = decodeStrictBase64(body\[field\]);/const bytes = typeof body[field] === 'string' \&\& body[field] !== '' ? Buffer.from(body[field] as string, 'base64') : null;/"
run "M13 409 field dropped to :global" src/middleware/error-handler.ts "s/const field = typeof named === 'string' \&\& named ? named : ':global';/const field = ':global';/"
run "M14 null id accepted as missing-check skip" src/routes/resource-body.ts "s/ || body.id === undefined || body.id === null//"
run "M15 ciphertext minimum 1 -> 0" src/routes/resource-body.ts "s/secretCiphertextMin: 1,/secretCiphertextMin: 0,/"

# Restore check
if diff -r "$BACKUP" src > /dev/null; then echo "src restored: identical to backup" | tee -a "$OUT"; else echo "src NOT restored" | tee -a "$OUT"; fi

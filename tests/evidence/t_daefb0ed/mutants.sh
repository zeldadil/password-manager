#!/usr/bin/env bash
# Mutation check for packages/crypto/src/resource-secret.ts (t_daefb0ed, ADR-010).
# Each mutant: back up the source, apply one sed edit, run the resource-secret suite,
# restore the source. A mutant is KILLED when vitest exits non-zero.
# Run from the repo root: bash tests/evidence/t_daefb0ed/mutants.sh
set -u
cd "$(dirname "$0")/../../../packages/crypto" || exit 2
SRC=src/resource-secret.ts
BACKUP="${TMPDIR:-/tmp}/resource-secret.ts.orig.$$"
cp "$SRC" "$BACKUP"

declare -a NAMES=(
  "M1  AAD removed (encrypt and decrypt)"
  "M2  AAD removed on encrypt only"
  "M3  fixed IV (zero bytes, no CSPRNG)"
  "M4  resource id not lowercased"
  "M5  AAD prefix without trailing slash"
  "M6  wrapKey/unwrapKey usage check removed"
  "M7  encrypt plaintext buffer not zeroed"
  "M8  decrypt plaintext buffer not zeroed"
  "M9  v = 1 check removed"
  "M10 unknown keys dropped on encrypt"
  "M11 JSON SyntaxError escapes the generic error"
  "M12 strict base64 check removed"
  "M13 IV drawn once per module, reused"
  "M14 TextDecoder non-fatal (invalid UTF-8 becomes U+FFFD)"
)
declare -a SEDS=(
  's|additionalData: aad, ||'
  '0,/additionalData: aad, /s|additionalData: aad, ||'
  's|globalThis.crypto.getRandomValues(new Uint8Array(RESOURCE_SECRET_SIZES.iv))|new Uint8Array(RESOURCE_SECRET_SIZES.iv)|'
  's|resourceId.toLowerCase()|resourceId|'
  "s|'pm-v1/resource-secret/' as const|'pm-v1/resource-secret' as const|"
  "s#if (k.usages.includes('wrapKey') || k.usages.includes('unwrapKey')) {#if (false) {#"
  's|^    plaintext.fill(0);$||'
  's|plaintext?.fill(0);||'
  's|return o.v === 1 \&\& |return |'
  "s|JSON.stringify(payload)|JSON.stringify(payload, ['v', 'password'])|"
  's|  } catch {|  } catch (e) { if (e instanceof SyntaxError) throw e;|'
  's|!BASE64_RE.test(text)|false|'
  's|^const GCM_TAG_BITS = .*$|&\nconst MODULE_IV = globalThis.crypto.getRandomValues(new Uint8Array(12));|; s|const iv = globalThis.crypto.getRandomValues(new Uint8Array(RESOURCE_SECRET_SIZES.iv));|const iv = MODULE_IV;|'
  "s|new TextDecoder('utf-8', { fatal: true })|new TextDecoder('utf-8', { fatal: false })|"
)

killed=0; survived=0
for i in "${!NAMES[@]}"; do
  cp "$BACKUP" "$SRC"
  sed -i "${SEDS[$i]}" "$SRC"
  if cmp -s "$BACKUP" "$SRC"; then
    echo "NOT APPLIED  ${NAMES[$i]} (sed matched nothing)"; survived=$((survived+1)); continue
  fi
  LOG="${TMPDIR:-/tmp}/mutant-$i.$$.log"
  if npx vitest run tests/resource-secret.test.ts > "$LOG" 2>&1; then
    echo "SURVIVED     ${NAMES[$i]}"; survived=$((survived+1))
  else
    echo "KILLED       ${NAMES[$i]}"; killed=$((killed+1))
    # Which tests caught it (proves the kill is behavioural, not a compile error).
    grep -E '^ +(×|✗) ' "$LOG" | sed 's/^ */               by: /' | head -4
    grep -E 'Tests +[0-9]+ failed' "$LOG" | sed 's/^ */               /'
  fi
done

cp "$BACKUP" "$SRC"
if cmp -s "$BACKUP" "$SRC"; then echo "source restored: identical to backup"; else echo "RESTORE FAILED"; fi
echo "killed=$killed survived=$survived total=${#NAMES[@]}"
[ "$survived" -eq 0 ]

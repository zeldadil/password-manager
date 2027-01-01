#!/usr/bin/env bash
# t_148caf70 AC3: locate the full-shape age private key found in the backup image
# filesystem (classify-image-hits.sh) — file path, file type, package owner, and a
# fingerprint of the value (never the value). Also checks whether the same value
# is in the upstream Debian package (i.e. a published test/constant, not ours).
# Usage: bash locate-full-key.sh <absolute output file>
set -uo pipefail
OUT=${1:?output}
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
exec >"$OUT" 2>&1
FULL='AGE-SECRET-KEY-1[02-9ACDEFGHJKLMNPQRSTUVWXYZ]{58}'
im=pm-qa148-backup:local
c=$(docker create "$im")
mkdir -p "$W/fs"
docker export "$c" | tar -x -C "$W/fs" 2>/dev/null
docker rm "$c" >/dev/null
while IFS= read -r f; do
	rel=${f#"$W"/fs}
	fp=$(grep -o -a -E -- "$FULL" "$f" | head -n 1 | tr -d '\n' | sha256sum | awk '{print $1}')
	echo "file: ${rel}"
	echo "  type: $(file -b "$f" | cut -c1-90)"
	echo "  matches: $(grep -o -a -E -- "$FULL" "$f" | wc -l), value fingerprint sha256 ${fp}"
	echo "  dpkg owner: $(docker run --rm --entrypoint dpkg "$im" -S "$rel" 2>&1 | head -n 1)"
	echo "  context (key redacted):"
	strings -a -n 8 "$f" | grep -E -- "$FULL" | sed -E "s/${FULL}/AGE-SECRET-KEY-1<redacted-58>/g" | cut -c1-200 | head -n 3 | sed 's/^/    /'
done < <(grep -r -l -a -E -- "$FULL" "$W/fs" 2>/dev/null)
echo "age package: $(docker run --rm --entrypoint dpkg-query "$im" -W age)"
help=$(docker run --rm --network none --entrypoint age-keygen "$im" --help 2>&1 || true)
hk=$(grep -o -E -- "$FULL" <<<"$help" | head -n 1 | tr -d '\n' | sha256sum | awk '{print $1}')
echo "age-keygen --help prints a full-shape key: $(grep -c -E -- "$FULL" <<<"$help") line(s), fingerprint sha256 ${hk}"
echo "help context (redacted):"
grep -B3 -E -- "$FULL" <<<"$help" | sed -E "s/${FULL}/AGE-SECRET-KEY-1<redacted-58>/g; s/age1[0-9a-z]{58}/age1<pub>/g" | sed 's/^/    /'

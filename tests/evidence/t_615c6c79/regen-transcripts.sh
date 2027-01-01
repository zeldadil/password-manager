#!/bin/bash
# t_615c6c79 — regenerate the committed transcripts of this evidence folder (run from the repo root).
# Suites: pass the JSON dir produced by run-suites-json.sh as $1.
set -u
E=tests/evidence/t_615c6c79
J="${1:?json dir from run-suites-json.sh}"
node scripts/qa/validate-checklist.mjs tests/security/NEGATIVE_TEST_CHECKLIST.md > "$E/01-validate-checklist.txt" 2>&1
echo "exit=$?" >> "$E/01-validate-checklist.txt"
bash "$E/negative-controls.sh" > "$E/02-negative-controls.txt" 2>&1
echo "exit=$?" >> "$E/02-negative-controls.txt"
cat "$J/00-head.txt" > "$E/03-suites-crosscheck.txt"
node "$E/crosscheck.mjs" "$J" tests/security/NEGATIVE_TEST_CHECKLIST.md >> "$E/03-suites-crosscheck.txt" 2>&1
echo "exit=$?" >> "$E/03-suites-crosscheck.txt"
npx --yes markdownlint-cli2@0.14.0 tests/security/NEGATIVE_TEST_CHECKLIST.md > "$E/04-docs-lint.txt" 2>&1
echo "markdownlint exit=$?" >> "$E/04-docs-lint.txt"
node scripts/qa/validate-docs.mjs --checks=links --all-md >> "$E/04-docs-lint.txt" 2>&1
echo "links exit=$?" >> "$E/04-docs-lint.txt"
node scripts/qa/validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence >> "$E/04-docs-lint.txt" 2>&1
echo "policy-hygiene exit=$?" >> "$E/04-docs-lint.txt"
git show 19cf036:scripts/qa/validate-checklist.mjs > "$J/validate-checklist.rev1.mjs"
node "$J/validate-checklist.rev1.mjs" tests/security/NEGATIVE_TEST_CHECKLIST.md > "$E/05-rev1-validator-on-rev2-doc.txt" 2>&1
echo "exit=$?" >> "$E/05-rev1-validator-on-rev2-doc.txt"
tail -n 3 "$E"/0*.txt

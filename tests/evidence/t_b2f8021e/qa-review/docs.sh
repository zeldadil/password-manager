set -u
cd /home/sap/.hermes/profiles/qa/cache/scratch/rv291/c1
node scripts/qa/validate-checklist.mjs 2>&1 | tail -5; echo "validate rc=$?"
echo "== status tally of the checklist table (last column)"
grep -E '^\| [A-Z]+-[0-9]+' tests/security/NEGATIVE_TEST_CHECKLIST.md | awk -F'|' '{s=$(NF-1); gsub(/^ +| +$/,"",s); split(s,a," "); print a[1]}' | sort | uniq -c
echo "== same on origin/master"
git show origin/master:tests/security/NEGATIVE_TEST_CHECKLIST.md | grep -E '^\| [A-Z]+-[0-9]+' | awk -F'|' '{s=$(NF-1); gsub(/^ +| +$/,"",s); split(s,a," "); print a[1]}' | sort | uniq -c
echo "== drizzle-kit generate check"
cd apps/services/api
npx drizzle-kit generate 2>&1 | tail -3
echo "git status: [$(git status --porcelain)]"

set -uo pipefail
cd /home/sap/.hermes/profiles/qa/cache/scratch/rv282/repo
echo "== HEAD (master+PR merge): $(git rev-parse HEAD)"
echo "== markdownlint-cli2 0.14.0 (repo config), merged tree"
npx --yes markdownlint-cli2@0.14.0 > ../ml-merged.txt 2>&1; echo "rc=$?"; tail -3 ../ml-merged.txt
echo "== validate-docs links"
node scripts/qa/validate-docs.mjs --checks=links --all-md > ../links.txt 2>&1; echo "rc=$?"; tail -3 ../links.txt
echo "== validate-docs policy-hygiene"
node scripts/qa/validate-docs.mjs --checks=policy-hygiene --all-md --include-evidence > ../hyg.txt 2>&1; echo "rc=$?"; tail -3 ../hyg.txt
echo "== anchor target exists"
grep -n '^### 9.10 Close registration and the register limit' docs/development/setup.md
grep -c '#910-close-registration-and-the-register-limit' README.md docs/development/setup.md
echo "== gitleaks per changed file"
for f in README.md docs/development/setup.md; do gitleaks detect --no-git -c .gitleaks.toml --source "$f" --redact > ../gl-$(basename $f).txt 2>&1; echo "$f rc=$?"; tail -1 ../gl-$(basename $f).txt; done
echo "== LAN IP / secret shapes in added lines"
git diff origin/master..HEAD -U0 | grep '^+' | grep -Ec '([0-9]{1,3}\.){3}[0-9]{1,3}' 
git diff origin/master..HEAD -U0 | grep '^+' | grep -Eo '([0-9]{1,3}\.){3}[0-9]{1,3}' | sort -u
git diff origin/master..HEAD -U0 | grep '^+' | grep -Ec '[A-Za-z0-9+/]{43}=' 
echo "== compose config render"
mkdir -p ../cc
cp compose.yaml ../cc/
cd ../cc
printf 'PM_SITE_ADDRESS=https://192.0.2.10:8443\nPRELOGIN_FAKE_KEY=x\nJWT_SECRET=y\nREGISTRATION_ENABLED=false\n' > .env
docker compose -p qa-rv282-cfg config 2>&1 | grep REGISTRATION_ENABLED
printf 'PM_SITE_ADDRESS=https://192.0.2.10:8443\nPRELOGIN_FAKE_KEY=x\nJWT_SECRET=y\nREGISTRATION_ENABLED=\n' > .env
docker compose -p qa-rv282-cfg config 2>&1 | grep REGISTRATION_ENABLED

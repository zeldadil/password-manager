set -euo pipefail
head=$(git rev-parse HEAD)
tracked=$(git rev-parse refs/remotes/origin/master)
live=$(git ls-remote origin refs/heads/master | cut -f1)
echo "HEAD                        : $head ($(git log -1 --format=%cI HEAD))"
echo "refs/remotes/origin/master  : $tracked"
echo "ls-remote refs/heads/master : $live"
echo "commits on master           : $(git rev-list --count HEAD)"
echo "refs fetched (branches+tags): $(git for-each-ref refs/remotes refs/tags | wc -l)"
echo "commits on all refs         : $(git rev-list --count --all) ($(git rev-list --count --all --no-merges) non-merge; gitleaks counts commits with a scannable patch)"
if [[ -z "$live" || "$head" != "$tracked" || "$head" != "$live" ]]; then
  echo "::error::checked-out HEAD is not the current master tip — refusing to report a scan of a stale tree"
  exit 1
fi
{
  echo "### secret-scan-full-history scope"
  echo "- master tip: \`$head\` ($(git rev-list --count HEAD) commits)"
  echo "- all refs: $(git for-each-ref refs/remotes refs/tags | wc -l) refs, $(git rev-list --count --all) commits"
} >> "$GITHUB_STEP_SUMMARY"


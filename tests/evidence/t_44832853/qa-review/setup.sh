set -e
cd /home/sap/.hermes/profiles/qa/cache/scratch/qa-t44832853
git clone --no-hardlinks /home/sap/.hermes/kanban/workspaces/t_44832853/repo r1 >/dev/null 2>&1
cd r1
git remote set-url origin https://github.com/zeldadil/password-manager.git
git fetch -q origin master pull/245/head:refs/pr245
echo "master: $(git rev-parse origin/master)"
echo "pr head: $(git rev-parse refs/pr245)"
git checkout -q -b qa-merge origin/master
git -c user.email=qa@local -c user.name=qa merge -q --no-edit refs/pr245
echo "merged: $(git rev-parse HEAD)"
git diff --stat origin/master...refs/pr245
git status --porcelain | head

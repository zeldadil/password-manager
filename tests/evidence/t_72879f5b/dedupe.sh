#!/usr/bin/env bash
# Duplicate search on the board for each candidate gap (title + body, all statuses).
DB="$HOME/.hermes/kanban.db"
q() {
  echo "=== $1"
  sqlite3 "$DB" "SELECT id||'|'||status||'|'||assignee||'|'||substr(title,1,100) FROM tasks WHERE (title LIKE '%$1%' OR body LIKE '%$1%') ORDER BY created_at DESC LIMIT 8;"
}
for k in "recovery kit" "lose" "perte du mot de passe" "no-console" "eslint" "family" "reuse" "logger" "security event" "journal" "rate limit" "register" "HSTS" "Strict-Transport" "0600" "umask" "semgrep" "down migration" "rollback" "AUTH-10" "LEAK-09" "V6" "audit log" "alg" "aud" "ORG-" "NEGATIVE_TEST_CHECKLIST" "SEC-001"; do
  q "$k"
done

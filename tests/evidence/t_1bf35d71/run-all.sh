#!/usr/bin/env bash
# t_1bf35d71 — run the whole reproducible triage. Needs: git, python3, gh (read-only), gitleaks 8.24.3 (GL=...).
# Raw reports with secret values stay in raw/ (gitignored, never published); out/ holds only masked output.
set -euo pipefail
cd "$(dirname "$0")"
bash scan.sh
python3 analyze.py | tee out/analyze.txt
python3 kinds.py | tee out/kinds.txt
python3 verify.py | tee out/verify.txt
bash pullonly.sh | tee out/pullonly.txt
python3 sidecheck.py | tee out/default-rules-sidecheck.txt
bash refkinds.sh | tee out/refkinds.txt
bash baseline-reach.sh | tee out/baseline-reach.txt
sha256sum out/*.txt out/*.tsv > out/SHA256SUMS

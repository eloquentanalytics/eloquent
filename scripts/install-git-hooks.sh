#!/usr/bin/env bash
# Idempotently point this repo's git hooks at scripts/git-hooks/.
set -euo pipefail

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

current=$(git config core.hooksPath || echo "")
desired="scripts/git-hooks"

if [ "$current" = "$desired" ]; then
  echo "git hooks already point at $desired"
  exit 0
fi

git config core.hooksPath "$desired"
chmod +x scripts/git-hooks/* 2>/dev/null || true
echo "git hooks now point at $desired"
echo "(was: ${current:-<unset, using default .git/hooks>})"

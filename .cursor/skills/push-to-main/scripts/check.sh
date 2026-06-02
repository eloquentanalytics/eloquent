#!/usr/bin/env bash
#
# check.sh — single-service guard for push-to-main.
#
# Looks at the commits that would be pushed (everything on HEAD that the remote
# main does not already have) and refuses if they touch more than one service
# folder under lib/. Changes outside lib/ (root config, dev docs, scripts) are
# shared infrastructure and do not count as a service.
#
# Exit codes:
#   0  safe to push (zero or one service touched)
#   1  refused (two or more services touched)
#   2  could not determine the push range
#
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

# Resolve the base: the newest commit the remote main already contains.
if git rev-parse --verify --quiet '@{upstream}' >/dev/null; then
  base="$(git merge-base '@{upstream}' HEAD)"
elif git rev-parse --verify --quiet origin/main >/dev/null; then
  base="$(git merge-base origin/main HEAD)"
else
  echo "push-to-main: no upstream or origin/main to compare against; cannot determine push range" >&2
  exit 2
fi

files="$(git diff --name-only "$base" HEAD)"
if [ -z "$files" ]; then
  echo "push-to-main: no new commits to push"
  exit 0
fi

# Distinct service folders touched under lib/<service>/...
services="$(printf '%s\n' "$files" | awk -F/ '$1=="lib" && NF>=2 {print $2}' | sort -u)"
nonlib="$(printf '%s\n' "$files" | awk -F/ '$1!="lib"{print}' | sort -u)"

count=0
[ -n "$services" ] && count="$(printf '%s\n' "$services" | grep -c .)"

if [ "$count" -gt 1 ]; then
  echo "push-to-main: REFUSED — these commits touch more than one service:" >&2
  printf '%s\n' "$services" | sed 's#^#  - lib/#' >&2
  echo "Split the work so each push changes a single service." >&2
  exit 1
fi

if [ "$count" -eq 1 ]; then
  echo "push-to-main: OK — single service in scope: lib/$services"
else
  echo "push-to-main: OK — no service folders touched (shared/root changes only)"
fi

# Advisory: cross-check against the active scope, if one is set.
if [ -f "$ROOT/.scope" ]; then
  active="$(cat "$ROOT/.scope")"
  if [ "$count" -eq 1 ] && [ -n "$active" ] && [ "$active" != "$services" ]; then
    echo "push-to-main: note — active scope is '$active' but the changed service is '$services'" >&2
  fi
fi

if [ -n "$nonlib" ]; then
  echo "push-to-main: shared/root paths also changed (allowed):"
  printf '%s\n' "$nonlib" | sed 's/^/  - /'
fi

exit 0

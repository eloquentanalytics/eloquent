#!/usr/bin/env bash
#
# scope.sh — focus the monorepo on a single service.
#
# When a scope is active, every OTHER service under lib/* is:
#   1. added to the managed block of the root .gitignore (blocks new files), and
#   2. marked --skip-worktree in the git index (blocks changes to tracked files),
# so you cannot accidentally commit across service boundaries.
#
# Usage:
#   scripts/scope.sh <service>     # focus on lib/<service>
#   scripts/scope.sh --clear       # unlock all services
#   scripts/scope.sh --status      # show the active scope (default)
#   scripts/scope.sh --list        # list available services
#
set -euo pipefail

# Resolve repo root from this script's location.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB_DIR="$ROOT/lib"
GITIGNORE="$ROOT/.gitignore"
SCOPE_FILE="$ROOT/.scope"
BEGIN="# >>> SCOPE:BEGIN >>>"
END="# <<< SCOPE:END <<<"

err() { echo "scope: $*" >&2; exit 1; }

list_services() {
  [ -d "$LIB_DIR" ] || return 0
  for d in "$LIB_DIR"/*/; do
    [ -d "$d" ] || continue
    basename "$d"
  done
}

current_scope() {
  [ -f "$SCOPE_FILE" ] && cat "$SCOPE_FILE" || echo ""
}

# Rewrite the managed block of .gitignore with the given body (multiline string).
# Splices: <everything up to & including BEGIN> + body + <END and everything after>.
write_block() {
  local body="$1"
  [ -f "$GITIGNORE" ] || err "missing $GITIGNORE"
  grep -q -F "$BEGIN" "$GITIGNORE" || err "missing scope markers in $GITIGNORE"
  local tmp
  tmp="$(mktemp)"
  awk -v b="$BEGIN" '{print} $0==b{exit}' "$GITIGNORE" > "$tmp"
  printf '%s\n' "$body" >> "$tmp"
  awk -v e="$END" 'f; $0==e{f=1; print}' "$GITIGNORE" >> "$tmp"
  mv "$tmp" "$GITIGNORE"
}

# Best-effort skip-worktree toggle for a service path.
# $1 = service name, $2 = "skip" | "noskip"
toggle_index() {
  local svc="$1" mode="$2" flag
  git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || return 0
  if [ "$mode" = "skip" ]; then flag="--skip-worktree"; else flag="--no-skip-worktree"; fi
  # Only act on files git already tracks; ignore empty results.
  local files
  files="$(git -C "$ROOT" ls-files "lib/$svc" 2>/dev/null || true)"
  [ -n "$files" ] || return 0
  printf '%s\n' "$files" | xargs git -C "$ROOT" update-index "$flag" 2>/dev/null || true
}

cmd_status() {
  local s; s="$(current_scope)"
  if [ -n "$s" ]; then
    echo "active scope: $s (only lib/$s is writable)"
  else
    echo "active scope: none (all services writable)"
  fi
}

cmd_clear() {
  write_block "# (no scope active — all services writable)"
  for svc in $(list_services); do toggle_index "$svc" noskip; done
  rm -f "$SCOPE_FILE"
  echo "scope cleared — all services writable"
}

cmd_set() {
  local target="$1"
  [ -d "$LIB_DIR/$target" ] || err "unknown service '$target' (try: scripts/scope.sh --list)"

  local body="# Active scope: $target (generated — edit via scripts/scope.sh)"
  for svc in $(list_services); do
    [ "$svc" = "$target" ] && continue
    body="$body
/lib/$svc/"
  done
  write_block "$body"

  # Lock other services in the index, unlock the active one.
  for svc in $(list_services); do
    if [ "$svc" = "$target" ]; then toggle_index "$svc" noskip; else toggle_index "$svc" skip; fi
  done

  echo "$target" > "$SCOPE_FILE"
  echo "scope set to '$target' — other services are now ignored"
}

main() {
  local arg="${1:---status}"
  case "$arg" in
    --status|status|"") cmd_status ;;
    --list|list)        list_services ;;
    --clear|clear|none) cmd_clear ;;
    --help|-h)          sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//' ;;
    -*)                 err "unknown option '$arg'" ;;
    *)                  cmd_set "$arg" ;;
  esac
}

main "$@"

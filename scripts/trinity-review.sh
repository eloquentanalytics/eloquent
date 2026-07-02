#!/usr/bin/env bash
# List touched libs and show before/after paths for trinity artifacts.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: trinity-review.sh [--base REF] [--lib NAME]

  --base REF   Base branch or ref (default: origin/main)
  --lib NAME   Restrict output to one library

Examples:
  trinity-review.sh
  trinity-review.sh --base origin/main --lib orders
EOF
}

BASE="origin/main"
LIB_FILTER=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --lib) LIB_FILTER="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Not a git repository." >&2
  exit 1
fi

git fetch origin "${BASE#origin/}" 2>/dev/null || true

MERGE_BASE="$(git merge-base "$BASE" HEAD 2>/dev/null || git merge-base "origin/${BASE#origin/}" HEAD)"

echo "merge-base: $MERGE_BASE"
echo "head:       $(git rev-parse HEAD)"
echo

mapfile -t TOUCHED < <(
  git diff --name-only "$MERGE_BASE"..HEAD -- 'lib/*/' \
    | sed -n 's|^lib/\([^/]*\)/.*|\1|p' \
    | sort -u
)

if [[ ${#TOUCHED[@]} -eq 0 ]]; then
  echo "No lib/* paths changed — trinity review N/A."
  exit 0
fi

artifact_paths() {
  local lib="$1"
  printf 'lib/%s/spec/\nlib/%s/model/\nlib/%s/test/\nlib/%s/sec/\n' "$lib" "$lib" "$lib" "$lib"
}

for lib in "${TOUCHED[@]}"; do
  [[ -n "$LIB_FILTER" && "$lib" != "$LIB_FILTER" ]] && continue
  echo "=== lib/$lib ==="
  for ref in "$MERGE_BASE" HEAD; do
    echo "--- $ref ---"
    for path in spec/SPEC.md model test sec; do
      full="lib/$lib/$path"
      if [[ "$path" == "spec/SPEC.md" ]]; then
        if git cat-file -e "$ref:$full" 2>/dev/null; then
          echo "  present: $full"
        else
          echo "  MISSING: $full"
        fi
      else
        count="$(git ls-tree -r --name-only "$ref" "$full/" 2>/dev/null | wc -l | tr -d ' ')"
        echo "  $full/: $count file(s)"
      fi
    done
  done
  echo "--- diff ($MERGE_BASE..HEAD) ---"
  git diff --stat "$MERGE_BASE"..HEAD -- $(artifact_paths "$lib") || true
  echo
done

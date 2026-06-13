#!/usr/bin/env bash
# list-dbchange-tasks.sh — read-only scan for pending production
# database-change tasks (Taskwarrior +dbchange).
#
# Used by the `db-changes` skill (Step 1). This script ONLY reads the
# local Taskwarrior tracker — it touches no database, holds no secret,
# and never needs the admin key. It prints each candidate's UUID,
# description, and annotations so the operator can see the migration
# plan and reference each task by UUID/description (never by numeric id,
# which renumbers as tasks complete).

set -euo pipefail

FILTER='status:pending +dbchange project:eloquent'

# Fast bail-out: count matching tasks first so the caller can skip the
# whole "ask for the admin key" flow when there is nothing to apply.
count="$(task $FILTER count 2>/dev/null || echo 0)"
if [ "${count:-0}" -eq 0 ]; then
  echo "No pending +dbchange tasks. Nothing to apply."
  exit 0
fi

echo "Pending production database-change tasks ($count):"
echo

# Stable, machine-readable listing keyed by UUID (NOT numeric id).
# `task ... uuids` emits one UUID per matching task; `task <uuid> info`
# shows the full detail incl. annotations (the migration plan).
#
# rc.defaultwidth=0 disables Taskwarrior's column wrapping so the full
# description and the annotation text (the ordered migration plan +
# preconditions) print on one line each instead of being truncated.
for uuid in $(task $FILTER uuids 2>/dev/null); do
  echo "==================================================================="
  echo "UUID: $uuid"
  task rc.defaultwidth=0 "$uuid" info 2>/dev/null \
    | grep -E '^(Description|Tags|Depends|This task) ' || true
  echo
  echo "--- annotations (migration plan) ---"
  # Annotations carry the ordered file list + preconditions.
  task rc.defaultwidth=0 "$uuid" info 2>/dev/null \
    | awk '/^[[:space:]]+20[0-9][0-9]-[0-9]/{print}' || true
  echo
done

echo "==================================================================="
echo "Reference each task by UUID/description above when applying or"
echo "marking done. Never use the numeric id — ids renumber."

#!/usr/bin/env bash
#
# audit-prod-env.sh — diff the set of env vars docker-compose.yml interpolates
# against the keys present (and non-empty) in /opt/eloquent/.env on the
# production Droplet. Run after every .env edit to catch silent crash-restart
# loops caused by missing or blank values.
#
# Usage:
#   bash scripts/audit-prod-env.sh                 # remote audit (default)
#   COMPOSE=docker-compose.yml ENV_FILE=local.env \
#     LOCAL=1 bash scripts/audit-prod-env.sh        # local audit (for tests)
#
# Exit codes:
#   0  every interpolated var is present and non-empty in the env file
#   1  one or more vars are missing
#   2  one or more vars are present but empty (more dangerous — compose only
#      warns and the value defaults to "" inside the container)

set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
COMPOSE_FILE="${COMPOSE:-$repo_root/docker-compose.yml}"
SSH_HOST="${SSH_HOST:-root@161.35.130.140}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/eloquent_do}"
REMOTE_ENV="${REMOTE_ENV:-/opt/eloquent/.env}"
LOCAL_ENV="${ENV_FILE:-}"

if [ ! -f "$COMPOSE_FILE" ]; then
  echo "compose file not found: $COMPOSE_FILE" >&2
  exit 64
fi

# 1. Extract every ${VAR} or ${VAR:-default} reference from the compose file.
# Strip leading ${ and trailing modifiers (`:-default`, `:?error`, `:+set`).
# Strip `# …` comments first so a `${VAR}` example in a comment doesn't get
# picked up as a required interpolation.
required=$(sed -E 's/[[:space:]]*#.*$//' "$COMPOSE_FILE" \
  | grep -oE '\$\{[A-Z_][A-Z0-9_]*' \
  | sed -E 's/^\$\{//' \
  | sort -u)

# 1b. Allow-list — env vars that are documented as "configure-on-demand"
# and whose service handles the empty case gracefully (e.g. returning 503
# from the dependent route rather than crashing at boot). Update this set
# rather than silencing the audit when adding a new such var.
allowlist_empty=(X402_RECEIVE_ADDRESS X402_FACILITATOR_URL)

# 2. Pull the env keys + values from the target env file.
if [ "${LOCAL:-0}" = "1" ]; then
  if [ -z "$LOCAL_ENV" ]; then
    echo "LOCAL=1 needs ENV_FILE=<path>" >&2
    exit 64
  fi
  env_dump=$(cat "$LOCAL_ENV")
else
  env_dump=$(ssh -i "$SSH_KEY" -o BatchMode=yes "$SSH_HOST" "cat $REMOTE_ENV" 2>&1) || {
    echo "ssh read failed: $env_dump" >&2
    exit 64
  }
fi

# Build two indexes: keys-present, keys-with-non-empty-values.
present_keys=$(printf '%s\n' "$env_dump" \
  | grep -E '^[A-Z_][A-Z0-9_]*=' \
  | cut -d= -f1 \
  | sort -u)

nonempty_keys=$(printf '%s\n' "$env_dump" \
  | grep -E '^[A-Z_][A-Z0-9_]*=[^[:space:]]' \
  | cut -d= -f1 \
  | sort -u)

# 3. Three-way classification.
missing=$(comm -23 <(echo "$required") <(echo "$present_keys"))
empty_raw=$(comm -23 \
  <(comm -12 <(echo "$required") <(echo "$present_keys")) \
  <(echo "$nonempty_keys"))

# Filter empty list against the allowlist.
empty=""
for k in $empty_raw; do
  skip=0
  for allowed in "${allowlist_empty[@]}"; do
    [ "$k" = "$allowed" ] && skip=1 && break
  done
  [ "$skip" -eq 0 ] && empty="${empty}${k}"$'\n'
done
empty=$(printf '%s' "$empty" | sed '/^$/d')

total=$(echo "$required" | wc -l | tr -d ' ')
n_missing=$(printf '%s\n' "$missing" | sed '/^$/d' | wc -l | tr -d ' ')
n_empty=$(printf '%s\n' "$empty" | sed '/^$/d' | wc -l | tr -d ' ')

printf '\n=== prod-env audit: %s vars interpolated, %s missing, %s empty ===\n' \
  "$total" "$n_missing" "$n_empty"

if [ "$n_missing" -gt 0 ]; then
  printf '\nMISSING from %s (compose will default to empty string and warn):\n' "${LOCAL_ENV:-$REMOTE_ENV}"
  printf '%s\n' "$missing" | sed 's/^/  /'
fi

if [ "$n_empty" -gt 0 ]; then
  printf '\nPRESENT BUT EMPTY (same effect at runtime — config.ts required() throws):\n'
  printf '%s\n' "$empty" | sed 's/^/  /'
fi

if [ "$n_missing" -eq 0 ] && [ "$n_empty" -eq 0 ]; then
  printf '\nOK — every interpolated var has a non-empty value.\n'
  exit 0
fi

# Empty is the more dangerous case (warning, not failure, at compose-up time).
[ "$n_empty" -gt 0 ] && exit 2
exit 1

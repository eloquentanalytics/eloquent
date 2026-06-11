#!/usr/bin/env bash
# Activation dispatcher: one image, one service per container, chosen by env.
set -euo pipefail

case "${ELOQUENT_SERVICE:-}" in
  polls)
    cd /app/lib/polls && exec node dist/index.js ;;
  complete)
    cd /app/lib/complete && exec node --import tsx src/main.ts ;;
  surfaces)
    cd /app/lib/surfaces && exec node dist/main.js ;;
  account)
    cd /app/lib/account && exec node dist/index.js ;;
  agents)
    cd /app/lib/agents && exec node dist/index.js ;;
  models)
    cd /app/lib/models && exec node dist/index.js ;;
  tail)
    cd /app/lib/tail && exec node dist/index.js ;;
  lookup)
    cd /app/lib/lookup && exec node dist/index.js ;;
  list)
    cd /app/lib/list && exec node dist/index.js ;;
  *)
    echo "ELOQUENT_SERVICE must be one of: polls, complete, surfaces, account, agents, models, tail, lookup, list (got '${ELOQUENT_SERVICE:-}')" >&2
    exit 1 ;;
esac

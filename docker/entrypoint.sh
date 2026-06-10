#!/usr/bin/env bash
# Activation dispatcher: one image, one service per container, chosen by env.
set -euo pipefail

case "${ELOQUENT_SERVICE:-}" in
  polls)
    cd /app/lib/polls && exec node dist/index.js ;;
  complete)
    cd /app/lib/complete && exec node --import tsx src/main.ts ;;
  surfaces)
    cd /app/lib/surfaces/site && exec npm start ;;
  account)
    cd /app/lib/account && exec node dist/index.js ;;
  agents)
    cd /app/lib/agents && exec node dist/index.js ;;
  models)
    cd /app/lib/models && exec node dist/index.js ;;
  tail)
    cd /app/lib/tail && exec node dist/index.js ;;
  *)
    echo "ELOQUENT_SERVICE must be one of: polls, complete, surfaces, account, agents, models, tail (got '${ELOQUENT_SERVICE:-}')" >&2
    exit 1 ;;
esac

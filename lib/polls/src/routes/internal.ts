import { Hono } from "hono";

const internal = new Hono();

// All billing/provision/impersonate/reconcile-cron handlers have been removed
// from polls as part of the debulk migration. Callers must hit the account
// service directly:
//
//   Removed endpoint                               → account service equivalent
//   POST /api/internal/reconcile-meter-events      → billing handled inline at poll time
//   POST /api/internal/provision                   → POST /api/internal/provision (account)
//   POST /api/internal/topup                       → POST /api/internal/topup (account)
//   POST /api/internal/impersonate                 → POST /api/internal/impersonate (account)
//   GET  /api/internal/impersonate                 → GET  /api/internal/impersonate (account)

export { internal };

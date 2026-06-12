/**
 * Mutate tools — state-effecting operations.
 *
 * Functions re-exported here transition `jobs` rows and emit audit
 * events. They are only legitimately reachable through this service's
 * HTTP boundary (auth, audit): anything outside the container —
 * including sibling services — must call them over HTTP via the
 * /v1/* routes, never by import.
 *
 * Canonical implementations live in ./jobs.ts; this module exists so
 * the mutate-side surface is identifiable. It is deliberately NOT
 * exposed as a package export.
 */
export {
  postJob,
  fetchNext,
  heartbeatClaim,
  deliverJob,
  releaseClaim,
  cancelJob,
  sweepStale,
  runInTx,
  emitAudit,
  IdempotencyConflictError,
  JOB_MAX_DEADLINE_MS,
} from "./jobs.js";
export type { PostJobResult, AuditContext, Queryable } from "./jobs.js";

/**
 * Mutate tools — state-effecting operations.
 *
 * Re-exports the mutation side of the lookup service: the Postgres
 * key store (read and write methods interleaved on one KeyStore
 * object, so it is re-exported rather than untangled), the LLM
 * assessor (spends tokens via complete), and the refresh scheduler.
 * These are only legitimately reachable through this service's HTTP
 * boundary (auth, audit): anything outside the container — including
 * sibling services — must call them over HTTP, never by import.
 *
 * Canonical implementations live in src/lib/*. This module is
 * deliberately NOT exposed as a package export.
 */
export { createPostgresKeyStore } from "./lib/store-postgres.js";
export type { KeyStore } from "./lib/store.js";

export { createAssessor } from "./lib/assess.js";
export type { Assessor, AssessorDeps, AssessInput, AssessOutcome } from "./lib/assess.js";

export { startScheduler } from "./lib/scheduler.js";
export type { SchedulerOptions, SchedulerHandle } from "./lib/scheduler.js";

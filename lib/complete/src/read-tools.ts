/**
 * Read tools — observation only, no side effects.
 *
 * Functions re-exported here perform SELECT-only reads against the
 * `complete` schema. Sibling services may import this module and call
 * these in-process against the shared Postgres: cross-schema grants are
 * SELECT-only, so the database itself enforces read-only access.
 *
 * Canonical implementations live in ./jobs.ts; this module is the
 * stable read-side entry point (`eloquentcomplete/read-tools`).
 */
export { getJob, waitForTerminal, hashRequest } from "./jobs.js";
export type { JobRow, JobStatus } from "./jobs.js";

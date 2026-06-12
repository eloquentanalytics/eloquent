/**
 * Read tools — observation only, no side effects.
 *
 * Re-exports the read-side surface of the agents service: pure cron
 * validation/next-run computation, fetch-bridge address classification
 * helpers, and the health route factory. Sibling services may import
 * this module and call these in-process; none of them write state (any
 * DB read against the shared Postgres is SELECT-only by cross-schema
 * grant).
 *
 * Canonical implementations live in src/lib/* and src/routes/*; this
 * module is the stable read-side entry point
 * (`eloquentagents/read-tools`).
 */
export { validateCron, computeNextRun, validateTimezone } from "./lib/cron.js";

export { normalizeIpLiteral, isPrivateIp } from "./lib/fetch-bridge.js";

export { createHealthRoutes } from "./routes/health.js";

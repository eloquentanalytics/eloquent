/**
 * Read tools — observation only, no side effects.
 *
 * Re-exports the read-side surface of the tail service: pure journal
 * line parsing/normalization, filter compilation, and the health route
 * factory. Sibling services may import this module and call these
 * in-process; none of them write state (any DB read against the shared
 * Postgres is SELECT-only by cross-schema grant).
 *
 * Canonical implementations live in src/journal.ts, src/lib/filters.ts
 * and src/routes/health.ts; this module is the stable read-side entry
 * point (`eloquenttail/read-tools`).
 */
export {
  containerToService,
  normalizePinoLevel,
  normalizeJournaldPriority,
  normalizeLevel,
  parseJournalLine,
} from "./journal.js";
export type { LogEntry } from "./journal.js";

export {
  compileFilters,
  parseFiltersFromQuery,
  enforceScopes,
} from "./lib/filters.js";
export type { TailFilters, CompiledFilter } from "./lib/filters.js";

export { createHealthRoutes } from "./routes/health.js";

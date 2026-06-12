/**
 * Read tools — observation only, no side effects.
 *
 * Re-exports the read-side surface of the lookup service: the pure
 * resolution picker (confidence decay + value pick), numeric outlier
 * detection, and the assessment JSON parse helper. Sibling services
 * may import this module and call these in-process; none of them write
 * state (any DB read against the shared Postgres is SELECT-only by
 * cross-schema grant).
 *
 * Canonical implementations live in src/resolution.ts, src/outliers.ts
 * and src/lib/assess.ts; this module is the stable read-side entry
 * point (`eloquentlookup/read-tools`).
 */
export { hoursBetween, decay, pickValue } from "./resolution.js";
export type { PickInput, PickOutput } from "./resolution.js";

export { detectNumericOutlier } from "./outliers.js";

export { parseAssessmentJson } from "./lib/assess.js";

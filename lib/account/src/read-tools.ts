/**
 * Read tools — observation only, no side effects.
 *
 * Functions re-exported here perform SELECT-only reads against the
 * `account` schema. Sibling services may import this module and call
 * these in-process against the shared Postgres: cross-schema grants are
 * SELECT-only, so the database itself enforces read-only access.
 *
 * Canonical implementations live in src/lib/*; this module is the
 * stable read-side entry point (`eloquentaccount/read-tools`).
 *
 * Note: `lookupApiKey` is intentionally NOT exported here — it fires a
 * fire-and-forget `last_used_at` UPDATE on hit, which makes it a mutate
 * tool despite its name.
 */
export {
  getSpecialistById,
  getSpecialistByAuth0Id,
  getSpecialistByWallet,
  resolveBillingRoot,
  rowToSpecialist,
} from "./lib/specialists.js";
export type { Specialist } from "./lib/specialists.js";

export {
  getKeyByHash,
  listApiKeys,
  listServiceKeys,
} from "./lib/api-keys.js";
export type { ApiKeyRecord } from "./lib/api-keys.js";

export { getEffectiveBalance } from "./lib/billing.js";
export type { EffectiveBalance } from "./lib/billing.js";

export { listAuditEvents } from "./lib/audit.js";
export type { AuditEvent, ListAuditEventsOpts } from "./lib/audit.js";

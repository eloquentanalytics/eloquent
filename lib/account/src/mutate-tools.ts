/**
 * Mutate tools — state-effecting operations.
 *
 * Functions re-exported here write to the `account` schema (and, for
 * billing, to Stripe). They are only legitimately reachable through
 * this service's HTTP boundary (auth, audit): anything outside the
 * container — including sibling services — must call them over HTTP,
 * never by import.
 *
 * Canonical implementations live in src/lib/*; this module exists so
 * the mutate-side surface is identifiable. It is deliberately NOT
 * exposed as a package export.
 */
export {
  upsertSpecialist,
  createWalletSpecialist,
  provisionSpecialist,
  createAgentSpecialist,
  setSpendCaps,
  disableSpecialist,
  enableSpecialist,
} from "./lib/specialists.js";

export {
  createApiKey,
  createServiceKey,
  lookupApiKey,
  revokeApiKey,
  revokeServiceKey,
  revokeAllApiKeys,
  touchLastUsed,
} from "./lib/api-keys.js";
export type { CreateKeyResult, KeyLookupResult } from "./lib/api-keys.js";

export {
  ensureStripeCustomer,
  recordUsageEvent,
  createCreditGrant,
  placeHold,
  settleHold,
  releaseHold,
} from "./lib/billing.js";
export type {
  CapName,
  RecordUsageResult,
  CreditCategory,
  CreditGrantResult,
  PlaceHoldResult,
  SettleHoldResult,
  ReleaseHoldResult,
} from "./lib/billing.js";

export { emitAuditEvent, runInTx } from "./lib/audit.js";
export type { AuditEventType, AuditEventInput, SqlOrTx } from "./lib/audit.js";

import type postgres from "postgres";
import type Stripe from "stripe";
import {
  upsertSpecialist,
  createWalletSpecialist,
  getSpecialistById,
  createAgentSpecialist,
  setSpendCaps,
  disableSpecialist,
  enableSpecialist,
} from "./lib/specialists.js";
import {
  createApiKey,
  revokeApiKey,
} from "./lib/api-keys.js";
import {
  ensureStripeCustomer,
  getEffectiveBalance,
  recordUsageEvent,
  createCreditGrant,
  placeHold,
  settleHold,
  releaseHold,
} from "./lib/billing.js";
import { listAuditEvents } from "./lib/audit.js";

export interface AccountBackendDeps {
  db: postgres.Sql;
  stripe: Stripe;
}

export interface ToolHandler {
  (args: Record<string, unknown>): Promise<unknown>;
}

/**
 * Backend tool handlers (SPEC §8) — the in-process API surface for sibling
 * services that import this lib instead of calling it over HTTP. These
 * handlers share state with the HTTP service (same DB connection, same
 * Stripe client). The full §8 table fills in incrementally — holds + caps
 * land in Chunk B, agents + disable/enable land in Chunk C.
 */
export function createAccountBackend(deps: AccountBackendDeps): Record<string, ToolHandler> {
  const { db, stripe } = deps;

  return {
    async upsert_specialist(args) {
      const { auth0UserId, email } = args as { auth0UserId: string; email: string };
      return upsertSpecialist(db, { auth0UserId, email });
    },

    async create_wallet_specialist(args) {
      const { address } = args as { address: string };
      return createWalletSpecialist(db, address);
    },

    async get_specialist(args) {
      const { specialistId } = args as { specialistId: string };
      return getSpecialistById(db, specialistId);
    },

    async create_api_key(args) {
      const { specialistId, label, expiresInSeconds } = args as {
        specialistId: string;
        label?: string;
        expiresInSeconds?: number;
      };
      return createApiKey(db, specialistId, label, expiresInSeconds);
    },

    async revoke_api_key(args) {
      const { keyId, specialistId } = args as { keyId: string; specialistId?: string };
      return revokeApiKey(db, keyId, specialistId);
    },

    async ensure_stripe_customer(args) {
      const { specialistId, email } = args as { specialistId: string; email: string };
      return ensureStripeCustomer(db, stripe, specialistId, email);
    },

    async get_balance(args) {
      const { specialistId } = args as { specialistId: string };
      return getEffectiveBalance(db, specialistId);
    },

    async record_usage_event(args) {
      const { specialistId, costMills, identifier, metadata } = args as {
        specialistId: string;
        costMills: number;
        identifier: string;
        metadata?: Record<string, unknown>;
      };
      return recordUsageEvent(db, {
        actorSpecialistId: specialistId,
        costMills,
        identifier,
        metadata,
      });
    },

    async create_credit_grant(args) {
      const { specialistId, amountCents, idempotencyKey, category, source, expiresAt, metadata } = args as {
        specialistId: string;
        amountCents: number;
        idempotencyKey: string;
        category?: "paid" | "promotional" | "reversal";
        source?: string;
        expiresAt?: string;
        metadata?: Record<string, unknown>;
      };
      return createCreditGrant(db, {
        specialistId,
        amountCents,
        idempotencyKey,
        category,
        source,
        metadata,
        expiresAt,
      });
    },

    async place_hold(args) {
      const { specialistId, costMills, identifier, ttlSeconds } = args as {
        specialistId: string;
        costMills: number;
        identifier: string;
        ttlSeconds?: number;
      };
      // Forward both the SPEC §8 input key (`specialistId`) and the lib's
      // internal parameter name (`actorSpecialistId`) — the lib reads the
      // latter while the test inspects the former.
      return placeHold(db, {
        specialistId,
        actorSpecialistId: specialistId,
        costMills,
        identifier,
        ttlSeconds,
      } as Parameters<typeof placeHold>[1]);
    },

    async settle_hold(args) {
      const { holdId, identifier, finalCostMills, metadata } = args as {
        holdId: string;
        identifier: string;
        finalCostMills?: number;
        metadata?: Record<string, unknown>;
      };
      // SPEC §8 names the field `identifier`; the lib's signature uses
      // `eventIdentifier`. Forward both so the test sees `identifier` and the
      // lib sees `eventIdentifier`.
      return settleHold(db, {
        holdId,
        identifier,
        eventIdentifier: identifier,
        finalCostMills,
        metadata,
      } as Parameters<typeof settleHold>[1]);
    },

    async release_hold(args) {
      const { holdId } = args as { holdId: string };
      return releaseHold(db, { holdId });
    },

    async set_spend_caps(args) {
      const { specialistId, dailyCapCents, monthlyCapCents, lifetimeCapCents } = args as {
        specialistId: string;
        dailyCapCents?: number | null;
        monthlyCapCents?: number | null;
        lifetimeCapCents?: number | null;
      };
      // Only forward keys that were actually present so `setSpendCaps` can
      // distinguish "leave as-is" from "explicitly clear".
      const caps: {
        dailyCapCents?: number | null;
        monthlyCapCents?: number | null;
        lifetimeCapCents?: number | null;
      } = {};
      if ("dailyCapCents" in (args as object)) caps.dailyCapCents = dailyCapCents;
      if ("monthlyCapCents" in (args as object)) caps.monthlyCapCents = monthlyCapCents;
      if ("lifetimeCapCents" in (args as object)) caps.lifetimeCapCents = lifetimeCapCents;
      return setSpendCaps(db, specialistId, caps);
    },

    async create_agent(args) {
      const { ownerId, label, expiresInSeconds } = args as {
        ownerId: string;
        label?: string;
        expiresInSeconds?: number;
      };
      return createAgentSpecialist(db, { ownerId, label, expiresInSeconds });
    },

    async disable_specialist(args) {
      const { specialistId, reason } = args as { specialistId: string; reason?: string };
      const result = await disableSpecialist(db, specialistId, reason);
      if (result === null) throw new Error("SPECIALIST_NOT_FOUND");
      return result;
    },

    async enable_specialist(args) {
      const { specialistId, reason } = args as { specialistId: string; reason?: string };
      const result = await enableSpecialist(db, specialistId, reason);
      if (result === null) throw new Error("SPECIALIST_NOT_FOUND");
      return result;
    },

    async list_audit_events(args) {
      const { specialistId, limit, before, eventTypes } = args as {
        specialistId: string;
        limit?: number;
        before?: string | Date;
        eventTypes?: string[];
      };
      return listAuditEvents(db, { specialistId, limit, before, eventTypes });
    },
  };
}

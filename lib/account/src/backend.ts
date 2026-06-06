import type postgres from "postgres";
import type Stripe from "stripe";
import {
  upsertSpecialist,
  createWalletSpecialist,
  getSpecialistById,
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
} from "./lib/billing.js";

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
  };
}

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
  sendMeterEvent,
  createCreditGrant,
} from "./lib/billing.js";

export interface AccountBackendDeps {
  db: postgres.Sql;
  stripe: Stripe;
  stripePriceId: string;
  stripeMeterId: string;
}

export interface ToolHandler {
  (args: Record<string, unknown>): Promise<unknown>;
}

/**
 * Creates the account Backend with tool handlers for surfaces dispatch.
 * These handlers are callable by surfaces that normalize inbound requests
 * into tool_call objects.
 */
export function createAccountBackend(deps: AccountBackendDeps): Record<string, ToolHandler> {
  const { db, stripe, stripePriceId, stripeMeterId } = deps;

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
      const { specialistId, label } = args as { specialistId: string; label?: string };
      return createApiKey(db, specialistId, label);
    },

    async revoke_api_key(args) {
      const { keyId, specialistId } = args as { keyId: string; specialistId?: string };
      return revokeApiKey(db, keyId, specialistId);
    },

    async ensure_stripe_customer(args) {
      const { specialistId, email } = args as { specialistId: string; email: string };
      return ensureStripeCustomer(db, stripe, specialistId, email, stripePriceId);
    },

    async get_balance(args) {
      const { stripeCustomerId } = args as { stripeCustomerId: string };
      return getEffectiveBalance(stripe, stripeCustomerId, stripeMeterId);
    },

    async send_meter_event(args) {
      const { stripeCustomerId, costMills, identifier } = args as {
        stripeCustomerId: string;
        costMills: number;
        identifier: string;
      };
      return sendMeterEvent(stripe, stripeCustomerId, costMills, identifier);
    },

    async create_credit_grant(args) {
      const { stripeCustomerId, amountCents, idempotencyKey, category } = args as {
        stripeCustomerId: string;
        amountCents: number;
        idempotencyKey: string;
        category?: "paid" | "promotional";
      };
      return createCreditGrant(stripe, stripeCustomerId, amountCents, idempotencyKey, category);
    },
  };
}

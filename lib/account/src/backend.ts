import type postgres from "postgres";
import type Stripe from "stripe";
import { createLogger, ValidationError, type Logger } from "eloquentsurfaces";
import {
  upsertSpecialist,
  createWalletSpecialist,
  getSpecialistById,
  getSpecialistByWallet,
  createAgentSpecialist,
  setSpendCaps,
  disableSpecialist,
  enableSpecialist,
  resolveBillingRoot,
} from "./lib/specialists.js";
import {
  createApiKey,
  revokeApiKey,
  listApiKeys,
} from "./lib/api-keys.js";
import {
  createSiweChallenge,
  verifySiweSignature,
  normalizeAddress,
  type SiweOptions,
} from "./lib/siwe.js";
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
import {
  buildPaywall,
  computeCreditCents,
  decodePaymentHeader,
  encodeXPaymentResponse,
  settlePayment,
  verifyPayment,
} from "./lib/x402.js";

export interface AccountBackendDeps {
  db: postgres.Sql;
  stripe: Stripe;
  /**
   * x402 deposit configuration (SPEC §6.6). When `x402FacilitatorUrl` or
   * `x402ReceiveAddress` is empty, `process_x402_deposit` returns a 503
   * envelope; the surface still mounts so discovery/OpenAPI stay in sync, but
   * every request is short-circuited before any network or DB I/O.
   *
   * These are optional only because non-account hosts (tests, other services
   * sharing this backend) may not configure x402 — `createAccountApp` always
   * passes them through.
   */
  x402FacilitatorUrl?: string;
  x402ReceiveAddress?: string;
  x402Network?: string;
  x402Asset?: string;
  /** Fraction added to deposits as a service fee. `0.1` → 10%. Defaults to 0. */
  serviceFeeRate?: number;
  /**
   * Canonical base URL of this deployment, used to build Stripe Checkout
   * success/cancel URLs (SPEC §6.4). Defaults to an empty string when the
   * host omits it; `create_checkout_session` then produces relative
   * `/pricing?...` URLs, which still work for same-origin browsers but are
   * not recommended for production. `createAccountApp` always passes the
   * real value through.
   */
  appBaseUrl?: string;
  /**
   * SIWE (Sign-In With Ethereum) options bundle (SPEC §15.2, §15.4) used by
   * the four wallet_* handlers. When omitted, the handlers fall back to a
   * derived bundle that uses the host of `appBaseUrl` as the EIP-4361
   * domain, `"Sign in to Eloquent"` as the statement, and chain id 1
   * (mainnet). `createAccountApp` derives these from its own deps.
   */
  siweOptions?: SiweOptions;
  /**
   * Shared pino logger. When omitted, a default logger with
   * `service: "account"` is created. The backend emits structured lines for
   * x402 settlement / credit-grant failure paths that need operator
   * attention.
   */
  logger?: Logger;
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
  const {
    db,
    stripe,
    x402FacilitatorUrl = "",
    x402ReceiveAddress = "",
    x402Network = "base",
    x402Asset = "USDC",
    serviceFeeRate = 0,
    appBaseUrl = "",
    siweOptions,
  } = deps;
  const log = deps.logger ?? createLogger({ service: "account" });

  // Derive a working SiweOptions bundle when the host didn't pass one. We
  // pull the EIP-4361 `domain` from the host of `appBaseUrl` and fall back
  // to `"localhost"` if `appBaseUrl` is empty or unparseable — tests run
  // with these defaults and the canonical service always supplies the real
  // bundle from `createAccountApp`.
  const resolvedSiweOptions: SiweOptions = siweOptions ?? {
    domain: (() => {
      try {
        return appBaseUrl ? new URL(appBaseUrl).host : "localhost";
      } catch {
        return "localhost";
      }
    })(),
    appBaseUrl: appBaseUrl || "http://localhost",
    statement: "Sign in to Eloquent",
    chainId: 1,
  };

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

    // -----------------------------------------------------------------------
    // create_checkout_session (SPEC §6.4)
    // -----------------------------------------------------------------------
    //
    // Surface-facing tool consumed by `stripe_checkout_surface`. Validates the
    // requested `amount_cents`, ensures a Stripe customer for the caller,
    // applies the service-fee gross-up, and creates a hosted Stripe Checkout
    // session. Returns `{url, session_id}` for the browser to redirect into.
    //
    // The actual credit grant is minted later by the
    // `checkout.session.completed` webhook (§6.5), not here — this endpoint
    // only kicks off the hosted-checkout flow.
    //
    // The adapter in `createAccountApp` merges `specialistId` from
    // `ctx.principal.id` into the args before calling here; the surface
    // short-circuits anonymous callers with 401 before dispatch.
    //
    // Validation is part of the handler: bad input throws, and the surface
    // library's `commonErrorHandler` renders that as RFC 9457 problem+json
    // with status 400.
    async create_checkout_session(args) {
      const { specialistId, amount_cents } = args as {
        specialistId?: string;
        amount_cents?: unknown;
      };

      // The adapter normally fills this in from ctx.principal.id; if it's
      // missing we are being called outside of a surface dispatch in a way
      // that doesn't make sense for a checkout flow.
      if (!specialistId) {
        throw new Error("create_checkout_session requires specialistId from principal");
      }

      if (
        typeof amount_cents !== "number"
        || !Number.isInteger(amount_cents)
        || amount_cents < 100
        || amount_cents > 100000
      ) {
        // ValidationError → commonErrorHandler renders 400 problem+json.
        throw new ValidationError(
          "amount_cents must be an integer between 100 and 100000",
        );
      }

      const specialist = await getSpecialistById(db, specialistId);
      if (!specialist) throw new Error("SPECIALIST_NOT_FOUND");

      const email = specialist.email ?? "";
      const customerId = await ensureStripeCustomer(db, stripe, specialistId, email);

      const gross = Math.round(amount_cents * (1 + serviceFeeRate));

      const session = await stripe.checkout.sessions.create({
        payment_method_types: ["card"],
        mode: "payment",
        customer: customerId,
        line_items: [
          {
            price_data: {
              currency: "usd",
              product_data: { name: "Eloquent Credits" },
              unit_amount: gross,
            },
            quantity: 1,
          },
        ],
        metadata: {
          credit_amount_cents: String(amount_cents),
          source_app: "account",
        },
        success_url: `${appBaseUrl}/pricing?success=true`,
        cancel_url: `${appBaseUrl}/pricing?canceled=true`,
      });

      return {
        url: session.url,
        session_id: session.id,
      };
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
      const { actorSpecialistId, costMills, identifier, ttlSeconds } = args as {
        actorSpecialistId: string;
        costMills: number;
        identifier: string;
        ttlSeconds?: number;
      };
      return placeHold(db, { actorSpecialistId, costMills, identifier, ttlSeconds });
    },

    async settle_hold(args) {
      const { holdId, eventIdentifier, finalCostMills, metadata } = args as {
        holdId: string;
        eventIdentifier: string;
        finalCostMills?: number;
        metadata?: Record<string, unknown>;
      };
      return settleHold(db, { holdId, eventIdentifier, finalCostMills, metadata });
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

    // -----------------------------------------------------------------------
    // process_x402_deposit (SPEC §6.6)
    // -----------------------------------------------------------------------
    //
    // Surface-facing tool consumed by `x402_deposit_surface`. Composes the
    // two-phase HTTP 402 handshake — paywall challenge generation, facilitator
    // verify + settle, and credit-grant insertion — and returns an HTTP
    // ENVELOPE `{status, body, headers}` so the surface can render the right
    // status code and headers without the handler depending on Hono.
    //
    // The adapter in `createAccountApp` merges `specialistId` from
    // `ctx.principal.id` into the args before calling here.
    async process_x402_deposit(args) {
      const {
        specialistId,
        amount_usd,
        x_payment_header,
        resource_url,
      } = args as {
        specialistId?: string;
        amount_usd?: unknown;
        x_payment_header?: string | null;
        resource_url?: string;
      };

      // --- Unconfigured: 503 envelope ----------------------------------------
      if (!x402FacilitatorUrl || !x402ReceiveAddress) {
        return {
          status: 503,
          body: { error: "x402 deposit not configured" },
        };
      }

      // --- Body validation ---------------------------------------------------
      if (
        typeof amount_usd !== "number"
        || !Number.isFinite(amount_usd)
        || amount_usd <= 0
      ) {
        return {
          status: 400,
          body: { error: "amount_usd required (positive number)" },
        };
      }

      const paywall = buildPaywall(
        amount_usd,
        x402Network,
        x402Asset,
        x402ReceiveAddress,
        resource_url ?? "",
      );

      // --- Phase 1: no X-Payment → 402 with paywall --------------------------
      if (!x_payment_header) {
        return {
          status: 402,
          body: { x402Version: 1, error: "Payment required", accepts: [paywall] },
        };
      }

      // --- Phase 2: decode the header ----------------------------------------
      const paymentPayload = decodePaymentHeader(x_payment_header);
      if (paymentPayload === null) {
        return {
          status: 402,
          body: {
            x402Version: 1,
            error: "invalid X-Payment header",
            accepts: [paywall],
          },
        };
      }

      // --- Verify ------------------------------------------------------------
      const verifyJson = await verifyPayment(
        x402FacilitatorUrl,
        paymentPayload,
        paywall,
        log,
      );
      if (verifyJson === null) {
        return { status: 502, body: { error: "x402 verify failed" } };
      }
      if (verifyJson.isValid === false) {
        const reason = verifyJson.invalidReason ?? "payment rejected";
        return {
          status: 402,
          body: { x402Version: 1, error: reason, accepts: [paywall] },
        };
      }

      // --- Settle ------------------------------------------------------------
      const settleJson = await settlePayment(
        x402FacilitatorUrl,
        paymentPayload,
        paywall,
        log,
      );
      if (settleJson === null) {
        return { status: 502, body: { error: "x402 settle failed" } };
      }
      if (!settleJson.success || !settleJson.txHash) {
        return { status: 502, body: { error: "x402 settle failed" } };
      }

      const txHash = settleJson.txHash;
      const networkId = settleJson.networkId ?? x402Network;

      // --- Compute credit ----------------------------------------------------
      const { paidCents, creditedCents } = computeCreditCents(
        paywall.maxAmountRequired,
        serviceFeeRate,
      );

      // --- Guard: settled payments MUST attribute to a caller ---------------
      // Phase 2 must NOT credit `null` — surface-mounted dispatch should always
      // resolve a specialistId via the bearer middleware before this runs.
      if (!specialistId) {
        log.error(
          { tx_hash: txHash },
          "x402_settle_no_specialist",
        );
        return {
          status: 502,
          body: {
            error: "settled but credit grant failed",
            tx_hash: txHash,
          },
        };
      }

      // --- Resolve billing root + credit ------------------------------------
      const rootId = (await resolveBillingRoot(db, specialistId)) ?? specialistId;
      const idempotencyKey = `x402:${txHash}`;
      let grantResult: Awaited<ReturnType<typeof createCreditGrant>>;
      try {
        grantResult = await createCreditGrant(db, {
          specialistId: rootId,
          amountCents: creditedCents,
          category: "paid",
          source: "x402",
          idempotencyKey,
          actorSpecialistId: specialistId,
          metadata: {
            tx_hash: txHash,
            network_id: networkId,
            payer: settleJson.payer ?? null,
            paid_cents: paidCents,
          },
        });
      } catch (err) {
        // Settlement is final; this needs operator reconciliation.
        log.error(
          {
            err,
            tx_hash: txHash,
            network_id: networkId,
            specialist_id: rootId,
            idempotency_key: idempotencyKey,
          },
          "x402_grant_failed_after_settle",
        );
        return {
          status: 502,
          body: {
            error: "settled but credit grant failed",
            tx_hash: txHash,
          },
        };
      }

      if (!grantResult.granted && grantResult.reason !== "duplicate") {
        // sign_mismatch shouldn't happen here (paid + positive), but treat
        // anything that isn't success or idempotency as a reconciliation case.
        log.error(
          {
            reason: grantResult.reason,
            tx_hash: txHash,
            network_id: networkId,
            specialist_id: rootId,
            idempotency_key: idempotencyKey,
          },
          "x402_grant_failed_after_settle",
        );
        return {
          status: 502,
          body: {
            error: "settled but credit grant failed",
            tx_hash: txHash,
          },
        };
      }

      const grantId = grantResult.grantId;
      const xPaymentResponse = encodeXPaymentResponse(txHash, networkId);

      return {
        status: 200,
        body: {
          deposited_cents: paidCents,
          credited_cents: creditedCents,
          grant_id: grantId,
          tx_hash: txHash,
        },
        headers: { "X-Payment-Response": xPaymentResponse },
      };
    },

    // -----------------------------------------------------------------------
    // wallet_challenge / wallet_verify / wallet_revoke_key / wallet_rotate_key
    // (SPEC §15.4) — the four ToolHandlers dispatched by
    // `siwe_wallet_auth_surface`. Wallet routes are NOT bearer-authenticated;
    // the SIWE signature on each request body is the auth, so these handlers
    // derive caller identity from the recovered signer address rather than
    // from `ctx.principal`. Errors are returned as `{status, body}` envelopes
    // so the surface renders precise 400/401/404 codes without the handler
    // depending on Hono.
    // -----------------------------------------------------------------------

    async wallet_challenge(args) {
      const { address } = args as { address?: unknown };

      if (typeof address !== "string" || address.length === 0) {
        return {
          status: 400,
          body: { error: "address query parameter required" },
        };
      }

      // `normalizeAddress` throws on any input that isn't a well-formed
      // Ethereum address. Catch + return a 400 envelope so the surface
      // renders the right status without leaking stack frames.
      let normalized: string;
      try {
        normalized = normalizeAddress(address);
      } catch (err) {
        return {
          status: 400,
          body: { error: err instanceof Error ? err.message : "Invalid address" },
        };
      }

      const { message, nonce } = await createSiweChallenge(
        db,
        normalized,
        resolvedSiweOptions,
      );
      return { message, nonce };
    },

    async wallet_verify(args) {
      const { message, signature } = args as {
        message?: unknown;
        signature?: unknown;
      };

      if (typeof message !== "string" || typeof signature !== "string") {
        return {
          status: 400,
          body: { error: "message and signature required" },
        };
      }

      const recovered = await verifySiweSignature(
        db,
        message,
        signature,
        resolvedSiweOptions,
      );
      if (recovered === null) {
        return {
          status: 401,
          body: { error: "Invalid or expired signature" },
        };
      }

      // `verifySiweSignature` returns the EIP-55 checksummed address. We
      // look up the specialists row by the lowercased form to match how
      // `createWalletSpecialist` stores the address.
      const existing = await getSpecialistByWallet(db, recovered);
      if (existing) {
        return {
          address: recovered,
          user_id: existing.id,
          is_new_user: false,
        };
      }

      const { specialist, apiKey } = await createWalletSpecialist(db, recovered);
      return {
        address: recovered,
        user_id: specialist.id,
        is_new_user: true,
        api_key: apiKey,
      };
    },

    async wallet_revoke_key(args) {
      const { message, signature, key_id } = args as {
        message?: unknown;
        signature?: unknown;
        key_id?: unknown;
      };

      if (
        typeof message !== "string"
        || typeof signature !== "string"
        || typeof key_id !== "string"
      ) {
        return {
          status: 400,
          body: { error: "message, signature, and key_id required" },
        };
      }

      const recovered = await verifySiweSignature(
        db,
        message,
        signature,
        resolvedSiweOptions,
      );
      if (recovered === null) {
        return {
          status: 401,
          body: { error: "Invalid or expired signature" },
        };
      }

      const specialist = await getSpecialistByWallet(db, recovered);
      if (!specialist) {
        return {
          status: 404,
          body: { error: "No account found for this wallet" },
        };
      }

      // Scope the revoke to this wallet's specialist so one wallet cannot
      // revoke another wallet's key by guessing its uuid.
      const revoked = await revokeApiKey(db, key_id, specialist.id);
      if (!revoked) {
        return {
          status: 404,
          body: { error: "Key not found or already revoked" },
        };
      }

      return { revoked: true, key_id };
    },

    async wallet_rotate_key(args) {
      const { message, signature } = args as {
        message?: unknown;
        signature?: unknown;
      };

      if (typeof message !== "string" || typeof signature !== "string") {
        return {
          status: 400,
          body: { error: "message and signature required" },
        };
      }

      const recovered = await verifySiweSignature(
        db,
        message,
        signature,
        resolvedSiweOptions,
      );
      if (recovered === null) {
        return {
          status: 401,
          body: { error: "Invalid or expired signature" },
        };
      }

      const specialist = await getSpecialistByWallet(db, recovered);
      if (!specialist) {
        return {
          status: 404,
          body: { error: "No account found for this wallet" },
        };
      }

      // Revoke each active key individually so each emits its own
      // `key.revoked` audit event with the wallet's specialist as actor.
      // `listApiKeys` returns rows in newest-first order; we only attempt to
      // revoke rows that aren't already revoked (revokedAt is null).
      const existingKeys = await listApiKeys(db, specialist.id);
      let revokedCount = 0;
      for (const key of existingKeys) {
        if (key.revokedAt) continue;
        const ok = await revokeApiKey(db, key.id, specialist.id);
        if (ok) revokedCount += 1;
      }

      const created = await createApiKey(db, specialist.id, "rotated via SIWE");
      return {
        revoked_count: revokedCount,
        api_key: created.plaintextKey,
        key_id: created.id,
        key_prefix: created.keyPrefix,
        warning: "Store this API key now — it cannot be retrieved later.",
      };
    },
  };
}

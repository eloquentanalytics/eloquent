import { Hono } from "hono";
import type postgres from "postgres";
import { createCreditGrant } from "../lib/billing.js";
import { resolveBillingRoot } from "../lib/specialists.js";

export interface DepositRouteDeps {
  db: postgres.Sql;
  x402FacilitatorUrl: string;
  x402ReceiveAddress: string;
  x402Network: string;
  x402Asset: string;
  serviceFeeRate: number;
}

/**
 * `POST /api/deposit` — x402 USDC deposit flow (SPEC §6.6).
 *
 * Two-phase HTTP-402 handshake:
 *
 *   - Phase 1 (no `X-Payment`): respond `402` with a paywall JSON the client
 *     must satisfy with a signed USDC transfer.
 *   - Phase 2 (with `X-Payment`): decode, verify with the facilitator, settle
 *     with the facilitator, and credit the caller's billing root.
 *
 * The route is only mounted as a real handler when both `X402_FACILITATOR_URL`
 * and `X402_RECEIVE_ADDRESS` are non-empty; otherwise every request returns
 * `503 {"error":"x402 deposit not configured"}` regardless of body or headers.
 *
 * NOTE: the facilitator is hit via `globalThis.fetch` so the test suite can
 * stub it with `vi.fn()`.
 */
export function createDepositRoutes(deps: DepositRouteDeps): Hono {
  const {
    db,
    x402FacilitatorUrl,
    x402ReceiveAddress,
    x402Network,
    x402Asset,
    serviceFeeRate,
  } = deps;

  const app = new Hono();

  // Unconfigured: 503 for every request, no body parsing, no validation.
  if (!x402FacilitatorUrl || !x402ReceiveAddress) {
    app.all("/api/deposit", (c) =>
      c.json({ error: "x402 deposit not configured" }, 503),
    );
    return app;
  }

  app.post("/api/deposit", async (c) => {
    // --- Body validation (runs before both phases) ---------------------------
    let body: { amount_usd?: unknown };
    try {
      body = await c.req.json<{ amount_usd?: unknown }>();
    } catch {
      body = {};
    }
    const amountUsd = body.amount_usd;
    if (
      typeof amountUsd !== "number"
      || !Number.isFinite(amountUsd)
      || amountUsd <= 0
    ) {
      return c.json({ error: "amount_usd required (positive number)" }, 400);
    }

    // USDC: 6 decimals. Stored as a string so large values keep precision.
    const requestedUnits = Math.floor(amountUsd * 1_000_000).toString();

    const paywall = {
      scheme: "exact" as const,
      network: x402Network,
      asset: x402Asset,
      maxAmountRequired: requestedUnits,
      resource: c.req.url,
      description: "Deposit USDC to Eloquent balance",
      mimeType: "application/json",
      payTo: x402ReceiveAddress,
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    };

    const xPaymentHeader = c.req.header("X-Payment");

    // --- Phase 1: no X-Payment → 402 + paywall -------------------------------
    if (!xPaymentHeader) {
      return c.json(
        { x402Version: 1, error: "Payment required", accepts: [paywall] },
        402,
      );
    }

    // --- Phase 2: decode the X-Payment header --------------------------------
    let paymentPayload: unknown;
    try {
      const decoded = Buffer.from(xPaymentHeader, "base64").toString("utf8");
      paymentPayload = JSON.parse(decoded);
    } catch {
      return c.json(
        {
          x402Version: 1,
          error: "invalid X-Payment header",
          accepts: [paywall],
        },
        402,
      );
    }

    const facilitatorBody = {
      x402Version: 1,
      paymentHeader: paymentPayload,
      paymentRequirements: paywall,
    };

    // --- Verify --------------------------------------------------------------
    let verifyJson: { isValid?: boolean; invalidReason?: string };
    try {
      const verifyRes = await globalThis.fetch(
        `${x402FacilitatorUrl}/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(facilitatorBody),
        },
      );
      verifyJson = await verifyRes.json() as typeof verifyJson;
    } catch (err) {
      console.error("x402 verify network error", err);
      return c.json({ error: "x402 verify failed" }, 502);
    }

    if (verifyJson?.isValid === false) {
      const reason = verifyJson.invalidReason ?? "payment rejected";
      return c.json(
        { x402Version: 1, error: reason, accepts: [paywall] },
        402,
      );
    }

    // --- Settle --------------------------------------------------------------
    // CRITICAL: do NOT retry settle on the same payment — the facilitator owns
    // retry semantics and a re-submit could double-settle.
    let settleJson: {
      success?: boolean;
      reason?: string;
      txHash?: string;
      networkId?: string;
      payer?: string;
    };
    try {
      const settleRes = await globalThis.fetch(
        `${x402FacilitatorUrl}/settle`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(facilitatorBody),
        },
      );
      settleJson = await settleRes.json() as typeof settleJson;
    } catch (err) {
      console.error("x402 settle network error", err);
      return c.json({ error: "x402 settle failed" }, 502);
    }

    if (!settleJson?.success || !settleJson.txHash) {
      return c.json({ error: "x402 settle failed" }, 502);
    }

    const txHash = settleJson.txHash;
    const networkId = settleJson.networkId ?? x402Network;

    // --- Compute credit ------------------------------------------------------
    // USDC has 6 decimals; cents have 2; divide by 10⁴. `requestedUnits` is
    // what the client said it would pay, which is what the facilitator
    // verified and settled — using that keeps the on-chain↔ledger math in
    // sync without a round-trip through the settle payload.
    const paidUnits = Number(requestedUnits);
    const paidCents = Math.floor(paidUnits / 10_000);
    const creditedCents = Math.round(paidCents / (1 + serviceFeeRate));

    // --- Resolve billing root + credit ---------------------------------------
    const callerSpecialistId = c.get("specialistId") as string | null;
    if (!callerSpecialistId) {
      // Shouldn't happen — the bearer middleware sets this — but guard so the
      // route can't accidentally credit `null`.
      console.error("x402 deposit settled but caller has no specialistId", {
        tx_hash: txHash,
      });
      return c.json(
        { error: "settled but credit grant failed", tx_hash: txHash },
        502,
      );
    }
    const rootId = (await resolveBillingRoot(db, callerSpecialistId))
      ?? callerSpecialistId;

    const idempotencyKey = `x402:${txHash}`;
    let grantResult: Awaited<ReturnType<typeof createCreditGrant>>;
    try {
      grantResult = await createCreditGrant(db, {
        specialistId: rootId,
        amountCents: creditedCents,
        category: "paid",
        source: "x402",
        idempotencyKey,
        actorSpecialistId: callerSpecialistId,
        metadata: {
          tx_hash: txHash,
          network_id: networkId,
          payer: settleJson.payer ?? null,
          paid_cents: paidCents,
        },
      });
    } catch (err) {
      // Settlement is final; this needs operator reconciliation.
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "error",
        service: "account",
        event: "x402_grant_failed_after_settle",
        tx_hash: txHash,
        network_id: networkId,
        specialist_id: rootId,
        idempotency_key: idempotencyKey,
        error: err instanceof Error ? err.message : String(err),
      }));
      return c.json(
        { error: "settled but credit grant failed", tx_hash: txHash },
        502,
      );
    }

    if (!grantResult.granted && grantResult.reason !== "duplicate") {
      // sign_mismatch shouldn't happen here (paid + positive), but treat
      // anything that isn't success or idempotency as a reconciliation case.
      console.error(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: "error",
        service: "account",
        event: "x402_grant_failed_after_settle",
        tx_hash: txHash,
        network_id: networkId,
        specialist_id: rootId,
        idempotency_key: idempotencyKey,
        reason: grantResult.reason,
      }));
      return c.json(
        { error: "settled but credit grant failed", tx_hash: txHash },
        502,
      );
    }

    const grantId = grantResult.grantId;

    // Set X-Payment-Response header per §6.6 step 5.
    const xPaymentResponse = Buffer.from(
      JSON.stringify({ success: true, txHash, networkId }),
      "utf8",
    ).toString("base64");
    c.header("X-Payment-Response", xPaymentResponse);

    return c.json({
      deposited_cents: paidCents,
      credited_cents: creditedCents,
      grant_id: grantId,
      tx_hash: txHash,
    });
  });

  return app;
}

/**
 * Pure helpers for the x402 USDC deposit handshake (SPEC §6.6).
 *
 * Extracted from the legacy `routes/deposit.ts` so the §6.6 composition can be
 * driven from the surface-facing backend handler (`process_x402_deposit`)
 * without any Hono coupling. The handler in `backend.ts` glues these together
 * and returns an HTTP envelope `{status, body, headers}` that
 * `x402_deposit_surface` renders.
 *
 * Standards:
 *   - x402 HTTP Payment Protocol (draft) — https://x402.org
 *   - ERC-20 USDC (6 decimals on Base).
 */

import type { Logger } from "eloquentsurfaces";

/** A canonical x402 paywall (the value the protocol calls `paymentRequirements`). */
export interface X402Paywall {
  scheme: "exact";
  network: string;
  asset: string;
  /** USDC base units (6 decimals) as a string — JSON-safe for large values. */
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: "application/json";
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
}

/**
 * Build a paywall for the configured network/asset/payee. The `resourceUrl`
 * is the canonical absolute URL the caller hit — we surface it verbatim so
 * the facilitator can scope the verify+settle to a single endpoint.
 */
export function buildPaywall(
  amountUsd: number,
  network: string,
  asset: string,
  payTo: string,
  resourceUrl: string,
): X402Paywall {
  // USDC: 6 decimals. Stored as a string so large values keep precision when
  // round-tripped through JSON.
  const requestedUnits = Math.floor(amountUsd * 1_000_000).toString();
  return {
    scheme: "exact",
    network,
    asset,
    maxAmountRequired: requestedUnits,
    resource: resourceUrl,
    description: "Deposit USDC to Eloquent balance",
    mimeType: "application/json",
    payTo,
    maxTimeoutSeconds: 300,
    extra: { name: "USDC", version: "2" },
  };
}

/**
 * Decode an `X-Payment` header value (base64-encoded JSON). Returns the parsed
 * value or `null` if decoding/parsing fails — callers translate `null` into a
 * 402 with the original paywall.
 */
export function decodePaymentHeader(xPayment: string): unknown | null {
  try {
    const decoded = Buffer.from(xPayment, "base64").toString("utf8");
    return JSON.parse(decoded);
  } catch {
    return null;
  }
}

/** Shape returned by the facilitator's `/verify` endpoint. */
export interface X402VerifyResult {
  isValid?: boolean;
  invalidReason?: string;
}

/** Shape returned by the facilitator's `/settle` endpoint. */
export interface X402SettleResult {
  success?: boolean;
  reason?: string;
  txHash?: string;
  networkId?: string;
  payer?: string;
}

/**
 * Call the facilitator's `/verify`. Returns the parsed JSON, or `null` on a
 * network/parse error — callers translate `null` into a 502 envelope.
 */
export async function verifyPayment(
  facilitatorUrl: string,
  paymentPayload: unknown,
  paywall: X402Paywall,
  logger?: Logger,
): Promise<X402VerifyResult | null> {
  const body = {
    x402Version: 1,
    paymentHeader: paymentPayload,
    paymentRequirements: paywall,
  };
  try {
    const res = await globalThis.fetch(`${facilitatorUrl}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as X402VerifyResult;
  } catch (err) {
    logger?.error({ err, facilitator_url: facilitatorUrl }, "x402_verify_network_error");
    return null;
  }
}

/**
 * Call the facilitator's `/settle`. CRITICAL: do NOT retry settle on the same
 * payment — the facilitator owns retry semantics and a re-submit could
 * double-settle.
 */
export async function settlePayment(
  facilitatorUrl: string,
  paymentPayload: unknown,
  paywall: X402Paywall,
  logger?: Logger,
): Promise<X402SettleResult | null> {
  const body = {
    x402Version: 1,
    paymentHeader: paymentPayload,
    paymentRequirements: paywall,
  };
  try {
    const res = await globalThis.fetch(`${facilitatorUrl}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json()) as X402SettleResult;
  } catch (err) {
    logger?.error({ err, facilitator_url: facilitatorUrl }, "x402_settle_network_error");
    return null;
  }
}

/**
 * Convert the requested USDC base-units (6-decimal) into post-fee credit
 * cents (2-decimal). USDC has 6 decimals and cents have 2, so the raw
 * deposit-cents is `units / 10⁴`; the credited amount is that scaled down by
 * `(1 + serviceFeeRate)`.
 *
 * Returns `{paidCents, creditedCents}` — `paidCents` is what hit the chain,
 * `creditedCents` is what posts to the ledger.
 */
export function computeCreditCents(
  requestedUnits: string,
  serviceFeeRate: number,
): { paidCents: number; creditedCents: number } {
  const paidUnits = Number(requestedUnits);
  const paidCents = Math.floor(paidUnits / 10_000);
  const creditedCents = Math.round(paidCents / (1 + serviceFeeRate));
  return { paidCents, creditedCents };
}

/**
 * Build the `X-Payment-Response` header per x402 §6.6 step 5: a base64-encoded
 * JSON blob containing `{success, txHash, networkId}` — the client uses this
 * to confirm settlement out-of-band.
 */
export function encodeXPaymentResponse(txHash: string, networkId: string): string {
  return Buffer.from(
    JSON.stringify({ success: true, txHash, networkId }),
    "utf8",
  ).toString("base64");
}

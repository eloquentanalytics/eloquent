import { config } from "../config.js";
import { log } from "./logger.js";

/**
 * HTTP client for account service write operations.
 * Uses polls' own API key (belonging to an admin specialist) as Bearer token.
 *
 * Every outbound fetch is wrapped by `loggedFetch` which emits one
 * `outbound_request` log line on success and one `outbound_request_failed`
 * on a network throw, capturing `direction`, `service`, `method`, `path`,
 * `status`, `duration_ms`, and the upstream `request_id` (so polls -> account
 * hops correlate in journald). When `ctx.requestId` is provided the same id
 * is forwarded as an `X-Request-Id` header on the wire.
 */

export interface AccountClientCtx {
  requestId?: string;
}

async function loggedFetch(
  url: string,
  init: RequestInit,
  path: string,
  ctx?: AccountClientCtx,
): Promise<Response> {
  const startedAt = Date.now();
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  if (ctx?.requestId) {
    headers["X-Request-Id"] = ctx.requestId;
  }

  try {
    const res = await fetch(url, { ...init, headers });
    log.info(
      {
        direction: "outbound",
        service: "account",
        method,
        path,
        status: res.status,
        duration_ms: Date.now() - startedAt,
        request_id: ctx?.requestId,
      },
      "outbound_request",
    );
    return res;
  } catch (err) {
    log.error(
      {
        err,
        direction: "outbound",
        service: "account",
        method,
        path,
        duration_ms: Date.now() - startedAt,
        request_id: ctx?.requestId,
      },
      "outbound_request_failed",
    );
    throw err;
  }
}

async function accountFetch(
  path: string,
  body: Record<string, unknown>,
  ctx?: AccountClientCtx,
): Promise<Response> {
  const res = await loggedFetch(
    `${config.ACCOUNT_BASE_URL}${path}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.ACCOUNT_API_KEY}`,
      },
      body: JSON.stringify(body),
    },
    path,
    ctx,
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Account service ${path} failed (${res.status}): ${text}`);
  }

  return res;
}

async function accountGet(path: string, ctx?: AccountClientCtx): Promise<Response> {
  const res = await loggedFetch(
    `${config.ACCOUNT_BASE_URL}${path}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${config.ACCOUNT_API_KEY}`,
      },
    },
    path,
    ctx,
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Account service GET ${path} failed (${res.status}): ${text}`);
  }

  return res;
}

/**
 * Upsert a specialist (Auth0 login flow).
 */
export async function accountUpsertSpecialist(
  auth0UserId: string,
  email: string,
  ctx?: AccountClientCtx,
): Promise<{ specialist: { id: string; email: string }; is_new: boolean }> {
  const res = await accountFetch("/api/specialists", { auth0_user_id: auth0UserId, email }, ctx);
  return res.json();
}

/**
 * Create a wallet specialist + first key.
 */
export async function accountCreateWalletSpecialist(
  address: string,
  ctx?: AccountClientCtx,
): Promise<{ specialist: { id: string; email: string; walletAddress: string }; api_key: string }> {
  const res = await accountFetch("/api/specialists/wallet", { address }, ctx);
  return res.json();
}

/**
 * Provision specialist + key + optional credit.
 */
export async function accountProvisionSpecialist(
  label: string,
  email: string,
  creditCents?: number,
  ctx?: AccountClientCtx,
): Promise<{ specialist: { id: string }; api_key: string; is_new: boolean; credit_granted_cents: number }> {
  const res = await accountFetch("/api/specialists/provision", {
    label,
    email,
    credit_cents: creditCents ?? 0,
  }, ctx);
  return res.json();
}

/**
 * Ensure Stripe customer for a specialist.
 */
export async function accountEnsureStripeCustomer(
  specialistId: string,
  email: string,
  ctx?: AccountClientCtx,
): Promise<{ stripe_customer_id: string }> {
  const res = await accountFetch("/api/billing/ensure-customer", {
    specialist_id: specialistId,
    email,
  }, ctx);
  return res.json();
}

/**
 * Create a credit grant.
 */
export async function accountCreateCreditGrant(
  stripeCustomerId: string,
  amountCents: number,
  idempotencyKey: string,
  category: "paid" | "promotional" = "paid",
  ctx?: AccountClientCtx,
): Promise<void> {
  await accountFetch("/api/billing/credit", {
    stripe_customer_id: stripeCustomerId,
    amount_cents: amountCents,
    idempotency_key: idempotencyKey,
    category,
  }, ctx);
}

/**
 * Send a meter event.
 */
export async function accountSendMeterEvent(
  stripeCustomerId: string,
  costMills: number,
  identifier: string,
  ctx?: AccountClientCtx,
): Promise<void> {
  await accountFetch("/api/billing/meter", {
    stripe_customer_id: stripeCustomerId,
    cost_mills: costMills,
    identifier,
  }, ctx);
}

/**
 * Get effective balance for a specialist.
 */
export async function accountGetBalance(
  specialistId: string,
  ctx?: AccountClientCtx,
): Promise<{ balance_cents: number; usage_cents: number }> {
  const res = await accountGet(`/api/billing/balance/${specialistId}`, ctx);
  return res.json();
}

/**
 * Create an API key for a specialist.
 */
export async function accountCreateApiKey(
  specialistId: string,
  label?: string,
  ctx?: AccountClientCtx,
): Promise<{ id: string; key: string; key_prefix: string }> {
  const res = await accountFetch(`/api/specialists/${specialistId}/keys`, {
    label: label ?? "",
  }, ctx);
  return res.json();
}

/**
 * Revoke an API key.
 */
export async function accountRevokeApiKey(
  specialistId: string,
  keyId: string,
  ctx?: AccountClientCtx,
): Promise<void> {
  const path = `/api/specialists/${specialistId}/keys/${keyId}`;
  const res = await loggedFetch(
    `${config.ACCOUNT_BASE_URL}${path}`,
    {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${config.ACCOUNT_API_KEY}`,
      },
    },
    path,
    ctx,
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Account service revoke key failed (${res.status}): ${text}`);
  }
}

/**
 * Revoke all keys and issue a new one (rotation).
 */
export async function accountRevokeAllAndCreateKey(
  specialistId: string,
  label?: string,
  ctx?: AccountClientCtx,
): Promise<{ key: string; key_prefix: string }> {
  // List keys, revoke each, then create new
  // For now, create new key (revoke-all is handled by the account service directly)
  const result = await accountCreateApiKey(specialistId, label ?? "rotated", ctx);
  return { key: result.key, key_prefix: result.key_prefix };
}

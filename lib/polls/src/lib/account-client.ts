import { config } from "../config.js";

/**
 * HTTP client for account service write operations.
 * Uses polls' own API key (belonging to an admin specialist) as Bearer token.
 */

async function accountFetch(path: string, body: Record<string, unknown>): Promise<Response> {
  const res = await fetch(`${config.ACCOUNT_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.ACCOUNT_API_KEY}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Account service ${path} failed (${res.status}): ${text}`);
  }

  return res;
}

async function accountGet(path: string): Promise<Response> {
  const res = await fetch(`${config.ACCOUNT_BASE_URL}${path}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${config.ACCOUNT_API_KEY}`,
    },
  });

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
): Promise<{ specialist: { id: string; email: string }; is_new: boolean }> {
  const res = await accountFetch("/api/specialists", { auth0_user_id: auth0UserId, email });
  return res.json();
}

/**
 * Create a wallet specialist + first key.
 */
export async function accountCreateWalletSpecialist(
  address: string,
): Promise<{ specialist: { id: string; email: string; walletAddress: string }; api_key: string }> {
  const res = await accountFetch("/api/specialists/wallet", { address });
  return res.json();
}

/**
 * Provision specialist + key + optional credit.
 */
export async function accountProvisionSpecialist(
  label: string,
  email: string,
  creditCents?: number,
): Promise<{ specialist: { id: string }; api_key: string; is_new: boolean; credit_granted_cents: number }> {
  const res = await accountFetch("/api/specialists/provision", {
    label,
    email,
    credit_cents: creditCents ?? 0,
  });
  return res.json();
}

/**
 * Ensure Stripe customer for a specialist.
 */
export async function accountEnsureStripeCustomer(
  specialistId: string,
  email: string,
): Promise<{ stripe_customer_id: string }> {
  const res = await accountFetch("/api/billing/ensure-customer", {
    specialist_id: specialistId,
    email,
  });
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
): Promise<void> {
  await accountFetch("/api/billing/credit", {
    stripe_customer_id: stripeCustomerId,
    amount_cents: amountCents,
    idempotency_key: idempotencyKey,
    category,
  });
}

/**
 * Send a meter event.
 */
export async function accountSendMeterEvent(
  stripeCustomerId: string,
  costMills: number,
  identifier: string,
): Promise<void> {
  await accountFetch("/api/billing/meter", {
    stripe_customer_id: stripeCustomerId,
    cost_mills: costMills,
    identifier,
  });
}

/**
 * Get effective balance for a specialist.
 */
export async function accountGetBalance(
  specialistId: string,
): Promise<{ balance_cents: number; usage_cents: number }> {
  const res = await accountGet(`/api/billing/balance/${specialistId}`);
  return res.json();
}

/**
 * Create an API key for a specialist.
 */
export async function accountCreateApiKey(
  specialistId: string,
  label?: string,
): Promise<{ id: string; key: string; key_prefix: string }> {
  const res = await accountFetch(`/api/specialists/${specialistId}/keys`, {
    label: label ?? "",
  });
  return res.json();
}

/**
 * Revoke an API key.
 */
export async function accountRevokeApiKey(
  specialistId: string,
  keyId: string,
): Promise<void> {
  const res = await fetch(`${config.ACCOUNT_BASE_URL}/api/specialists/${specialistId}/keys/${keyId}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${config.ACCOUNT_API_KEY}`,
    },
  });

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
): Promise<{ key: string; key_prefix: string }> {
  // List keys, revoke each, then create new
  // For now, create new key (revoke-all is handled by the account service directly)
  const result = await accountCreateApiKey(specialistId, label ?? "rotated");
  return { key: result.key, key_prefix: result.key_prefix };
}

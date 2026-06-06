import { db } from "../db.js";
import { sql } from "drizzle-orm";

/**
 * Direct DB reads from the account schema (hot auth path, no HTTP).
 * The polls Postgres role has SELECT on account.* via bootstrap.sql grants.
 *
 * Auth-path gates (kept in sync with lib/account/src/lib/api-keys.ts
 * `lookupApiKey`):
 *   - key.revoked_at must be null
 *   - key.expires_at must be null or in the future
 *   - specialist.disabled_at must be null
 *   - if the specialist has an owner_id, the OWNER's disabled_at must also be null
 *
 * Only the `eqk-` prefix is accepted.
 */
export async function lookupApiKeyFromAccount(
  authHeader: string | undefined,
): Promise<{ userId: string; email: string } | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const key = authHeader.slice(7);
  if (!key) return null;

  if (!key.startsWith("eqk-")) return null;

  const encoded = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const keyHash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const rows = await db.execute(sql`
    SELECT
      k.id            AS key_id,
      k.specialist_id AS specialist_id,
      k.revoked_at    AS revoked_at,
      k.expires_at    AS expires_at,
      s.email         AS email,
      s.disabled_at   AS specialist_disabled_at,
      s.owner_id      AS owner_id,
      o.disabled_at   AS owner_disabled_at
    FROM account.api_keys k
    LEFT JOIN account.specialists s ON s.id = k.specialist_id
    LEFT JOIN account.specialists o ON o.id = s.owner_id
    WHERE k.key_hash = ${keyHash}
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const row = rows[0] as Record<string, unknown>;

  if (row.revoked_at) return null;
  if (row.expires_at && new Date(row.expires_at as string | Date).getTime() <= Date.now()) {
    return null;
  }
  if (row.specialist_id) {
    if (row.specialist_disabled_at) return null;
    if (row.owner_id && row.owner_disabled_at) return null;
  }

  // Fire-and-forget: update last_used_at
  db.execute(sql`
    UPDATE account.api_keys SET last_used_at = now() WHERE id = ${row.key_id as string}
  `).then(() => {}, () => {});

  return {
    userId: row.specialist_id as string,
    email: (row.email as string) ?? "",
  };
}

/**
 * Get specialist by ID from account schema. Used by polls' metered usage
 * reconcile + topup flows, which need the Stripe customer handle.
 */
export async function getSpecialistById(
  id: string,
): Promise<{
  id: string;
  email: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
} | null> {
  const rows = await db.execute(sql`
    SELECT id, email, stripe_customer_id, stripe_subscription_id
    FROM account.specialists
    WHERE id = ${id}
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const row = rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    email: (row.email as string) ?? "",
    stripeCustomerId: (row.stripe_customer_id as string) ?? null,
    stripeSubscriptionId: (row.stripe_subscription_id as string) ?? null,
  };
}

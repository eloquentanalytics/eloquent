import { db } from "../db.js";
import { sql } from "drizzle-orm";

/**
 * Direct DB reads from the account schema (hot auth path, no HTTP).
 * The polls Postgres role has SELECT on account.* via bootstrap.sql grants.
 */

/**
 * Look up a specialist by API key. Returns null if key is invalid or revoked.
 * Reads directly from account.api_keys + account.specialists.
 */
export async function lookupApiKeyFromAccount(
  authHeader: string | undefined,
): Promise<{ userId: string; email: string } | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const key = authHeader.slice(7);
  if (!key) return null;

  // Accept both eqk- and legacy ep_k_ prefixes
  if (!key.startsWith("eqk-") && !key.startsWith("ep_k_")) return null;

  // Hash the key using SHA-256
  const encoded = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const keyHash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  // Query account schema directly (cross-schema SELECT)
  const rows = await db.execute(sql`
    SELECT
      k.id AS key_id,
      k.specialist_id,
      k.revoked_at,
      s.email
    FROM account.api_keys k
    LEFT JOIN account.specialists s ON s.id = k.specialist_id
    WHERE k.key_hash = ${keyHash}
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const row = rows[0] as Record<string, unknown>;
  if (row.revoked_at) return null;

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
 * Get specialist by ID from account schema.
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
    email: row.email as string,
    stripeCustomerId: (row.stripe_customer_id as string) ?? null,
    stripeSubscriptionId: (row.stripe_subscription_id as string) ?? null,
  };
}

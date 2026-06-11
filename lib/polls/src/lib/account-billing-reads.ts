import { db } from "../db.js";
import { sql } from "drizzle-orm";

/**
 * Billing-related cross-schema reads from `account.*`.
 *
 * polls' Postgres role has SELECT on `account.*` via bootstrap.sql grants.
 * This is NOT an auth concern — the auth-path key lookup moved to the shared
 * `eloquentsurfaces/auth` KeyValidator at adoption (decision 0001). This
 * module carries the leftover billing read (`getSpecialistById`) verbatim
 * from the retired `account-reads.ts`; its full migration is part of the
 * 0002 polls migration (see lib/polls/spec/SPEC.md §2).
 */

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

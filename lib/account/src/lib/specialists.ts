import type postgres from "postgres";
import { createApiKey } from "./api-keys.js";

export interface Specialist {
  id: string;
  auth0UserId: string;
  email: string;
  role: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  walletAddress: string | null;
  createdAt: Date;
  updatedAt: Date;
}

function rowToSpecialist(row: Record<string, unknown>): Specialist {
  return {
    id: row.id as string,
    auth0UserId: row.auth0_user_id as string,
    email: row.email as string,
    role: row.role as string,
    stripeCustomerId: (row.stripe_customer_id as string) ?? null,
    stripeSubscriptionId: (row.stripe_subscription_id as string) ?? null,
    walletAddress: (row.wallet_address as string) ?? null,
    createdAt: row.created_at as Date,
    updatedAt: row.updated_at as Date,
  };
}

/**
 * Upsert a specialist by auth0_user_id. If already exists, update email.
 */
export async function upsertSpecialist(
  sql: postgres.Sql,
  { auth0UserId, email }: { auth0UserId: string; email: string },
): Promise<{ specialist: Specialist; isNew: boolean }> {
  const [existing] = await sql`
    SELECT * FROM specialists WHERE auth0_user_id = ${auth0UserId} LIMIT 1
  `;

  if (existing) {
    const [updated] = await sql`
      UPDATE specialists
      SET email = ${email}, updated_at = now()
      WHERE id = ${existing.id}
      RETURNING *
    `;
    return { specialist: rowToSpecialist(updated), isNew: false };
  }

  const [created] = await sql`
    INSERT INTO specialists (auth0_user_id, email)
    VALUES (${auth0UserId}, ${email})
    RETURNING *
  `;
  return { specialist: rowToSpecialist(created), isNew: true };
}

export async function getSpecialistById(
  sql: postgres.Sql,
  id: string,
): Promise<Specialist | null> {
  const [row] = await sql`SELECT * FROM specialists WHERE id = ${id} LIMIT 1`;
  return row ? rowToSpecialist(row) : null;
}

export async function getSpecialistByAuth0Id(
  sql: postgres.Sql,
  auth0UserId: string,
): Promise<Specialist | null> {
  const [row] = await sql`
    SELECT * FROM specialists WHERE auth0_user_id = ${auth0UserId} LIMIT 1
  `;
  return row ? rowToSpecialist(row) : null;
}

export async function getSpecialistByWallet(
  sql: postgres.Sql,
  address: string,
): Promise<Specialist | null> {
  const normalized = address.toLowerCase();
  const [row] = await sql`
    SELECT * FROM specialists WHERE wallet_address = ${normalized} LIMIT 1
  `;
  return row ? rowToSpecialist(row) : null;
}

/**
 * Create a wallet-only specialist with a synthetic auth0 ID and first API key.
 */
export async function createWalletSpecialist(
  sql: postgres.Sql,
  address: string,
): Promise<{ specialist: Specialist; apiKey: string }> {
  const normalized = address.toLowerCase();
  const syntheticAuth0Id = `wallet|${normalized}`;
  const walletEmail = `${normalized}@wallet.eloquentpoll.com`;

  const [created] = await sql`
    INSERT INTO specialists (auth0_user_id, email, wallet_address)
    VALUES (${syntheticAuth0Id}, ${walletEmail}, ${normalized})
    RETURNING *
  `;

  const keyResult = await createApiKey(sql, created.id as string, "default");

  return {
    specialist: rowToSpecialist(created),
    apiKey: keyResult.plaintextKey,
  };
}

/**
 * Provision a specialist with a synthetic auth0 ID (provisioned|label).
 * If already exists, just issue a new key.
 */
export async function provisionSpecialist(
  sql: postgres.Sql,
  { label, email }: { label: string; email: string },
): Promise<{ specialist: Specialist; apiKey: string; isNew: boolean }> {
  const syntheticAuth0Id = `provisioned|${label}`;

  const [existing] = await sql`
    SELECT * FROM specialists WHERE auth0_user_id = ${syntheticAuth0Id} LIMIT 1
  `;

  if (existing) {
    const keyResult = await createApiKey(sql, existing.id as string, label);
    return {
      specialist: rowToSpecialist(existing),
      apiKey: keyResult.plaintextKey,
      isNew: false,
    };
  }

  const [created] = await sql`
    INSERT INTO specialists (auth0_user_id, email)
    VALUES (${syntheticAuth0Id}, ${email})
    RETURNING *
  `;

  const keyResult = await createApiKey(sql, created.id as string, label);

  return {
    specialist: rowToSpecialist(created),
    apiKey: keyResult.plaintextKey,
    isNew: true,
  };
}

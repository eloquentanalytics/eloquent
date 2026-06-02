import { db, users } from "../db.js";
import { eq } from "drizzle-orm";
import { normalizeAddress } from "./siwe.js";
import { createApiKey } from "./api-keys.js";

/**
 * Ensure a user exists for the given wallet address. Creates one if needed.
 * Returns user info and whether this is a new user (with API key if new).
 */
export async function ensureWalletUser(address: string): Promise<{
  userId: string;
  email: string;
  isNewUser: boolean;
  apiKey?: string;
}> {
  const normalized = normalizeAddress(address);

  const [existing] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.walletAddress, normalized))
    .limit(1);

  if (existing) {
    return { userId: existing.id, email: existing.email, isNewUser: false };
  }

  // Create new wallet-only user
  const syntheticAuth0Id = `wallet|${normalized}`;
  const walletEmail = `${normalized.toLowerCase()}@wallet.eloquentpoll.com`;

  const [created] = await db
    .insert(users)
    .values({
      auth0UserId: syntheticAuth0Id,
      email: walletEmail,
      walletAddress: normalized,
    })
    .returning({ id: users.id, email: users.email });

  // Generate first API key for new wallet users
  const keyResult = await createApiKey(created.id, "default");

  return {
    userId: created.id,
    email: created.email,
    isNewUser: true,
    apiKey: keyResult.plaintextKey,
  };
}

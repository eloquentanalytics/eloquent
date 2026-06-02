import { nanoid } from "nanoid";
import { db, apiKeys, users } from "../db.js";
import { eq, and, isNull } from "drizzle-orm";

const API_KEY_PREFIX = "ep_k_";

/**
 * Hash an API key using SHA-256 via Web Crypto.
 */
async function hashKey(key: string): Promise<string> {
  const encoded = new TextEncoder().encode(key);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Generate a new API key for a user.
 * Returns the plaintext key (shown once) and the stored record.
 */
export async function createApiKey(
  userId: string,
  label = "default"
): Promise<{ plaintextKey: string; id: string; keyPrefix: string; label: string; createdAt: Date }> {
  const raw = `${API_KEY_PREFIX}${nanoid(32)}`;
  const keyHash = await hashKey(raw);
  const keyPrefix = raw.slice(0, 10);

  const [record] = await db
    .insert(apiKeys)
    .values({ userId, keyHash, keyPrefix, label })
    .returning({ id: apiKeys.id, keyPrefix: apiKeys.keyPrefix, label: apiKeys.label, createdAt: apiKeys.createdAt });

  return { plaintextKey: raw, ...record };
}

/**
 * Look up a user by API key. Returns null if key is invalid or revoked.
 * Updates lastUsedAt on successful lookup.
 */
export async function lookupApiKey(
  authHeader: string | undefined
): Promise<{ userId: string; email: string } | null> {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const key = authHeader.slice(7);
  if (!key) return null;

  // Try proper API key lookup first
  if (key.startsWith(API_KEY_PREFIX)) {
    const keyHash = await hashKey(key);
    const rows = await db
      .select({
        keyId: apiKeys.id,
        userId: apiKeys.userId,
        revokedAt: apiKeys.revokedAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .limit(1);

    if (rows.length === 0 || rows[0].revokedAt) return null;

    const row = rows[0];

    // Update lastUsedAt (fire-and-forget)
    db.update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, row.keyId))
      .then(() => {}, () => {});

    // Fetch user email
    const [user] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, row.userId))
      .limit(1);

    if (!user) return null;
    return { userId: row.userId, email: user.email };
  }

  // Only ep_k_ prefixed API keys are accepted
  return null;
}

/**
 * Revoke an API key by its ID. Only the owning user can revoke.
 */
export async function revokeApiKey(keyId: string, userId: string): Promise<boolean> {
  const result = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, keyId), eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));

  return (result as unknown as { rowCount: number }).rowCount > 0;
}

/**
 * Revoke all active API keys for a user. Returns count of revoked keys.
 */
export async function revokeAllApiKeys(userId: string): Promise<number> {
  const result = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)));

  return (result as unknown as { rowCount: number }).rowCount ?? 0;
}

/**
 * List all API keys for a user (excluding hash, including revoked).
 */
export async function listApiKeys(userId: string): Promise<
  Array<{
    id: string;
    keyPrefix: string;
    label: string;
    lastUsedAt: Date | null;
    revokedAt: Date | null;
    createdAt: Date;
  }>
> {
  return db
    .select({
      id: apiKeys.id,
      keyPrefix: apiKeys.keyPrefix,
      label: apiKeys.label,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.userId, userId));
}

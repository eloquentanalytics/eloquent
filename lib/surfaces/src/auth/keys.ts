/**
 * §2 Key crypto — canonical, lifted verbatim from
 * lib/account/src/lib/keys-crypto.ts.
 *
 * Pure functions, no DB. `node:crypto` (not WebCrypto): polls' Web-Crypto
 * variant produced identical output and is retired.
 */

import { createHash, randomBytes } from "node:crypto";

export const KEY_PREFIX = "eqk-";

/** Generate a new API key: "eqk-" + 32 random bytes as base64url. */
export function generateKey(): string {
  return KEY_PREFIX + randomBytes(32).toString("base64url");
}

/**
 * SHA-256 hex hash of the FULL token (prefix included), lowercase hex, no
 * salt.
 */
export function hashKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** True if token starts with "eqk-". */
export function hasKeyPrefix(token: string): boolean {
  return token.startsWith(KEY_PREFIX);
}

/** First 8 characters of a key, for display only. */
export function extractKeyPrefix(key: string): string {
  return key.slice(0, 8);
}

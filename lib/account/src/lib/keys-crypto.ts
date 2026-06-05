import { createHash, randomBytes } from "node:crypto";

const KEY_PREFIX = "eqk-";
const LEGACY_PREFIX = "ep_k_";

/** Generate a new API key: "eqk-" + 32 random bytes as base64url. */
export function generateKey(): string {
  return KEY_PREFIX + randomBytes(32).toString("base64url");
}

/** SHA-256 hex hash of a key token. */
export function hashKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** True if token starts with "eqk-" or legacy "ep_k_". */
export function hasKeyPrefix(token: string): boolean {
  return token.startsWith(KEY_PREFIX) || token.startsWith(LEGACY_PREFIX);
}

/** First 8 characters of a key, for display. */
export function extractKeyPrefix(key: string): string {
  return key.slice(0, 8);
}

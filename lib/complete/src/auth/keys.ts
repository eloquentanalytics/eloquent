import { createHash, randomBytes } from "node:crypto";
import type { KeyMetadata, KeyStore } from "./store.js";

const KEY_PREFIX = "eqk-";

export function generateKey(): string {
  return KEY_PREFIX + randomBytes(32).toString("base64url");
}

export function hashKey(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function hasKeyPrefix(token: string): boolean {
  return token.startsWith(KEY_PREFIX);
}

export interface IsValidKeyOptions {
  masterKey?: string;
  store?: KeyStore;
}

/**
 * Returns true if token is the master env key or a live, non-revoked issued key.
 * Malformed tokens (missing eqk- prefix) fail fast without Redis.
 */
export async function isValidKey(
  token: string,
  opts: IsValidKeyOptions,
): Promise<boolean> {
  if (!token) return false;

  if (opts.masterKey && token === opts.masterKey) {
    return true;
  }

  if (!hasKeyPrefix(token)) {
    return false;
  }

  if (!opts.store) {
    return false;
  }

  const hash = hashKey(token);
  const meta = await opts.store.getByHash(hash);
  return meta !== null && !meta.revoked;
}


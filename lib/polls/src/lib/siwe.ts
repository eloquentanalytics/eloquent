import { SiweMessage } from "siwe";
import { getAddress, isAddress } from "viem";
import { nanoid } from "nanoid";
import { eq, lt } from "drizzle-orm";
import { config } from "../config.js";
import { db, siweNonces } from "../db.js";

/**
 * Normalize an Ethereum address to EIP-55 checksum format.
 * Throws if the address is invalid.
 */
export function normalizeAddress(address: string): string {
  if (!isAddress(address)) {
    throw new Error(`Invalid Ethereum address: ${address}`);
  }
  return getAddress(address);
}

const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Create a SIWE challenge message for the given address.
 * Returns the message string and nonce.
 */
export async function createSiweChallenge(address: string): Promise<{ message: string; nonce: string }> {
  const normalized = normalizeAddress(address);
  const nonce = nanoid(16);
  const domain = config.SIWE_DOMAIN || new URL(config.APP_BASE_URL).host;
  const uri = config.APP_BASE_URL;

  const siweMessage = new SiweMessage({
    domain,
    address: normalized,
    statement: config.SIWE_STATEMENT || "Sign in to Eloquent Poll",
    uri,
    version: "1",
    chainId: 1,
    nonce,
    issuedAt: new Date().toISOString(),
  });

  const message = siweMessage.prepareMessage();

  await db.insert(siweNonces).values({
    nonce,
    expiresAt: new Date(Date.now() + NONCE_TTL_MS),
  });

  return { message, nonce };
}

/**
 * Verify a SIWE signature. Returns the verified address or null.
 * Consumes the nonce (single-use) via atomic DELETE.
 */
export async function verifySiweSignature(
  message: string,
  signature: string
): Promise<string | null> {
  try {
    const siweMessage = new SiweMessage(message);
    const expectedDomain = config.SIWE_DOMAIN || new URL(config.APP_BASE_URL).host;

    // Verify signature with domain and nonce binding
    const { data } = await siweMessage.verify({
      signature,
      domain: expectedDomain,
      nonce: siweMessage.nonce,
    });

    // Validate chain ID matches expected (Ethereum mainnet)
    if (data.chainId !== 1) {
      return null;
    }

    // Atomically consume the nonce: DELETE returns rows affected.
    // If 0 rows deleted, the nonce was already consumed or never existed.
    const deleted = await db
      .delete(siweNonces)
      .where(eq(siweNonces.nonce, data.nonce))
      .returning();

    if (deleted.length === 0) {
      return null;
    }

    // Check expiry (belt-and-suspenders — DB should enforce, but check anyway)
    if (deleted[0].expiresAt < new Date()) {
      return null;
    }

    return normalizeAddress(data.address);
  } catch {
    return null;
  }
}

/**
 * Clean up expired nonces. Call from cron or startup.
 */
export async function cleanExpiredNonces(): Promise<number> {
  const deleted = await db
    .delete(siweNonces)
    .where(lt(siweNonces.expiresAt, new Date()))
    .returning();
  return deleted.length;
}

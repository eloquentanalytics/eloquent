/**
 * SIWE (Sign-In With Ethereum, EIP-4361) crypto primitives + nonce store.
 *
 * SPEC §15. The helpers in this module are the Phase-B-prereq building
 * blocks: a sibling service that wants wallet-based auth calls these with
 * a `postgres.Sql | postgres.TransactionSql` handle and an explicit
 * `SiweOptions` bundle. The downstream `wallet_challenge` and
 * `wallet_verify` ToolHandlers (Phase B) compose these primitives with
 * `create_wallet_specialist` (§6.2) to resolve or provision the matching
 * specialist row.
 *
 * Design notes:
 *   - Config (`domain`, `appBaseUrl`, `statement`, `chainId`) is taken
 *     via an explicit options argument rather than read from a
 *     module-level config import. This keeps the helpers testable without
 *     monkey-patching env vars and lets sibling services supply their own
 *     domain/statement when embedding.
 *   - The DB handle accepts either a top-level `Sql` or a
 *     `TransactionSql`, matching the `SqlOrTx` type used elsewhere in
 *     `lib/account/src/lib/` (see `audit.ts`).
 *   - `verifySiweSignature` collapses every failure mode to `null` so
 *     callers cannot leak per-reason information to the wire (parallel to
 *     the §5.2 hot-path lookup rule).
 */

import { SiweMessage, generateNonce } from "siwe";
import { getAddress, isAddress } from "viem";
import type { SqlOrTx } from "./audit.js";

/** Wall-clock TTL for a challenge nonce row. */
const NONCE_TTL_MS = 5 * 60 * 1000; // 5 minutes (SPEC §15.1)

/** SPEC §15.2 — config knobs threaded through every helper that needs them. */
export interface SiweOptions {
  /** EIP-4361 `domain` — usually the host of `APP_BASE_URL`. */
  domain: string;
  /** Becomes the SIWE message's `uri`. */
  appBaseUrl: string;
  /** Human-readable one-liner shown in the wallet sign prompt. */
  statement?: string;
  /** Expected chain id the signature is bound to. Defaults to 1 (mainnet). */
  chainId?: number;
}

/**
 * Normalise an Ethereum address to its EIP-55 checksum form.
 *
 * Throws on any input that isn't a valid Ethereum address (wrong length,
 * missing `0x` prefix, non-hex characters). Successful normalisation is
 * idempotent — passing an already-checksummed address returns the same
 * string.
 */
export function normalizeAddress(address: string): string {
  if (!isAddress(address)) {
    throw new Error(`Invalid Ethereum address: ${address}`);
  }
  return getAddress(address);
}

/**
 * Mint a fresh SIWE challenge for the given address.
 *
 * Inserts a row into `siwe_nonces` with `expires_at = <now> + 5min` and
 * returns the prepared SIWE message string (the client signs THIS) plus
 * the nonce (the client echoes this back on verify).
 */
export async function createSiweChallenge(
  sql: SqlOrTx,
  address: string,
  opts: SiweOptions,
): Promise<{ message: string; nonce: string }> {
  // Validate + checksum FIRST so an invalid address never produces a row.
  const normalized = normalizeAddress(address);
  // Use siwe's own nonce generator — it guarantees the alphanumeric ABNF
  // shape required by EIP-4361's parser. `nanoid` would produce hyphens,
  // which are rejected by SiweMessage's parse path on re-entry.
  const nonce = generateNonce();
  const expiresAt = new Date(Date.now() + NONCE_TTL_MS);

  const siweMessage = new SiweMessage({
    domain: opts.domain,
    address: normalized,
    statement: opts.statement ?? "Sign in to Eloquent",
    uri: opts.appBaseUrl,
    version: "1",
    chainId: opts.chainId ?? 1,
    nonce,
    issuedAt: new Date().toISOString(),
  });

  const message = siweMessage.prepareMessage();

  await sql`
    INSERT INTO siwe_nonces (nonce, expires_at)
    VALUES (${nonce}, ${expiresAt})
  `;

  return { message, nonce };
}

/**
 * Verify a SIWE signature.
 *
 * Returns the checksummed signer address on success, or `null` on any
 * failure (malformed message, domain/nonce mismatch, signature failure,
 * chain id mismatch, missing/expired nonce row). Failures collapse to a
 * single rejection outcome — callers must not be able to distinguish
 * *why* a verification failed.
 *
 * Side effect on success: the matching `siwe_nonces` row is deleted
 * atomically (single-use nonce). On failure no DB write is guaranteed —
 * the implementation may or may not have hit the DELETE, depending on
 * which check failed.
 */
export async function verifySiweSignature(
  sql: SqlOrTx,
  message: string,
  signature: string,
  opts: SiweOptions,
): Promise<string | null> {
  try {
    const siweMessage = new SiweMessage(message);

    // Cryptographic verify. `siwe` recovers the signer from the signature
    // and asserts it matches the message's address. We pass the domain
    // and nonce we EXPECT so the library raises on mismatch instead of
    // accepting whatever the client claims.
    const { data } = await siweMessage.verify({
      signature,
      domain: opts.domain,
      nonce: siweMessage.nonce,
    });

    const expectedChainId = opts.chainId ?? 1;
    if (data.chainId !== expectedChainId) {
      return null;
    }

    // Atomically consume the nonce. If zero rows come back, the nonce was
    // never issued (or already consumed) — reject.
    const deleted = (await sql`
      DELETE FROM siwe_nonces
      WHERE nonce = ${data.nonce}
      RETURNING expires_at
    `) as { expires_at: Date }[];

    if (deleted.length === 0) {
      return null;
    }

    // Belt-and-suspenders: even if the row existed, reject if it expired.
    // (`siwe_nonces` rows aren't auto-deleted on expiry; the row may still
    // be sitting there past its TTL.)
    if (deleted[0].expires_at.getTime() < Date.now()) {
      return null;
    }

    return normalizeAddress(data.address);
  } catch {
    return null;
  }
}

/**
 * Periodic sweep for expired nonce rows. Idempotent; safe to call from
 * cron, on startup, or on a per-request schedule. Returns the number of
 * rows deleted.
 */
export async function cleanExpiredNonces(sql: SqlOrTx): Promise<number> {
  const deleted = (await sql`
    DELETE FROM siwe_nonces
    WHERE expires_at < now()
    RETURNING nonce
  `) as { nonce: string }[];
  return deleted.length;
}

/**
 * Unit tests for `lib/account/src/lib/siwe.ts` (SPEC §15).
 *
 * Coverage:
 *   - normalizeAddress: EIP-55 checksum, throws on bad input.
 *   - createSiweChallenge: inserts a nonce row with the right TTL and
 *     returns a SIWE-protocol message + nonce.
 *   - verifySiweSignature: happy path consumes the nonce via DELETE,
 *     returns the checksummed signer; rejects when the nonce was
 *     already consumed, when the row is expired, when the chain id
 *     doesn't match, and when the signature itself is invalid.
 *   - cleanExpiredNonces: returns the count of deleted rows.
 *
 * The `postgres.Sql` handle is replaced by a tagged-template stub that
 * records the SQL fragments it sees and returns canned rows. Real SIWE
 * signatures are generated against a deterministic test private key via
 * `viem/accounts.privateKeyToAccount(...).signMessage(...)`, so the
 * signature verification path exercises the real `siwe` library — no
 * mocking of the cryptography.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";
import { privateKeyToAccount } from "viem/accounts";
import { SiweMessage } from "siwe";
import {
  normalizeAddress,
  createSiweChallenge,
  verifySiweSignature,
  cleanExpiredNonces,
  type SiweOptions,
} from "../../src/lib/siwe.js";

// A deterministic test key. Address: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
// (the first Anvil/Hardhat default account — well-known, no real funds).
const TEST_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;

const STANDARD_OPTS: SiweOptions = {
  domain: "account.test.local",
  appBaseUrl: "https://account.test.local",
  statement: "Sign in to Eloquent",
  chainId: 1,
};

/**
 * A tagged-template stub mimicking the parts of `postgres.Sql` our SIWE
 * helpers exercise. Each call to the tag returns a Promise resolving to
 * whatever the test queued up next via `queue`. The SQL strings (joined
 * by their interpolations) and the parameters are recorded for assertion.
 */
interface FakeSql {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  calls: { sql: string; values: unknown[] }[];
  queue: unknown[];
}

function fakeSql(): FakeSql {
  const calls: { sql: string; values: unknown[] }[] = [];
  const queue: unknown[] = [];
  const tag = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ sql: strings.join("?"), values });
    const next = queue.length > 0 ? queue.shift() : [];
    return Promise.resolve(next);
  }) as FakeSql;
  tag.calls = calls;
  tag.queue = queue;
  return tag;
}

/** Build a real, signed SIWE message bound to our test wallet + opts. */
async function buildSignedMessage(params: {
  nonce: string;
  chainId?: number;
  domain?: string;
  uri?: string;
  issuedAt?: string;
}): Promise<{ message: string; signature: string; address: string }> {
  const account = privateKeyToAccount(TEST_PK);
  const m = new SiweMessage({
    domain: params.domain ?? STANDARD_OPTS.domain,
    address: account.address,
    statement: STANDARD_OPTS.statement,
    uri: params.uri ?? STANDARD_OPTS.appBaseUrl,
    version: "1",
    chainId: params.chainId ?? STANDARD_OPTS.chainId ?? 1,
    nonce: params.nonce,
    issuedAt: params.issuedAt ?? new Date().toISOString(),
  });
  const message = m.prepareMessage();
  const signature = await account.signMessage({ message });
  return { message, signature, address: account.address };
}

describe("siwe", () => {
  describe("normalizeAddress", () => {
    it("returns the EIP-55 checksum form when given a valid address (already checksummed)", () => {
      const checksummed = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
      expect(normalizeAddress(checksummed)).toBe(checksummed);
    });

    it("returns the checksummed form when given a lowercase address", () => {
      const lc = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
      const checksummed = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
      expect(normalizeAddress(lc)).toBe(checksummed);
    });

    it("throws for input missing the 0x prefix", () => {
      expect(() => normalizeAddress("f39fd6e51aad88f6f4ce6ab8827279cfffb92266")).toThrow();
    });

    it("throws for input of the wrong length", () => {
      expect(() => normalizeAddress("0xdeadbeef")).toThrow();
    });

    it("throws for input containing non-hex characters", () => {
      expect(() =>
        normalizeAddress("0xZZZZd6e51aad88f6f4ce6ab8827279cfffb92266"),
      ).toThrow();
    });
  });

  describe("createSiweChallenge", () => {
    let sql: FakeSql;
    beforeEach(() => {
      sql = fakeSql();
    });

    it("returns a SIWE message containing the checksummed address, domain, uri, chainId, and nonce", async () => {
      const lc = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
      const checksummed = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

      const { message, nonce } = await createSiweChallenge(
        sql as unknown as postgres.Sql,
        lc,
        STANDARD_OPTS,
      );

      expect(typeof nonce).toBe("string");
      expect(nonce.length).toBeGreaterThan(0);

      // Re-parse the SIWE message to assert structure rather than relying
      // on literal text matching (which would be brittle across siwe
      // versions).
      const parsed = new SiweMessage(message);
      expect(parsed.address).toBe(checksummed);
      expect(parsed.domain).toBe(STANDARD_OPTS.domain);
      expect(parsed.uri).toBe(STANDARD_OPTS.appBaseUrl);
      expect(parsed.statement).toBe(STANDARD_OPTS.statement);
      expect(parsed.chainId).toBe(STANDARD_OPTS.chainId);
      expect(parsed.nonce).toBe(nonce);
      expect(parsed.version).toBe("1");
      expect(parsed.issuedAt).toBeTruthy();
    });

    it("inserts the nonce into siwe_nonces with expires_at ~5 minutes in the future", async () => {
      const before = Date.now();
      const { nonce } = await createSiweChallenge(
        sql as unknown as postgres.Sql,
        "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
        STANDARD_OPTS,
      );
      const after = Date.now();

      // Exactly one SQL call — the INSERT.
      expect(sql.calls).toHaveLength(1);
      const call = sql.calls[0];
      expect(call.sql).toMatch(/insert\s+into\s+siwe_nonces/i);
      // First interpolated value is the nonce; second is the expires_at.
      expect(call.values[0]).toBe(nonce);
      const expiresAt = call.values[1];
      expect(expiresAt).toBeInstanceOf(Date);
      const expiresMs = (expiresAt as Date).getTime();
      const FIVE_MIN = 5 * 60 * 1000;
      // The TTL should be 5 minutes from "now". Allow a generous skew
      // window — the assertion fails only if the helper's TTL is wildly
      // off (e.g. seconds instead of minutes, or hours instead of minutes).
      expect(expiresMs).toBeGreaterThanOrEqual(before + FIVE_MIN - 1000);
      expect(expiresMs).toBeLessThanOrEqual(after + FIVE_MIN + 1000);
    });

    it("throws on an invalid address (does not insert)", async () => {
      await expect(
        createSiweChallenge(sql as unknown as postgres.Sql, "not-an-address", STANDARD_OPTS),
      ).rejects.toThrow();
      expect(sql.calls).toHaveLength(0);
    });
  });

  describe("verifySiweSignature", () => {
    let sql: FakeSql;
    beforeEach(() => {
      sql = fakeSql();
    });

    it("returns the checksummed signer address on a valid signature + active nonce", async () => {
      const nonce = "testnonceabc1234";
      const { message, signature, address } = await buildSignedMessage({ nonce });

      // The DELETE consumes the nonce — return one row with a future expiry.
      const future = new Date(Date.now() + 60_000);
      sql.queue.push([{ expires_at: future }]);

      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        message,
        signature,
        STANDARD_OPTS,
      );
      expect(out).toBe(address);
      // Exactly one SQL call: DELETE FROM siwe_nonces WHERE nonce = ${nonce} RETURNING expires_at
      expect(sql.calls).toHaveLength(1);
      expect(sql.calls[0].sql.toLowerCase()).toContain("delete");
      expect(sql.calls[0].sql.toLowerCase()).toContain("siwe_nonces");
      expect(sql.calls[0].sql.toLowerCase()).toContain("returning");
      expect(sql.calls[0].values[0]).toBe(nonce);
    });

    it("returns null when the DELETE returns zero rows (nonce already consumed or never issued)", async () => {
      const nonce = "testnonceconsumed";
      const { message, signature } = await buildSignedMessage({ nonce });
      sql.queue.push([]); // no rows deleted

      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        message,
        signature,
        STANDARD_OPTS,
      );
      expect(out).toBeNull();
    });

    it("returns null when the deleted row's expires_at is in the past", async () => {
      const nonce = "testnonceexpired";
      const { message, signature } = await buildSignedMessage({ nonce });
      sql.queue.push([{ expires_at: new Date(Date.now() - 60_000) }]);

      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        message,
        signature,
        STANDARD_OPTS,
      );
      expect(out).toBeNull();
    });

    it("returns null when the message's chainId does not match opts.chainId", async () => {
      const nonce = "testnoncechain12";
      // Build a message on a different chain (e.g. Sepolia = 11155111).
      const { message, signature } = await buildSignedMessage({
        nonce,
        chainId: 11155111,
      });
      sql.queue.push([{ expires_at: new Date(Date.now() + 60_000) }]);

      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        message,
        signature,
        STANDARD_OPTS, // expects chainId === 1
      );
      expect(out).toBeNull();
    });

    it("returns null when the signature is invalid (tampered)", async () => {
      const nonce = "testnoncebadsig0";
      const { message } = await buildSignedMessage({ nonce });
      // Flip a byte in the signature so the recovered signer no longer
      // matches the message's address — this is the cryptographic-failure
      // path. The DELETE may or may not run (depending on the order of
      // checks); either way the return must be null.
      const bogusSig = ("0x" + "11".repeat(65)) as `0x${string}`;
      sql.queue.push([{ expires_at: new Date(Date.now() + 60_000) }]);

      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        message,
        bogusSig,
        STANDARD_OPTS,
      );
      expect(out).toBeNull();
    });

    it("returns null when the SIWE message string is unparseable", async () => {
      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        "this is not a siwe message",
        "0x00",
        STANDARD_OPTS,
      );
      expect(out).toBeNull();
    });

    it("returns null when the message's domain does not match opts.domain", async () => {
      const nonce = "testnoncedomain0";
      const { message, signature } = await buildSignedMessage({
        nonce,
        domain: "evil.example.com",
      });
      sql.queue.push([{ expires_at: new Date(Date.now() + 60_000) }]);

      const out = await verifySiweSignature(
        sql as unknown as postgres.Sql,
        message,
        signature,
        STANDARD_OPTS,
      );
      expect(out).toBeNull();
    });
  });

  describe("cleanExpiredNonces", () => {
    it("issues a DELETE WHERE expires_at < now() and returns the number of rows deleted", async () => {
      const sql = fakeSql();
      // Simulate three deleted rows. The helper should count them.
      sql.queue.push([
        { nonce: "n1" },
        { nonce: "n2" },
        { nonce: "n3" },
      ]);

      const deleted = await cleanExpiredNonces(sql as unknown as postgres.Sql);
      expect(deleted).toBe(3);
      expect(sql.calls).toHaveLength(1);
      const sqlText = sql.calls[0].sql.toLowerCase();
      expect(sqlText).toContain("delete");
      expect(sqlText).toContain("siwe_nonces");
      expect(sqlText).toContain("expires_at");
    });

    it("returns 0 when no rows are deleted", async () => {
      const sql = fakeSql();
      sql.queue.push([]);
      const deleted = await cleanExpiredNonces(sql as unknown as postgres.Sql);
      expect(deleted).toBe(0);
    });
  });
});

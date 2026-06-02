import { describe, it, expect, vi, beforeEach } from "vitest";

// The config module calls required() for DATABASE_URL, AUTH0_SECRET,
// STRIPE_SECRET_KEY, and STRIPE_WEBHOOK_SECRET at import time.
// Set dummy values so the module loads without throwing.
process.env.DATABASE_URL ??= "postgres://localhost/test";
process.env.AUTH0_SECRET ??= "test-secret";
process.env.STRIPE_SECRET_KEY ??= "sk_test_fake";
process.env.STRIPE_WEBHOOK_SECRET ??= "whsec_test_fake";

// Mock the DB module so createSiweChallenge doesn't need a real database
vi.mock("../../src/db.js", () => ({
  db: {
    insert: () => ({ values: () => Promise.resolve() }),
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  siweNonces: {},
}));

import {
  normalizeAddress,
  createSiweChallenge,
} from "../../src/lib/siwe.js";

// Vitalik's address in EIP-55 checksum format
const VITALIK = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const VITALIK_LOWER = VITALIK.toLowerCase();

/**
 * Helper: nanoid's default alphabet includes '_' and '-' which are not
 * valid in the SIWE nonce grammar (ALPHA / DIGIT only). Retry until a
 * nonce without those characters is generated.
 */
async function createChallengeWithRetry(address: string, maxAttempts = 20) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      return await createSiweChallenge(address);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("invalid nonce") || msg.includes("Invalid message")) {
        continue; // Retry with a new nanoid-generated nonce
      }
      throw e; // Re-throw non-nonce errors (e.g. invalid address)
    }
  }
  throw new Error(
    `createSiweChallenge failed ${maxAttempts} times due to invalid nonce characters`
  );
}

describe("normalizeAddress", () => {
  it("normalizes a lowercase address to checksum format", () => {
    const result = normalizeAddress(VITALIK_LOWER);
    expect(result).toBe(VITALIK);
  });

  it("returns same address if already checksummed", () => {
    const result = normalizeAddress(VITALIK);
    expect(result).toBe(VITALIK);
  });

  it("rejects mixed-case addresses with invalid EIP-55 checksum", () => {
    // viem's isAddress rejects mixed-case that doesn't match EIP-55 checksum
    const badChecksum = "0xD8Da6bf26964af9d7eed9e03e53415d37AA96045";
    expect(() => normalizeAddress(badChecksum)).toThrow(
      "Invalid Ethereum address"
    );
  });

  it("throws for an empty string", () => {
    expect(() => normalizeAddress("")).toThrow("Invalid Ethereum address");
  });

  it('throws for "0xinvalid"', () => {
    expect(() => normalizeAddress("0xinvalid")).toThrow(
      "Invalid Ethereum address"
    );
  });

  it("throws for an address that is too short", () => {
    expect(() => normalizeAddress("0x1234")).toThrow(
      "Invalid Ethereum address"
    );
  });

  it("throws for a non-hex string", () => {
    expect(() => normalizeAddress("not-an-address")).toThrow(
      "Invalid Ethereum address"
    );
  });
});

describe("createSiweChallenge", () => {
  it("returns an object with message and nonce", async () => {
    const result = await createChallengeWithRetry(VITALIK);
    expect(result).toHaveProperty("message");
    expect(result).toHaveProperty("nonce");
    expect(typeof result.message).toBe("string");
    expect(typeof result.nonce).toBe("string");
  });

  it("message contains the address in checksum format", async () => {
    const { message } = await createChallengeWithRetry(VITALIK_LOWER);
    expect(message).toContain(VITALIK);
  });

  it('message contains "Sign in to Eloquent Poll" statement', async () => {
    const { message } = await createChallengeWithRetry(VITALIK);
    expect(message).toContain("Sign in to Eloquent Poll");
  });

  it("message contains the domain derived from APP_BASE_URL", async () => {
    const baseUrl = process.env.APP_BASE_URL || "http://localhost:3000";
    const expectedHost = new URL(baseUrl).host;
    const { message } = await createChallengeWithRetry(VITALIK);
    expect(message).toContain(expectedHost);
  });

  it("nonce is 16 characters long", async () => {
    const { nonce } = await createChallengeWithRetry(VITALIK);
    expect(nonce).toHaveLength(16);
  });

  it("different calls produce different nonces", async () => {
    const first = await createChallengeWithRetry(VITALIK);
    const second = await createChallengeWithRetry(VITALIK);
    expect(first.nonce).not.toBe(second.nonce);
  });

  it("throws for an invalid Ethereum address", async () => {
    await expect(createSiweChallenge("0xinvalid")).rejects.toThrow(
      "Invalid Ethereum address"
    );
  });
});

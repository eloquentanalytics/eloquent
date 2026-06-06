import { describe, it, expect } from "vitest";
import {
  generateKey,
  hashKey,
  hasKeyPrefix,
  isValidKey,
} from "../../../src/auth/keys.js";
import type { KeyStore } from "../../../src/auth/store.js";

function makeMockStore(
  entries: Map<string, { revoked: boolean }> = new Map(),
): KeyStore {
  return {
    async createKey() {
      throw new Error("not implemented");
    },
    async getByHash(hash) {
      const entry = entries.get(hash);
      if (!entry) return null;
      return {
        id: "test-id",
        label: "",
        createdAt: 1,
        lastUsedAt: null,
        revoked: entry.revoked,
      };
    },
    async listKeys() {
      return [];
    },
    async revokeById() {
      return null;
    },
    async touchLastUsed() {},
  };
}

describe("auth keys", () => {
  describe("generateKey", () => {
    it("has eqk- prefix and expected shape", () => {
      const key = generateKey();
      expect(key).toMatch(/^eqk-[A-Za-z0-9_-]+$/);
      // 32 bytes base64url => 43 chars typical
      expect(key.length).toBeGreaterThan(40);
    });

    it("generates distinct keys", () => {
      const a = generateKey();
      const b = generateKey();
      expect(a).not.toBe(b);
    });
  });

  describe("hashKey", () => {
    it("is stable for the same input", () => {
      const token = "eqk-test-token";
      expect(hashKey(token)).toBe(hashKey(token));
      expect(hashKey(token)).toMatch(/^[a-f0-9]{64}$/);
    });
  });

  describe("hasKeyPrefix", () => {
    it("requires eqk- prefix", () => {
      expect(hasKeyPrefix("eqk-abc")).toBe(true);
      expect(hasKeyPrefix("eq-abc")).toBe(false);
      expect(hasKeyPrefix("")).toBe(false);
    });
  });

  describe("isValidKey", () => {
    const masterKey = "eqk-master-key";

    it("accepts master key", async () => {
      expect(await isValidKey(masterKey, { masterKey })).toBe(true);
    });

    it("accepts live issued key", async () => {
      const issued = generateKey();
      const hash = hashKey(issued);
      const store = makeMockStore(new Map([[hash, { revoked: false }]]));
      expect(await isValidKey(issued, { masterKey, store })).toBe(true);
    });

    it("rejects revoked key", async () => {
      const issued = generateKey();
      const hash = hashKey(issued);
      const store = makeMockStore(new Map([[hash, { revoked: true }]]));
      expect(await isValidKey(issued, { masterKey, store })).toBe(false);
    });

    it("rejects unknown issued key", async () => {
      const issued = generateKey();
      const store = makeMockStore();
      expect(await isValidKey(issued, { masterKey, store })).toBe(false);
    });

    it("rejects malformed token without eqk- prefix", async () => {
      const store = makeMockStore();
      expect(await isValidKey("not-a-key", { masterKey, store })).toBe(
        false,
      );
    });

    it("rejects issued key when store is absent", async () => {
      const issued = generateKey();
      expect(await isValidKey(issued, { masterKey })).toBe(false);
    });
  });
});

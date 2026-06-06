/**
 * Unit tests for `lib/account/src/lib/keys-crypto.ts`.
 *
 * These are pure-function utilities (no DB / network / I/O), so the tests
 * cover happy paths, format invariants, determinism, and a couple of
 * boundary cases (empty input, prefix detection on the boundary).
 */

import { describe, it, expect } from "vitest";
import {
  generateKey,
  hashKey,
  hasKeyPrefix,
  extractKeyPrefix,
} from "../../src/lib/keys-crypto.js";

describe("keys-crypto", () => {
  describe("generateKey", () => {
    it("returns a string starting with the 'eqk-' prefix", () => {
      const key = generateKey();
      expect(key.startsWith("eqk-")).toBe(true);
    });

    it("encodes 32 random bytes as base64url (43 chars, no padding)", () => {
      const key = generateKey();
      // 32 bytes → 43 base64url chars (no padding); prefix is 4 chars.
      const body = key.slice("eqk-".length);
      expect(body).toHaveLength(43);
      // base64url charset: A-Z a-z 0-9 - _ (and no = padding).
      expect(body).toMatch(/^[A-Za-z0-9_-]+$/);
    });

    it("produces unique values across calls (overwhelmingly likely)", () => {
      const seen = new Set<string>();
      for (let i = 0; i < 32; i++) seen.add(generateKey());
      expect(seen.size).toBe(32);
    });

    it("the generated key passes hasKeyPrefix", () => {
      const key = generateKey();
      expect(hasKeyPrefix(key)).toBe(true);
    });
  });

  describe("hashKey", () => {
    it("returns a 64-character lowercase hex string (SHA-256 hex)", () => {
      const out = hashKey("hello");
      expect(out).toHaveLength(64);
      expect(out).toMatch(/^[0-9a-f]+$/);
    });

    it("is deterministic for fixed input", () => {
      // Known SHA-256 hex of the literal string "hello".
      const expected =
        "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
      expect(hashKey("hello")).toBe(expected);
    });

    it("hashes the empty string to the SHA-256 of empty input", () => {
      // Known SHA-256 hex of the empty string.
      const expected =
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
      expect(hashKey("")).toBe(expected);
    });

    it("produces a different hash for a different input", () => {
      expect(hashKey("a")).not.toBe(hashKey("b"));
    });
  });

  describe("hasKeyPrefix", () => {
    it("returns true for a string starting with 'eqk-'", () => {
      expect(hasKeyPrefix("eqk-anything")).toBe(true);
    });

    it("returns false for a string missing the prefix", () => {
      expect(hasKeyPrefix("sk-test-anything")).toBe(false);
      expect(hasKeyPrefix("eqk")).toBe(false); // missing the dash
      expect(hasKeyPrefix("")).toBe(false);
    });

    it("is case sensitive (prefix is lowercase)", () => {
      expect(hasKeyPrefix("EQK-anything")).toBe(false);
    });
  });

  describe("extractKeyPrefix", () => {
    it("returns the first 8 characters of the input", () => {
      expect(extractKeyPrefix("eqk-abcdefghij")).toBe("eqk-abcd");
    });

    it("returns the entire string if shorter than 8 characters", () => {
      expect(extractKeyPrefix("abc")).toBe("abc");
      expect(extractKeyPrefix("")).toBe("");
    });

    it("on a real generateKey() output returns 'eqk-' plus 4 base64url chars", () => {
      const prefix = extractKeyPrefix(generateKey());
      expect(prefix).toHaveLength(8);
      expect(prefix.startsWith("eqk-")).toBe(true);
      expect(prefix.slice(4)).toMatch(/^[A-Za-z0-9_-]{4}$/);
    });
  });
});

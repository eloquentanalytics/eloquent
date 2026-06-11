/**
 * Tests for §2 + §10 key-crypto contract.
 *
 * RED until lib/surfaces/src/auth/index.js (and src/auth/keys.js) land.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  KEY_PREFIX,
  extractKeyPrefix,
  generateKey,
  hasKeyPrefix,
  hashKey,
} from "../../src/auth/index.js";

// ---------------------------------------------------------------------------
// known-answer helper — computed inline with node:crypto so the vector
// is self-verifying independently of the implementation under test
// ---------------------------------------------------------------------------
function sha256Hex(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

describe("KEY_PREFIX", () => {
  it('equals "eqk-"', () => {
    expect(KEY_PREFIX).toBe("eqk-");
  });
});

describe("hashKey — §2 known-answer vectors", () => {
  it('hashKey("eqk-test") equals the SHA-256 hex of those exact bytes', () => {
    const expected = sha256Hex("eqk-test");
    expect(hashKey("eqk-test")).toBe(expected);
  });

  it("hashKey includes the prefix in the hash (prefix is part of the full token)", () => {
    // hash of "eqk-foo" must differ from hash of "foo"
    expect(hashKey("eqk-foo")).not.toBe(sha256Hex("foo"));
    expect(hashKey("eqk-foo")).toBe(sha256Hex("eqk-foo"));
  });

  it("returns lowercase hex", () => {
    const h = hashKey("eqk-test");
    expect(h).toBe(h.toLowerCase());
    expect(/^[0-9a-f]{64}$/.test(h)).toBe(true);
  });

  it("output is 64 hex chars (256 bits)", () => {
    expect(hashKey("eqk-anything").length).toBe(64);
  });
});

describe("hasKeyPrefix — §2 prefix guard", () => {
  it('returns true when token starts with "eqk-"', () => {
    expect(hasKeyPrefix("eqk-somekeydata")).toBe(true);
  });

  it("returns false for tokens without the prefix", () => {
    expect(hasKeyPrefix("sk-openai-key")).toBe(false);
    expect(hasKeyPrefix("")).toBe(false);
    expect(hasKeyPrefix("EQK-uppercase")).toBe(false);
  });

  it('returns true for the bare prefix "eqk-"', () => {
    expect(hasKeyPrefix("eqk-")).toBe(true);
  });
});

describe("extractKeyPrefix — §2 display prefix", () => {
  it("returns first 8 characters", () => {
    const key = "eqk-abcdefghij";
    expect(extractKeyPrefix(key)).toBe("eqk-abcd");
    expect(extractKeyPrefix(key).length).toBe(8);
  });

  it("display prefix includes the eqk- prefix in the 8 chars", () => {
    const prefix = extractKeyPrefix("eqk-xyz1234567");
    expect(prefix).toBe("eqk-xyz1");
  });
});

describe("generateKey — §2 format", () => {
  it('returns a string starting with "eqk-"', () => {
    const key = generateKey();
    expect(key.startsWith("eqk-")).toBe(true);
  });

  it("suffix is base64url (no +, /, =)", () => {
    const key = generateKey();
    const suffix = key.slice("eqk-".length);
    expect(/^[A-Za-z0-9_-]+$/.test(suffix)).toBe(true);
  });

  it("suffix is 43 chars (base64url of 32 bytes)", () => {
    const key = generateKey();
    const suffix = key.slice("eqk-".length);
    // 32 bytes base64url = 43 chars (no padding)
    expect(suffix.length).toBe(43);
  });

  it("generates unique keys on each call", () => {
    const a = generateKey();
    const b = generateKey();
    expect(a).not.toBe(b);
  });
});

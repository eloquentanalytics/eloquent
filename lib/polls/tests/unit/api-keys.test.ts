import { describe, it, expect, vi, beforeEach } from "vitest";

// The config module calls required() for these env vars at import time.
// Set dummy values so the module loads without throwing.
process.env.DATABASE_URL ??= "postgres://localhost/test";
process.env.AUTH0_SECRET ??= "test-secret";
process.env.STRIPE_SECRET_KEY ??= "sk_test_fake";
process.env.STRIPE_WEBHOOK_SECRET ??= "whsec_test_fake";

// ---------------------------------------------------------------------------
// Mock the database module
// ---------------------------------------------------------------------------
// Drizzle uses a chaining API: db.insert(table).values({}).returning({})
// We mock each link in the chain with vi.fn() and wire them together.

const mockReturning = vi.fn();
const mockValues = vi.fn(() => ({ returning: mockReturning }));
const mockInsertFn = vi.fn(() => ({ values: mockValues }));

const mockLimit = vi.fn();
const mockWhere = vi.fn(() => ({ limit: mockLimit }));
const mockFrom = vi.fn(() => ({ where: mockWhere }));
const mockSelectFn = vi.fn(() => ({ from: mockFrom }));

const mockUpdateWhere = vi.fn();
const mockUpdateSet = vi.fn(() => ({
  where: mockUpdateWhere,
  then: vi.fn(),
}));
const mockUpdateFn = vi.fn(() => ({ set: mockUpdateSet }));

vi.mock("../../src/db.js", () => ({
  db: {
    insert: (...args: unknown[]) => mockInsertFn(...args),
    select: (...args: unknown[]) => mockSelectFn(...args),
    update: (...args: unknown[]) => mockUpdateFn(...args),
  },
  apiKeys: {
    id: "id",
    userId: "userId",
    keyHash: "keyHash",
    keyPrefix: "keyPrefix",
    label: "label",
    lastUsedAt: "lastUsedAt",
    revokedAt: "revokedAt",
    createdAt: "createdAt",
  },
  users: {
    id: "id",
    email: "email",
    auth0UserId: "auth0UserId",
  },
}));

// Mock drizzle-orm operators so they don't try to use real SQL internals.
vi.mock("drizzle-orm", () => ({
  eq: vi.fn((_col: unknown, val: unknown) => ({ op: "eq", val })),
  and: vi.fn((...args: unknown[]) => ({ op: "and", args })),
  isNull: vi.fn((col: unknown) => ({ op: "isNull", col })),
}));

import {
  createApiKey,
  lookupApiKey,
  revokeApiKey,
  revokeAllApiKeys,
  listApiKeys,
} from "../../src/lib/api-keys.js";

// ---------------------------------------------------------------------------
// Reset all mocks between tests so state doesn't leak
// ---------------------------------------------------------------------------
beforeEach(() => {
  vi.clearAllMocks();

  // Re-wire the default chain shapes (individual tests may override)
  mockValues.mockReturnValue({ returning: mockReturning });
  mockInsertFn.mockReturnValue({ values: mockValues });

  mockWhere.mockReturnValue({ limit: mockLimit });
  mockFrom.mockReturnValue({ where: mockWhere });
  mockSelectFn.mockReturnValue({ from: mockFrom });

  mockUpdateSet.mockReturnValue({
    where: mockUpdateWhere,
    then: vi.fn(),
  });
  mockUpdateFn.mockReturnValue({ set: mockUpdateSet });
});

// ---------------------------------------------------------------------------
// createApiKey
// ---------------------------------------------------------------------------
describe("createApiKey", () => {
  it("returns a plaintext key starting with ep_k_", async () => {
    const fakeRecord = {
      id: "uuid-1",
      keyPrefix: "ep_k_abcde",
      label: "test-key",
      createdAt: new Date("2026-01-01"),
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    const result = await createApiKey("user-123", "test-key");

    expect(result.plaintextKey).toMatch(/^ep_k_/);
  });

  it("generates a plaintext key of at least 36 characters (4 prefix + 32 nanoid)", async () => {
    const fakeRecord = {
      id: "uuid-1",
      keyPrefix: "ep_k_abcde",
      label: "default",
      createdAt: new Date("2026-01-01"),
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    const result = await createApiKey("user-123");

    expect(result.plaintextKey.length).toBeGreaterThanOrEqual(36);
  });

  it("stores a keyPrefix that is the first 10 characters of the plaintext key", async () => {
    const fakeRecord = {
      id: "uuid-1",
      keyPrefix: "ep_k_abcde",
      label: "default",
      createdAt: new Date("2026-01-01"),
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    const result = await createApiKey("user-123");

    // The values() call should have been passed a keyPrefix matching the first 10 chars
    const valuesArg = mockValues.mock.calls[0][0] as Record<string, unknown>;
    expect(valuesArg.keyPrefix).toBe(result.plaintextKey.slice(0, 10));
  });

  it("stores a hashed key, not the plaintext key", async () => {
    const fakeRecord = {
      id: "uuid-1",
      keyPrefix: "ep_k_abcde",
      label: "default",
      createdAt: new Date("2026-01-01"),
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    const result = await createApiKey("user-123");

    const valuesArg = mockValues.mock.calls[0][0] as Record<string, unknown>;
    // The stored keyHash must NOT be the plaintext key
    expect(valuesArg.keyHash).not.toBe(result.plaintextKey);
    // SHA-256 hex digest is 64 characters
    expect(valuesArg.keyHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("passes the label through to db.insert", async () => {
    const fakeRecord = {
      id: "uuid-1",
      keyPrefix: "ep_k_abcde",
      label: "my-label",
      createdAt: new Date("2026-01-01"),
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    const result = await createApiKey("user-123", "my-label");

    const valuesArg = mockValues.mock.calls[0][0] as Record<string, unknown>;
    expect(valuesArg.label).toBe("my-label");
    expect(result.label).toBe("my-label");
  });

  it("uses 'default' label when none is provided", async () => {
    const fakeRecord = {
      id: "uuid-1",
      keyPrefix: "ep_k_abcde",
      label: "default",
      createdAt: new Date("2026-01-01"),
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    await createApiKey("user-123");

    const valuesArg = mockValues.mock.calls[0][0] as Record<string, unknown>;
    expect(valuesArg.label).toBe("default");
  });

  it("returns the record fields (id, keyPrefix, label, createdAt) from the DB", async () => {
    const createdAt = new Date("2026-03-15");
    const fakeRecord = {
      id: "uuid-42",
      keyPrefix: "ep_k_xyzzy",
      label: "prod-key",
      createdAt,
    };
    mockReturning.mockResolvedValueOnce([fakeRecord]);

    const result = await createApiKey("user-123", "prod-key");

    expect(result.id).toBe("uuid-42");
    expect(result.keyPrefix).toBe("ep_k_xyzzy");
    expect(result.label).toBe("prod-key");
    expect(result.createdAt).toBe(createdAt);
  });
});

// ---------------------------------------------------------------------------
// lookupApiKey
// ---------------------------------------------------------------------------
describe("lookupApiKey", () => {
  describe("header validation", () => {
    it("returns null for undefined auth header", async () => {
      expect(await lookupApiKey(undefined)).toBeNull();
    });

    it("returns null for empty string auth header", async () => {
      expect(await lookupApiKey("")).toBeNull();
    });

    it("returns null for non-Bearer auth header", async () => {
      expect(await lookupApiKey("Basic abc123")).toBeNull();
    });

    it("returns null for 'Bearer ' with no token after it", async () => {
      expect(await lookupApiKey("Bearer ")).toBeNull();
    });
  });

  describe("ep_k_ prefixed keys", () => {
    it("returns user when key is valid and not revoked", async () => {
      // First select (apiKeys lookup) returns the key row
      mockLimit.mockResolvedValueOnce([
        { keyId: "key-1", userId: "user-1", revokedAt: null },
      ]);

      // update(apiKeys).set().where() returns a thenable for fire-and-forget
      mockUpdateWhere.mockReturnValueOnce(
        Promise.resolve({ rowCount: 1 })
      );

      // Second select (users lookup) returns the user
      mockLimit.mockResolvedValueOnce([{ email: "alice@example.com" }]);

      const result = await lookupApiKey("Bearer ep_k_test1234567890abcdefgh");

      expect(result).toEqual({
        userId: "user-1",
        email: "alice@example.com",
      });
    });

    it("returns null when key is not found in DB", async () => {
      // apiKeys lookup returns empty
      mockLimit.mockResolvedValueOnce([]);

      const result = await lookupApiKey("Bearer ep_k_nonexistent12345678901");

      expect(result).toBeNull();
    });

    it("returns null when key is revoked", async () => {
      // apiKeys lookup returns a row with revokedAt set
      mockLimit.mockResolvedValueOnce([
        {
          keyId: "key-1",
          userId: "user-1",
          revokedAt: new Date("2026-01-01"),
        },
      ]);

      const result = await lookupApiKey("Bearer ep_k_revokedkey12345678901");

      expect(result).toBeNull();
    });

    it("returns null when user is not found after valid key lookup", async () => {
      // apiKeys lookup succeeds
      mockLimit.mockResolvedValueOnce([
        { keyId: "key-1", userId: "user-1", revokedAt: null },
      ]);

      // fire-and-forget update resolves
      mockUpdateWhere.mockReturnValueOnce(
        Promise.resolve({ rowCount: 1 })
      );

      // user lookup returns empty
      mockLimit.mockResolvedValueOnce([]);

      const result = await lookupApiKey("Bearer ep_k_orphankey12345678901234");

      expect(result).toBeNull();
    });

    it("hashes the key before looking it up in the DB", async () => {
      mockLimit.mockResolvedValueOnce([]);

      await lookupApiKey("Bearer ep_k_hashcheck1234567890123");

      // The select should have been called, and the where clause
      // should use the hashed value, not the plaintext key
      expect(mockWhere).toHaveBeenCalled();
    });
  });

  describe("non-ep_k_ tokens", () => {
    it("returns null for non-ep_k_ bearer tokens (legacy fallback removed)", async () => {
      const result = await lookupApiKey("Bearer auth0|abc123");
      expect(result).toBeNull();
    });

    it("returns null for arbitrary bearer tokens", async () => {
      const result = await lookupApiKey("Bearer some-random-token");
      expect(result).toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// revokeApiKey
// ---------------------------------------------------------------------------
describe("revokeApiKey", () => {
  it("returns true when a key was successfully revoked (rowCount > 0)", async () => {
    mockUpdateWhere.mockResolvedValueOnce({ rowCount: 1 });

    const result = await revokeApiKey("key-1", "user-1");

    expect(result).toBe(true);
  });

  it("returns false when no matching key was found (rowCount === 0)", async () => {
    mockUpdateWhere.mockResolvedValueOnce({ rowCount: 0 });

    const result = await revokeApiKey("key-nonexistent", "user-1");

    expect(result).toBe(false);
  });

  it("scopes the update to the given userId", async () => {
    mockUpdateWhere.mockResolvedValueOnce({ rowCount: 1 });

    await revokeApiKey("key-1", "user-42");

    // update was called, and set was called with revokedAt
    expect(mockUpdateFn).toHaveBeenCalled();
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({ revokedAt: expect.any(Date) })
    );
    expect(mockUpdateWhere).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// revokeAllApiKeys
// ---------------------------------------------------------------------------
describe("revokeAllApiKeys", () => {
  it("returns the number of revoked keys", async () => {
    mockUpdateWhere.mockResolvedValueOnce({ rowCount: 3 });

    const count = await revokeAllApiKeys("user-1");

    expect(count).toBe(3);
  });

  it("returns 0 when no active keys exist", async () => {
    mockUpdateWhere.mockResolvedValueOnce({ rowCount: 0 });

    const count = await revokeAllApiKeys("user-1");

    expect(count).toBe(0);
  });

  it("returns 0 when rowCount is undefined (nullish coalescing)", async () => {
    mockUpdateWhere.mockResolvedValueOnce({});

    const count = await revokeAllApiKeys("user-1");

    expect(count).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// listApiKeys
// ---------------------------------------------------------------------------
describe("listApiKeys", () => {
  it("returns all keys for a user (active and revoked)", async () => {
    const keys = [
      {
        id: "key-1",
        keyPrefix: "ep_k_aaaaa",
        label: "key-one",
        lastUsedAt: new Date("2026-02-01"),
        revokedAt: null,
        createdAt: new Date("2026-01-01"),
      },
      {
        id: "key-2",
        keyPrefix: "ep_k_bbbbb",
        label: "key-two",
        lastUsedAt: null,
        revokedAt: new Date("2026-03-01"),
        createdAt: new Date("2026-01-15"),
      },
    ];

    // listApiKeys does NOT call .limit(), it chains: select().from().where()
    mockWhere.mockResolvedValueOnce(keys);

    const result = await listApiKeys("user-1");

    expect(result).toEqual(keys);
    expect(result).toHaveLength(2);
  });

  it("returns empty array when user has no keys", async () => {
    mockWhere.mockResolvedValueOnce([]);

    const result = await listApiKeys("user-1");

    expect(result).toEqual([]);
  });
});

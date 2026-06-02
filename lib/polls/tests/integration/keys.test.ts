// Mock modules BEFORE imports (vi.mock is hoisted)
vi.mock("../../src/lib/auth.js", () => ({
  getAuthenticatedUser: vi.fn(),
  sealSession: vi.fn(),
  setSessionCookie: vi.fn(),
  getCookie: vi.fn(),
}));

vi.mock("../../src/lib/api-keys.js", () => ({
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  listApiKeys: vi.fn(),
  lookupApiKey: vi.fn(),
}));

import { describe, it, expect, vi, beforeEach } from "vitest";
import { app } from "../../src/app.js";
import { getAuthenticatedUser } from "../../src/lib/auth.js";
import {
  createApiKey,
  revokeApiKey,
  listApiKeys,
  lookupApiKey,
} from "../../src/lib/api-keys.js";

const mockGetUser = vi.mocked(getAuthenticatedUser);
const mockLookup = vi.mocked(lookupApiKey);
const mockCreateKey = vi.mocked(createApiKey);
const mockRevokeKey = vi.mocked(revokeApiKey);
const mockListKeys = vi.mocked(listApiKeys);

const MOCK_SESSION = {
  userId: "test-user-id",
  auth0UserId: "test|user",
  email: "test@test.com",
};

describe("API Keys CRUD routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: not authenticated via either strategy
    mockGetUser.mockResolvedValue(null);
    mockLookup.mockResolvedValue(null);
  });

  // ─── GET /api/keys ─────────────────────────────────────────────

  describe("GET /api/keys", () => {
    it("returns 401 when not authenticated", async () => {
      const res = await app.request("/api/keys");
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Authentication required");
    });

    it("returns 200 with array of keys when authenticated", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      const now = new Date();
      mockListKeys.mockResolvedValue([
        {
          id: "key-1",
          keyPrefix: "ep_k_abcd",
          label: "my-key",
          lastUsedAt: now,
          revokedAt: null,
          createdAt: now,
        },
        {
          id: "key-2",
          keyPrefix: "ep_k_efgh",
          label: "other-key",
          lastUsedAt: null,
          revokedAt: null,
          createdAt: now,
        },
      ]);

      const res = await app.request("/api/keys");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(2);
      expect(body[0].id).toBe("key-1");
      expect(body[1].id).toBe("key-2");
    });

    it("returns empty array when user has no keys", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      mockListKeys.mockResolvedValue([]);

      const res = await app.request("/api/keys");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual([]);
    });
  });

  // ─── POST /api/keys ────────────────────────────────────────────

  describe("POST /api/keys", () => {
    it("returns 401 when not authenticated", async () => {
      const res = await app.request("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "test" }),
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Authentication required");
    });

    it("returns 201 with key data including plaintext key", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      const now = new Date();
      mockCreateKey.mockResolvedValue({
        id: "new-key-id",
        plaintextKey: "ep_k_plaintext_secret_key_value_here",
        keyPrefix: "ep_k_plain",
        label: "my-api-key",
        createdAt: now,
      });

      const res = await app.request("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "my-api-key" }),
      });
      expect(res.status).toBe(201);

      const body = await res.json();
      expect(body.id).toBe("new-key-id");
      expect(body.key).toBe("ep_k_plaintext_secret_key_value_here");
      expect(body.key_prefix).toBe("ep_k_plain");
      expect(body.label).toBe("my-api-key");
      expect(body).toHaveProperty("created_at");
    });

    it('uses "default" label when none provided', async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      mockCreateKey.mockResolvedValue({
        id: "key-default",
        plaintextKey: "ep_k_default_key",
        keyPrefix: "ep_k_defa",
        label: "default",
        createdAt: new Date(),
      });

      await app.request("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      expect(mockCreateKey).toHaveBeenCalledWith("test-user-id", "default");
    });

    it("truncates label to 64 chars", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      const longLabel = "a".repeat(100);
      const truncated = "a".repeat(64);
      mockCreateKey.mockResolvedValue({
        id: "key-long",
        plaintextKey: "ep_k_long_key",
        keyPrefix: "ep_k_long",
        label: truncated,
        createdAt: new Date(),
      });

      await app.request("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: longLabel }),
      });

      expect(mockCreateKey).toHaveBeenCalledWith("test-user-id", truncated);
    });

    it("response includes warning about storing key", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      mockCreateKey.mockResolvedValue({
        id: "key-warn",
        plaintextKey: "ep_k_warn_key",
        keyPrefix: "ep_k_warn",
        label: "default",
        createdAt: new Date(),
      });

      const res = await app.request("/api/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await res.json();
      expect(body.warning).toBe("Store this key securely. It will not be shown again.");
    });
  });

  // ─── DELETE /api/keys/:id ──────────────────────────────────────

  describe("DELETE /api/keys/:id", () => {
    it("returns 401 when not authenticated", async () => {
      const res = await app.request("/api/keys/some-key-id", {
        method: "DELETE",
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Authentication required");
    });

    it("returns 200 with { revoked: true } on success", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      mockRevokeKey.mockResolvedValue(true);

      const res = await app.request("/api/keys/key-to-revoke", {
        method: "DELETE",
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({ revoked: true });
      expect(mockRevokeKey).toHaveBeenCalledWith("key-to-revoke", "test-user-id");
    });

    it("returns 404 when key not found or already revoked", async () => {
      mockGetUser.mockResolvedValue(MOCK_SESSION);
      mockRevokeKey.mockResolvedValue(false);

      const res = await app.request("/api/keys/nonexistent-key", {
        method: "DELETE",
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("Key not found or already revoked");
    });
  });
});

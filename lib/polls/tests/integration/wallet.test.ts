// Mock DB chain — defined at module scope so tests can control return values
const mockDbLimit = vi.fn();
const mockDbWhere = vi.fn(() => ({ limit: mockDbLimit }));
const mockDbFrom = vi.fn(() => ({ where: mockDbWhere }));
const mockDbSelect = vi.fn(() => ({ from: mockDbFrom }));

vi.mock("../../src/db.js", () => ({
  db: { select: (...args: unknown[]) => mockDbSelect(...args) },
  users: {
    id: "id",
    email: "email",
    auth0UserId: "auth0UserId",
    walletAddress: "walletAddress",
  },
  apiKeys: {},
}));

vi.mock("../../src/lib/siwe.js", () => ({
  createSiweChallenge: vi.fn(),
  verifySiweSignature: vi.fn(),
  normalizeAddress: vi.fn((addr: string) => addr),
}));

vi.mock("../../src/lib/wallet-user.js", () => ({
  ensureWalletUser: vi.fn(),
}));

vi.mock("../../src/lib/api-keys.js", () => ({
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  revokeAllApiKeys: vi.fn(),
  listApiKeys: vi.fn(),
  lookupApiKey: vi.fn(),
}));

vi.mock("../../src/lib/auth.js", () => ({
  sealSession: vi.fn().mockResolvedValue("sealed-session-token"),
  setSessionCookie: vi.fn(),
  getAuthenticatedUser: vi.fn(),
  getCookie: vi.fn(),
}));

// drizzle-orm's eq is used internally by the wallet routes — provide a passthrough mock
vi.mock("drizzle-orm", () => ({
  eq: vi.fn((a: unknown, b: unknown) => ({ _eq: [a, b] })),
}));

import { describe, it, expect, vi, beforeEach } from "vitest";
import { wallet } from "../../src/routes/wallet.js";
import {
  createSiweChallenge,
  verifySiweSignature,
  normalizeAddress,
} from "../../src/lib/siwe.js";
import { ensureWalletUser } from "../../src/lib/wallet-user.js";
import { createApiKey, revokeApiKey, revokeAllApiKeys } from "../../src/lib/api-keys.js";
import { sealSession, setSessionCookie } from "../../src/lib/auth.js";

const mockCreateSiweChallenge = vi.mocked(createSiweChallenge);
const mockVerifySiweSignature = vi.mocked(verifySiweSignature);
const mockNormalizeAddress = vi.mocked(normalizeAddress);
const mockEnsureWalletUser = vi.mocked(ensureWalletUser);
const mockCreateApiKey = vi.mocked(createApiKey);
const mockRevokeApiKey = vi.mocked(revokeApiKey);
const mockRevokeAllApiKeys = vi.mocked(revokeAllApiKeys);
const mockSealSession = vi.mocked(sealSession);
const mockSetSessionCookie = vi.mocked(setSessionCookie);

// ── Test constants ──────────────────────────────────────────────────────

const WALLET_ADDRESS = "0xABC1234567890DEF1234567890DEF1234567890A";

const MOCK_CHALLENGE = {
  message: "localhost wants you to sign in with your Ethereum account...",
  nonce: "test-nonce-123",
};

const MOCK_NEW_WALLET_USER = {
  userId: "550e8400-e29b-41d4-a716-446655440000",
  email: "0xabc1234567890def1234567890def1234567890a@wallet.eloquentpoll.com",
  isNewUser: true as const,
  apiKey: "ep_k_testkey123456",
};

const MOCK_EXISTING_WALLET_USER = {
  userId: "550e8400-e29b-41d4-a716-446655440000",
  email: "0xabc1234567890def1234567890def1234567890a@wallet.eloquentpoll.com",
  isNewUser: false as const,
};

const MOCK_NEW_KEY = {
  plaintextKey: "ep_k_rotated_new_key_abc",
  id: "key-uuid-new",
  keyPrefix: "ep_k_rotat",
  label: "rotated",
  createdAt: new Date("2026-01-01"),
};

// ── Helpers ─────────────────────────────────────────────────────────────

function getChallenge(address?: string) {
  const url = address
    ? `/api/wallet/challenge?address=${address}`
    : "/api/wallet/challenge";
  return wallet.request(url);
}

function postVerify(body: unknown) {
  return wallet.request("/api/wallet/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function postRevokeKey(body: unknown) {
  return wallet.request("/api/wallet/revoke-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function postRotateKey(body: unknown) {
  return wallet.request("/api/wallet/rotate-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ── Tests ───────────────────────────────────────────────────────────────

describe("Wallet routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default mock return values for the happy path
    mockCreateSiweChallenge.mockResolvedValue(MOCK_CHALLENGE);
    mockVerifySiweSignature.mockResolvedValue(WALLET_ADDRESS);
    mockNormalizeAddress.mockImplementation((addr: string) => addr);
    mockEnsureWalletUser.mockResolvedValue(MOCK_NEW_WALLET_USER);
    mockSealSession.mockResolvedValue("sealed-session-token");
  });

  // ─── GET /api/wallet/challenge ──────────────────────────────────────

  describe("GET /api/wallet/challenge", () => {
    it("returns 400 when address query param is missing", async () => {
      const res = await getChallenge();
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("address query parameter required");
    });

    it("returns 200 with message and nonce on valid address", async () => {
      const res = await getChallenge(WALLET_ADDRESS);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.message).toBe(MOCK_CHALLENGE.message);
      expect(body.nonce).toBe(MOCK_CHALLENGE.nonce);
      expect(mockCreateSiweChallenge).toHaveBeenCalledWith(WALLET_ADDRESS);
    });

    it("returns 400 when createSiweChallenge throws (invalid address)", async () => {
      mockCreateSiweChallenge.mockImplementation(() => {
        throw new Error("Invalid Ethereum address: 0xBAD");
      });

      const res = await getChallenge("0xBAD");
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("Invalid Ethereum address: 0xBAD");
    });
  });

  // ─── POST /api/wallet/verify ────────────────────────────────────────

  describe("POST /api/wallet/verify", () => {
    it("returns 400 when message is missing", async () => {
      const res = await postVerify({ signature: "0xsig" });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("message and signature required");
    });

    it("returns 400 when signature is missing", async () => {
      const res = await postVerify({ message: "siwe message" });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("message and signature required");
    });

    it("returns 401 when verifySiweSignature returns null (invalid/expired)", async () => {
      mockVerifySiweSignature.mockResolvedValue(null);

      const res = await postVerify({ message: "siwe message", signature: "0xbadsig" });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Invalid or expired signature");
    });

    it("returns 200 with user data for new wallet user (includes api_key)", async () => {
      // Mock the db select chain for auth0UserId lookup
      mockDbLimit.mockResolvedValueOnce([{ auth0UserId: "wallet|" + WALLET_ADDRESS }]);

      const res = await postVerify({ message: "siwe message", signature: "0xvalidsig" });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.address).toBe(WALLET_ADDRESS);
      expect(body.user_id).toBe(MOCK_NEW_WALLET_USER.userId);
      expect(body.is_new_user).toBe(true);
      expect(body.api_key).toBe(MOCK_NEW_WALLET_USER.apiKey);
      expect(body.api_key_warning).toBe(
        "Store this key securely. It will not be shown again.",
      );
    });

    it("returns 200 without api_key for existing wallet user", async () => {
      mockEnsureWalletUser.mockResolvedValue(MOCK_EXISTING_WALLET_USER);
      mockDbLimit.mockResolvedValueOnce([{ auth0UserId: "wallet|" + WALLET_ADDRESS }]);

      const res = await postVerify({ message: "siwe message", signature: "0xvalidsig" });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.is_new_user).toBe(false);
      expect(body).not.toHaveProperty("api_key");
      expect(body).not.toHaveProperty("api_key_warning");
    });

    it("sets session cookie on success", async () => {
      mockDbLimit.mockResolvedValueOnce([{ auth0UserId: "wallet|" + WALLET_ADDRESS }]);

      await postVerify({ message: "siwe message", signature: "0xvalidsig" });

      expect(mockSealSession).toHaveBeenCalledWith({
        userId: MOCK_NEW_WALLET_USER.userId,
        auth0UserId: "wallet|" + WALLET_ADDRESS,
        email: MOCK_NEW_WALLET_USER.email,
      });
      expect(mockSetSessionCookie).toHaveBeenCalled();
    });
  });

  // ─── POST /api/wallet/revoke-key ────────────────────────────────────

  describe("POST /api/wallet/revoke-key", () => {
    it("returns 400 when message, signature, or key_id is missing", async () => {
      // Missing key_id
      let res = await postRevokeKey({ message: "m", signature: "s" });
      expect(res.status).toBe(400);
      let body = await res.json();
      expect(body.error).toBe("message, signature, and key_id required");

      // Missing signature
      res = await postRevokeKey({ message: "m", key_id: "k" });
      expect(res.status).toBe(400);
      body = await res.json();
      expect(body.error).toBe("message, signature, and key_id required");

      // Missing message
      res = await postRevokeKey({ signature: "s", key_id: "k" });
      expect(res.status).toBe(400);
      body = await res.json();
      expect(body.error).toBe("message, signature, and key_id required");
    });

    it("returns 401 when SIWE signature is invalid", async () => {
      mockVerifySiweSignature.mockResolvedValue(null);

      const res = await postRevokeKey({
        message: "siwe message",
        signature: "0xbadsig",
        key_id: "key-uuid",
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Invalid or expired signature");
    });

    it("returns 404 when no account for wallet", async () => {
      mockDbLimit.mockResolvedValueOnce([]); // No user found

      const res = await postRevokeKey({
        message: "siwe message",
        signature: "0xvalidsig",
        key_id: "key-uuid",
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("No account found for this wallet");
    });

    it("returns 404 when key not found or already revoked", async () => {
      mockDbLimit.mockResolvedValueOnce([{ id: "user-uuid-1" }]); // User found
      mockRevokeApiKey.mockResolvedValue(false);

      const res = await postRevokeKey({
        message: "siwe message",
        signature: "0xvalidsig",
        key_id: "nonexistent-key",
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("Key not found or already revoked");
    });

    it("returns 200 with revoked: true on success", async () => {
      mockDbLimit.mockResolvedValueOnce([{ id: "user-uuid-1" }]); // User found
      mockRevokeApiKey.mockResolvedValue(true);

      const res = await postRevokeKey({
        message: "siwe message",
        signature: "0xvalidsig",
        key_id: "key-uuid-to-revoke",
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.revoked).toBe(true);
      expect(body.key_id).toBe("key-uuid-to-revoke");
      expect(mockRevokeApiKey).toHaveBeenCalledWith("key-uuid-to-revoke", "user-uuid-1");
    });
  });

  // ─── POST /api/wallet/rotate-key ────────────────────────────────────

  describe("POST /api/wallet/rotate-key", () => {
    it("returns 400 when message or signature is missing", async () => {
      let res = await postRotateKey({ message: "m" });
      expect(res.status).toBe(400);
      let body = await res.json();
      expect(body.error).toBe("message and signature required");

      res = await postRotateKey({ signature: "s" });
      expect(res.status).toBe(400);
      body = await res.json();
      expect(body.error).toBe("message and signature required");
    });

    it("returns 401 when SIWE signature is invalid", async () => {
      mockVerifySiweSignature.mockResolvedValue(null);

      const res = await postRotateKey({
        message: "siwe message",
        signature: "0xbadsig",
      });
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error).toBe("Invalid or expired signature");
    });

    it("returns 404 when no account for wallet", async () => {
      mockDbLimit.mockResolvedValueOnce([]); // No user found

      const res = await postRotateKey({
        message: "siwe message",
        signature: "0xvalidsig",
      });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("No account found for this wallet");
    });

    it("returns 200 with new key and revoked_count on success", async () => {
      mockDbLimit.mockResolvedValueOnce([{ id: "user-uuid-1" }]); // User found
      mockRevokeAllApiKeys.mockResolvedValue(3);
      mockCreateApiKey.mockResolvedValue(MOCK_NEW_KEY);

      const res = await postRotateKey({
        message: "siwe message",
        signature: "0xvalidsig",
      });
      expect(res.status).toBe(200);

      const body = await res.json();
      expect(body.revoked_count).toBe(3);
      expect(body.api_key).toBe(MOCK_NEW_KEY.plaintextKey);
      expect(body.key_id).toBe(MOCK_NEW_KEY.id);
      expect(body.key_prefix).toBe(MOCK_NEW_KEY.keyPrefix);
      expect(body.warning).toBe(
        "Store this key securely. It will not be shown again.",
      );
      expect(mockRevokeAllApiKeys).toHaveBeenCalledWith("user-uuid-1");
      expect(mockCreateApiKey).toHaveBeenCalledWith("user-uuid-1", "rotated");
    });
  });
});

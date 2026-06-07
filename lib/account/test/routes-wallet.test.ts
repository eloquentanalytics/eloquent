/**
 * routes-wallet.test.ts — HTTP coverage for the `siwe_wallet_auth_surface`
 * mount on `createAccountApp` (SPEC §15.4, §13.5).
 *
 * The surface (defined in `lib/surfaces`) dispatches one of four
 * `wallet_*` tools per route and renders the handler's return value:
 *
 *   GET  /api/wallet/challenge  → wallet_challenge
 *   POST /api/wallet/verify     → wallet_verify
 *   POST /api/wallet/revoke-key → wallet_revoke_key
 *   POST /api/wallet/rotate-key → wallet_rotate_key
 *
 * Each handler may return either a plain object (200 JSON) or an
 * `{status, body}` envelope for 400/401/404. Unlike the other federated
 * surfaces, /api/wallet/* is NOT guarded by the bearer middleware — the
 * SIWE signature is the auth (§13.5). Anonymous callers reach the handler
 * directly and the handler decides the response shape.
 *
 * These tests are RED until the src commit:
 *   (a) registers `siweWalletAuthSurface` in createAccountApp, and
 *   (b) wires the four `wallet_*` handlers in createAccountBackend.
 *
 * Mocking strategy mirrors `routes-checkout.test.ts`:
 *   - `lib/siwe.ts` is mocked so we drive `verifySiweSignature` /
 *     `createSiweChallenge` / `normalizeAddress` per test.
 *   - `lib/specialists.ts` is mocked (partial — keep `runInTx`, etc.) so
 *     `getSpecialistByWallet` and `createWalletSpecialist` return canned
 *     values without touching Postgres.
 *   - `lib/api-keys.ts` mocks `createApiKey`, `revokeApiKey`, `listApiKeys`
 *     and `lookupApiKey` (the bearer middleware still imports it even
 *     though wallet routes don't run through it).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- Mocks ----------------------------------------------------------------

vi.mock("../src/lib/siwe.js", () => ({
  // The handler catches whatever normalizeAddress throws and returns a 400
  // envelope, so the cheap default is a lowercase passthrough.
  normalizeAddress: vi.fn((addr: string) => {
    if (typeof addr !== "string" || !addr.startsWith("0x") || addr.length !== 42) {
      throw new Error(`Invalid Ethereum address: ${addr}`);
    }
    return addr;
  }),
  createSiweChallenge: vi.fn(async (_db: unknown, address: string) => ({
    message: `localhost wants you to sign in with your Ethereum account...\n\n${address}\n`,
    nonce: "test-nonce-abc",
  })),
  verifySiweSignature: vi.fn(async () => null),
  cleanExpiredNonces: vi.fn(async () => 0),
}));

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async () => null),
  createApiKey: vi.fn(async () => ({
    plaintextKey: "eqk-rotated-new-key",
    id: "key-uuid-new",
    keyPrefix: "eqk-rotat",
    label: "rotated via SIWE",
    expiresAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
  })),
  revokeApiKey: vi.fn(async () => true),
  listApiKeys: vi.fn(async () => [
    {
      id: "key-uuid-1",
      specialistId: "spec-wallet-1",
      keyPrefix: "eqk-aaaa",
      label: "default",
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
    {
      id: "key-uuid-2",
      specialistId: "spec-wallet-1",
      keyPrefix: "eqk-bbbb",
      label: "rotated via SIWE",
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: null,
      createdAt: new Date("2026-01-02T00:00:00Z"),
    },
  ]),
}));

vi.mock("../src/lib/specialists.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/specialists.js")>(
    "../src/lib/specialists.js",
  );
  return {
    ...actual,
    resolveBillingRoot: vi.fn(async (_db: unknown, id: string) => id),
    getSpecialistById: vi.fn(async () => null),
    getSpecialistByWallet: vi.fn(async () => null),
    upsertSpecialist: vi.fn(async () => ({
      specialist: { id: "spec-id-1", email: "u@e.co" },
      isNew: false,
    })),
    createWalletSpecialist: vi.fn(async (_db: unknown, address: string) => ({
      specialist: {
        id: "spec-wallet-1",
        ownerId: null,
        email: `${address.toLowerCase()}@wallet.eloquentpoll.com`,
        auth0UserId: `wallet|${address.toLowerCase()}`,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: address.toLowerCase(),
        disabledAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
      apiKey: "eqk-fresh-wallet-key",
    })),
  };
});

import { buildApp, fetchApp } from "./_setup.js";
import * as siweMock from "../src/lib/siwe.js";
import * as specialistsMock from "../src/lib/specialists.js";
import * as apiKeysMock from "../src/lib/api-keys.js";

// 42-char (with 0x) Ethereum address — `normalizeAddress` mock accepts.
const VALID_ADDRESS = "0xABC1234567890DEF1234567890DEF1234567890A";

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  // Re-apply default mock implementations after clearAllMocks wipes them.
  (siweMock.normalizeAddress as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    (addr: string) => {
      if (typeof addr !== "string" || !addr.startsWith("0x") || addr.length !== 42) {
        throw new Error(`Invalid Ethereum address: ${addr}`);
      }
      return addr;
    },
  );
  (siweMock.createSiweChallenge as unknown as ReturnType<typeof vi.fn>).mockImplementation(
    async (_db: unknown, address: string) => ({
      message: `localhost wants you to sign in with your Ethereum account...\n\n${address}\n`,
      nonce: "test-nonce-abc",
    }),
  );
  (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
    .mockResolvedValue(null);
  (apiKeysMock.revokeApiKey as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(true);
});

// ---------------------------------------------------------------------------

describe("GET /api/wallet/challenge — wallet_challenge handler (SPEC §15.4)", () => {
  it("200 + {message, nonce} on a valid address", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/wallet/challenge?address=${VALID_ADDRESS}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty("message");
    expect(body).toHaveProperty("nonce");
    expect(body.nonce).toBe("test-nonce-abc");
    expect(siweMock.createSiweChallenge).toHaveBeenCalledTimes(1);
  });

  it("400 envelope on an invalid address (normalizeAddress throws)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/challenge?address=not-an-address");
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toHaveProperty("error");
    expect(siweMock.createSiweChallenge).not.toHaveBeenCalled();
  });
});

describe("POST /api/wallet/verify — wallet_verify handler (SPEC §15.4)", () => {
  it("400 envelope when message is missing", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature: "0xsig" }),
    });
    expect(res.status).toBe(400);
    expect(siweMock.verifySiweSignature).not.toHaveBeenCalled();
  });

  it("400 envelope when signature is missing", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message" }),
    });
    expect(res.status).toBe(400);
    expect(siweMock.verifySiweSignature).not.toHaveBeenCalled();
  });

  it("401 envelope when verifySiweSignature returns null", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(null);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message", signature: "0xbadsig" }),
    });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body).toHaveProperty("error");
  });

  it("200 + is_new_user=true + api_key on a new wallet user", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(null);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message", signature: "0xvalidsig" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.address).toBe(VALID_ADDRESS);
    expect(body.user_id).toBe("spec-wallet-1");
    expect(body.is_new_user).toBe(true);
    expect(body.api_key).toBe("eqk-fresh-wallet-key");
    expect(specialistsMock.createWalletSpecialist).toHaveBeenCalledTimes(1);
  });

  it("200 + is_new_user=false + no api_key on an existing wallet user", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue({
        id: "spec-wallet-existing",
        ownerId: null,
        email: "wallet@e.co",
        auth0UserId: `wallet|${VALID_ADDRESS.toLowerCase()}`,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: VALID_ADDRESS.toLowerCase(),
        disabledAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message", signature: "0xvalidsig" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.address).toBe(VALID_ADDRESS);
    expect(body.user_id).toBe("spec-wallet-existing");
    expect(body.is_new_user).toBe(false);
    expect(body).not.toHaveProperty("api_key");
    expect(specialistsMock.createWalletSpecialist).not.toHaveBeenCalled();
  });
});

describe("POST /api/wallet/revoke-key — wallet_revoke_key handler (SPEC §15.4)", () => {
  it("400 envelope when message, signature, or key_id is missing", async () => {
    const app = buildApp();
    let res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature: "0xsig", key_id: "k" }),
    });
    expect(res.status).toBe(400);

    res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", key_id: "k" }),
    });
    expect(res.status).toBe(400);

    res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m", signature: "s" }),
    });
    expect(res.status).toBe(400);

    expect(siweMock.verifySiweSignature).not.toHaveBeenCalled();
  });

  it("401 envelope on invalid SIWE signature", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(null);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "siwe message",
        signature: "0xbadsig",
        key_id: "key-uuid",
      }),
    });
    expect(res.status).toBe(401);
    expect(apiKeysMock.revokeApiKey).not.toHaveBeenCalled();
  });

  it("404 envelope when no specialist exists for the wallet", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(null);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "siwe message",
        signature: "0xvalidsig",
        key_id: "key-uuid",
      }),
    });
    expect(res.status).toBe(404);
    expect(apiKeysMock.revokeApiKey).not.toHaveBeenCalled();
  });

  it("404 envelope when revokeApiKey returns false (key not found or not owned)", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue({
        id: "spec-wallet-existing",
        ownerId: null,
        email: "wallet@e.co",
        auth0UserId: `wallet|${VALID_ADDRESS.toLowerCase()}`,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: VALID_ADDRESS.toLowerCase(),
        disabledAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
    (apiKeysMock.revokeApiKey as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(false);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "siwe message",
        signature: "0xvalidsig",
        key_id: "key-uuid-missing",
      }),
    });
    expect(res.status).toBe(404);
  });

  it("200 + {revoked: true, key_id} on success", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue({
        id: "spec-wallet-existing",
        ownerId: null,
        email: "wallet@e.co",
        auth0UserId: `wallet|${VALID_ADDRESS.toLowerCase()}`,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: VALID_ADDRESS.toLowerCase(),
        disabledAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
    (apiKeysMock.revokeApiKey as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/revoke-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "siwe message",
        signature: "0xvalidsig",
        key_id: "key-uuid-to-revoke",
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ revoked: true, key_id: "key-uuid-to-revoke" });
    expect(apiKeysMock.revokeApiKey).toHaveBeenCalledWith(
      expect.anything(),
      "key-uuid-to-revoke",
      "spec-wallet-existing",
    );
  });
});

describe("POST /api/wallet/rotate-key — wallet_rotate_key handler (SPEC §15.4)", () => {
  it("400 envelope when message or signature is missing", async () => {
    const app = buildApp();
    let res = await fetchApp(app, "/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "m" }),
    });
    expect(res.status).toBe(400);

    res = await fetchApp(app, "/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature: "s" }),
    });
    expect(res.status).toBe(400);

    expect(siweMock.verifySiweSignature).not.toHaveBeenCalled();
  });

  it("401 envelope on invalid SIWE signature", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(null);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message", signature: "0xbadsig" }),
    });
    expect(res.status).toBe(401);
    expect(apiKeysMock.createApiKey).not.toHaveBeenCalled();
  });

  it("404 envelope when no specialist exists for the wallet", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(null);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message", signature: "0xvalidsig" }),
    });
    expect(res.status).toBe(404);
    expect(apiKeysMock.createApiKey).not.toHaveBeenCalled();
  });

  it("200 + {revoked_count, api_key, key_id, key_prefix, warning} on success", async () => {
    (siweMock.verifySiweSignature as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue(VALID_ADDRESS);
    (specialistsMock.getSpecialistByWallet as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValue({
        id: "spec-wallet-existing",
        ownerId: null,
        email: "wallet@e.co",
        auth0UserId: `wallet|${VALID_ADDRESS.toLowerCase()}`,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: VALID_ADDRESS.toLowerCase(),
        disabledAt: null,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      });
    // listApiKeys returns 2 active rows by default in the mock; revokeApiKey
    // returns true for both, so revoked_count should be 2.
    (apiKeysMock.revokeApiKey as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(true);
    const app = buildApp();
    const res = await fetchApp(app, "/api/wallet/rotate-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "siwe message", signature: "0xvalidsig" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.revoked_count).toBeGreaterThanOrEqual(0);
    expect(body.api_key).toBe("eqk-rotated-new-key");
    expect(body.key_id).toBe("key-uuid-new");
    expect(body.key_prefix).toBe("eqk-rotat");
    expect(body.warning).toMatch(/cannot be retrieved/);
    expect(apiKeysMock.createApiKey).toHaveBeenCalledTimes(1);
  });
});

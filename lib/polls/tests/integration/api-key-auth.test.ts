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
import { lookupApiKey, listApiKeys } from "../../src/lib/api-keys.js";

const mockGetUser = vi.mocked(getAuthenticatedUser);
const mockLookup = vi.mocked(lookupApiKey);
const mockListKeys = vi.mocked(listApiKeys);

const SESSION_USER = {
  userId: "session-user-id",
  auth0UserId: "auth0|session-user",
  email: "session@test.com",
};

const API_KEY_USER = {
  userId: "api-user-id",
  email: "api@test.com",
};

describe("Dual-strategy auth middleware", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: both strategies fail
    mockGetUser.mockResolvedValue(null);
    mockLookup.mockResolvedValue(null);
    mockListKeys.mockResolvedValue([]);
  });

  it("session cookie auth works", async () => {
    mockGetUser.mockResolvedValue(SESSION_USER);

    const res = await app.request("/api/keys");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
    // listApiKeys should have been called with the session user's ID
    expect(mockListKeys).toHaveBeenCalledWith("session-user-id");
  });

  it("Bearer API key auth works when no session", async () => {
    mockGetUser.mockResolvedValue(null);
    mockLookup.mockResolvedValue(API_KEY_USER);

    const res = await app.request("/api/keys", {
      headers: { Authorization: "Bearer ep_k_testapikey123456" },
    });
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(Array.isArray(body)).toBe(true);
    // listApiKeys should have been called with the API key user's ID
    expect(mockListKeys).toHaveBeenCalledWith("api-user-id");
  });

  it("returns 401 when both strategies fail", async () => {
    mockGetUser.mockResolvedValue(null);
    mockLookup.mockResolvedValue(null);

    const res = await app.request("/api/keys");
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.error).toBe("Authentication required");
    expect(mockListKeys).not.toHaveBeenCalled();
  });

  it("session cookie takes priority over Bearer token", async () => {
    // Both strategies would succeed
    mockGetUser.mockResolvedValue(SESSION_USER);
    mockLookup.mockResolvedValue(API_KEY_USER);

    const res = await app.request("/api/keys", {
      headers: { Authorization: "Bearer ep_k_testapikey123456" },
    });
    expect(res.status).toBe(200);

    // Session user wins: listApiKeys should be called with the session user's ID
    expect(mockListKeys).toHaveBeenCalledWith("session-user-id");
    // lookupApiKey should NOT have been called because session auth succeeded first
    // Note: the middleware passes the Authorization header to lookupApiKey regardless,
    // but since getAuthenticatedUser returned a user, it short-circuits before calling lookupApiKey
    expect(mockLookup).not.toHaveBeenCalled();
  });
});

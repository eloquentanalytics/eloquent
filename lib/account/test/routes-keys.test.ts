/**
 * routes-keys.test.ts — HTTP coverage for SPEC §6.3 (`/api/specialists/:id/keys`
 * and `/api/keys`).
 *
 * The lib boundary (`lib/api-keys.js`) is fully mocked so no real DB or
 * crypto work happens; the focus is on:
 *   - the bearer middleware refusing unauthenticated callers,
 *   - the `requireOwner` middleware enforcing ownership on the
 *     specialist-scoped key routes,
 *   - the routes calling through to the right lib function and shaping the
 *     201 / 200 / 404 response per spec.
 *
 * `requireOwner` is the production middleware (not stubbed) — we drive the
 * authorization branches by tweaking the bearer mock's `specialistId` and
 * letting the fake db respond with a matching owner_id row.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";

// ---- Mocks ----------------------------------------------------------------
//
// `lookupApiKey` is the bearer hot path. Tokens of the form `eqk-valid-<id>`
// authenticate as that specialist; `eqk-valid-xxx` is the default fixture
// (specialist `spec-id-1`).

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) => {
    if (typeof token !== "string" || !token.startsWith("eqk-valid-")) return null;
    // `eqk-valid-other` authenticates as a different specialist for the
    // cross-account tests; everything else collapses to spec-id-1.
    const tail = token.slice("eqk-valid-".length);
    const specialistId = tail === "other" ? "spec-id-other" : "spec-id-1";
    return { specialistId, email: `${specialistId}@e.co` };
  }),
  createApiKey: vi.fn(async (_db, specialistId: string, label: string, expiresInSeconds?: number) => ({
    plaintextKey: "eqk-new-plaintext-secret-xxxxxxxx",
    id: "key-new-1",
    keyPrefix: "eqk-new-",
    label,
    expiresAt: expiresInSeconds ? new Date(Date.now() + expiresInSeconds * 1000) : null,
    createdAt: new Date("2026-01-02T00:00:00Z"),
    _specialistId: specialistId,
  })),
  listApiKeys: vi.fn(async (_db, specialistId: string) => [
    {
      id: "key-1",
      specialistId,
      keyPrefix: "eqk-abcd",
      label: "first",
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
  ]),
  revokeApiKey: vi.fn(async (_db, _keyId: string, _specialistId?: string) => true),
  createServiceKey: vi.fn(async (_db, label: string, expiresInSeconds?: number) => ({
    plaintextKey: "eqk-svc-plaintext-secret-xxxxxxx",
    id: "key-svc-1",
    keyPrefix: "eqk-svc-",
    label,
    expiresAt: expiresInSeconds ? new Date(Date.now() + expiresInSeconds * 1000) : null,
    createdAt: new Date("2026-01-03T00:00:00Z"),
  })),
  listServiceKeys: vi.fn(async (_db) => [
    {
      id: "key-svc-1",
      specialistId: null,
      keyPrefix: "eqk-svc-",
      label: "svc",
      lastUsedAt: null,
      revokedAt: null,
      expiresAt: null,
      createdAt: new Date("2026-01-03T00:00:00Z"),
    },
  ]),
}));

// upsertSpecialist is referenced by the OAuth callback; not used here but the
// module is imported transitively by app.ts, so the stub avoids any real
// import chain landing.
vi.mock("../src/lib/specialists.js", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/specialists.js")>(
    "../src/lib/specialists.js",
  );
  return {
    ...actual,
    upsertSpecialist: vi.fn(async () => ({
      specialist: { id: "spec-id-1", email: "u@e.co" },
      isNew: false,
    })),
  };
});

import { buildApp, fetchApp, buildGatedApp, internalAuthHeader, TEST_APP_BASE } from "./_setup.js";
import * as apiKeysMock from "../src/lib/api-keys.js";

const VALID_BEARER = "eqk-valid-xxx";

/**
 * Build a fake `db` whose `requireOwner` lookup
 * (`SELECT owner_id FROM specialists WHERE id = ...`) returns the supplied
 * row. Used to exercise the cross-account / owner-of-agent branches without
 * a real DB.
 */
function dbWithOwnerRow(row: { owner_id: string | null } | null): postgres.Sql {
  const fn = vi.fn(async () => (row ? [row] : []));
  return fn as unknown as postgres.Sql;
}

describe("POST /api/specialists/:id/keys (SPEC §6.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "tester" }),
    });
    expect(res.status).toBe(401);
  });

  it("201 + plaintext key + warning on the self-target happy path", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: "console" }),
    });
    expect(res.status).toBe(201);
    const body = await res.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      id: "key-new-1",
      key: "eqk-new-plaintext-secret-xxxxxxxx",
      key_prefix: "eqk-new-",
      label: "console",
      expires_at: null,
      warning: "Store this key securely. It will not be shown again.",
    });
    expect(apiKeysMock.createApiKey).toHaveBeenCalledTimes(1);
  });

  it("201 when an owner targets one of their own agents (requireOwner passes via owner_id match)", async () => {
    // Caller is spec-id-1; target agent agent-1 reports owner_id = spec-id-1.
    const db = dbWithOwnerRow({ owner_id: "spec-id-1" });
    const app = buildApp({ db });
    const res = await fetchApp(app, "/api/specialists/agent-1/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: "agent-key" }),
    });
    expect(res.status).toBe(201);
    expect(apiKeysMock.createApiKey).toHaveBeenCalledTimes(1);
    // The route forwarded the URL :id (agent-1), not the caller's id, to the lib.
    const [, specialistArg, labelArg] = (apiKeysMock.createApiKey as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(specialistArg).toBe("agent-1");
    expect(labelArg).toBe("agent-key");
  });

  it("403 when the target belongs to a different account (cross-account)", async () => {
    // Caller is spec-id-1; target agent-2 belongs to spec-id-other.
    const db = dbWithOwnerRow({ owner_id: "spec-id-other" });
    const app = buildApp({ db });
    const res = await fetchApp(app, "/api/specialists/agent-2/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
    expect(apiKeysMock.createApiKey).not.toHaveBeenCalled();
  });

  it("400 when expires_in_seconds is below the SPEC minimum of 10", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_in_seconds: 5 }),
    });
    expect(res.status).toBe(400);
    expect(apiKeysMock.createApiKey).not.toHaveBeenCalled();
  });
});

describe("GET /api/specialists/:id/keys (SPEC §6.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys");
    expect(res.status).toBe(401);
  });

  it("200 + array of records on the self-target happy path", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Array<Record<string, unknown>>;
    expect(Array.isArray(body)).toBe(true);
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({
      id: "key-1",
      keyPrefix: "eqk-abcd",
      label: "first",
      // The plaintext is NEVER returned here per §6.3.
    });
    expect("key" in body[0]).toBe(false);
    expect("plaintext" in body[0]).toBe(false);
    expect(apiKeysMock.listApiKeys).toHaveBeenCalledWith(expect.anything(), "spec-id-1");
  });

  it("403 when listing keys for a specialist the caller does not own", async () => {
    const db = dbWithOwnerRow({ owner_id: "spec-id-other" });
    const app = buildApp({ db });
    const res = await fetchApp(app, "/api/specialists/other-agent/keys", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(403);
    expect(apiKeysMock.listApiKeys).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/specialists/:id/keys/:keyId (SPEC §6.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys/key-1", {
      method: "DELETE",
    });
    expect(res.status).toBe(401);
  });

  it("200 {revoked:true} on the happy path", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys/key-1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ revoked: true });
    expect(apiKeysMock.revokeApiKey).toHaveBeenCalledTimes(1);
  });

  it("404 when revokeApiKey reports the key was not found or already revoked", async () => {
    (apiKeysMock.revokeApiKey as unknown as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(false);
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/spec-id-1/keys/key-1", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Key not found or already revoked" });
  });

  it("403 when DELETE targets a cross-account specialist (requireOwner refuses)", async () => {
    const db = dbWithOwnerRow({ owner_id: "spec-id-other" });
    const app = buildApp({ db });
    const res = await fetchApp(app, "/api/specialists/other-agent/keys/key-x", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(403);
    expect(apiKeysMock.revokeApiKey).not.toHaveBeenCalled();
  });
});

describe("POST /api/keys (SPEC §6.3 service key, now internal-gated per §16.2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "svc" }),
    });
    expect(res.status).toBe(401);
  });

  it("503 (internal gate not configured) on the happy path — gate is enforced before the route", async () => {
    // buildApp() has internalIpAllowlist="" → gate returns 503. The route
    // body is never reached. This is the expected behavior after §16.2 gating.
    // The full happy-path is covered by the security-hardening integration test
    // that builds a gated app and drives the gate correctly.
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ label: "svc" }),
    });
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/internal gate not configured/i);
  });

  it("503 (internal gate) even when expires_in_seconds validation would otherwise fail", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${VALID_BEARER}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ expires_in_seconds: 5 }),
    });
    // Gate fires before route body validates expires_in_seconds.
    expect(res.status).toBe(503);
    expect(apiKeysMock.createServiceKey).not.toHaveBeenCalled();
  });
});

describe("POST /api/keys (SPEC §6.3 behavioral coverage through satisfied §16.2 gate)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("201 + service-key shape; createServiceKey called once; createApiKey NOT called", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ label: "svc" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/keys`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/keys", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(201);
    const json = await res.json() as Record<string, unknown>;
    expect(json).toMatchObject({
      id: "key-svc-1",
      key: "eqk-svc-plaintext-secret-xxxxxxx",
      key_prefix: "eqk-svc-",
      label: "svc",
      expires_at: null,
      warning: "Store this key securely. It will not be shown again.",
    });
    expect(apiKeysMock.createServiceKey).toHaveBeenCalledTimes(1);
    expect(apiKeysMock.createApiKey).not.toHaveBeenCalled();
  });

  it("400 when expires_in_seconds is below the SPEC minimum of 10 (validation fires behind gate)", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ expires_in_seconds: 5 });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/keys`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/keys", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(400);
    expect(apiKeysMock.createServiceKey).not.toHaveBeenCalled();
  });
});

describe("GET /api/keys (SPEC §6.3 list service keys)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("401 when no Authorization header is present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys");
    expect(res.status).toBe(401);
  });

  it("200 + array of service-key records on the happy path", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/keys", {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as Array<Record<string, unknown>>;
    expect(Array.isArray(body)).toBe(true);
    expect(body[0]).toMatchObject({
      id: "key-svc-1",
      specialistId: null,
      keyPrefix: "eqk-svc-",
    });
    expect(apiKeysMock.listServiceKeys).toHaveBeenCalledTimes(1);
  });
});

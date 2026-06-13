/**
 * routes-specialists.test.ts — HTTP-level tests for SPEC §6.2.
 *
 * Exercises the specialists routes mounted by `createAccountApp`, against
 * mocked `lib/specialists.js`, `lib/api-keys.js`, `lib/audit.js`, and
 * `lib/billing.js` — so the tests stay focused on routing, gating, body
 * validation, and the JSON shape contract from SPEC §6.2.
 *
 * Scope:
 *   - POST /api/specialists                  (public auth, upsert)
 *   - POST /api/specialists/wallet           (public auth, wallet specialist)
 *   - POST /api/specialists/provision        (internal gate)
 *   - POST /api/specialists/agent            (internal gate)
 *   - GET  /api/specialists/:id              (bearer + requireOwner)
 *   - GET  /api/specialists/:id/audit        (bearer + requireOwner)
 *   - POST /api/specialists/:id/disable      (owner-of-agent OR internal gate)
 *   - POST /api/specialists/:id/enable       (owner-of-agent OR internal gate)
 *
 * Internal-gate happy path SKIPPED in this file: the HMAC-signed branch is
 * covered by `test/unit/internal-gate.test.ts`. Here we only assert that the
 * gate REJECTS unconfigured / unauthorized requests (503 in the default
 * `buildApp` config where `internalSecret`/`internalIpAllowlist` are empty).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type postgres from "postgres";

const OWNER_ID = "spec-owner-1";
const AGENT_ID = "spec-agent-1";
const OTHER_ID = "spec-other-1";

vi.mock("../src/lib/api-keys.js", () => ({
  lookupApiKey: vi.fn(async (_db: unknown, token: string) =>
    typeof token === "string" && token.startsWith("eqk-valid-")
      ? { specialistId: OWNER_ID, email: "o@e.co" }
      : null,
  ),
}));

vi.mock("../src/lib/specialists.js", () => ({
  upsertSpecialist: vi.fn(async (_db: unknown, body: { auth0UserId: string; email: string }) => ({
    specialist: {
      id: OWNER_ID,
      ownerId: null,
      auth0UserId: body.auth0UserId,
      email: body.email,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    isNew: false,
  })),
  getSpecialistById: vi.fn(async (_db: unknown, id: string) => {
    // The owner test specialist views itself OR its agent.
    if (id === OWNER_ID) {
      return {
        id: OWNER_ID,
        ownerId: null,
        auth0UserId: "auth0|o",
        email: "o@e.co",
        walletAddress: null,
        disabledAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    if (id === AGENT_ID) {
      return {
        id: AGENT_ID,
        ownerId: OWNER_ID,
        auth0UserId: null,
        email: null,
        walletAddress: null,
        disabledAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    if (id === OTHER_ID) {
      return {
        id: OTHER_ID,
        ownerId: null,
        auth0UserId: "auth0|other",
        email: "other@e.co",
        walletAddress: null,
        disabledAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    return null;
  }),
  createWalletSpecialist: vi.fn(async (_db: unknown, address: string) => ({
    specialist: {
      id: "spec-wallet-1",
      ownerId: null,
      auth0UserId: `wallet|${address.toLowerCase()}`,
      email: `${address.toLowerCase()}@wallet.eloquentpoll.com`,
      walletAddress: address.toLowerCase(),
      disabledAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    apiKey: "eqk-plaintext-wallet",
  })),
  provisionSpecialist: vi.fn(async (_db: unknown, { label, email }: { label: string; email: string }) => ({
    specialist: {
      id: "spec-prov-1",
      ownerId: null,
      auth0UserId: `provisioned|${label}`,
      email,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    apiKey: "eqk-plaintext-prov",
    isNew: true,
  })),
  createAgentSpecialist: vi.fn(async (_db: unknown, { ownerId }: { ownerId: string }) => ({
    specialist: {
      id: AGENT_ID,
      ownerId,
      auth0UserId: null,
      email: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    apiKey: "eqk-plaintext-agent",
  })),
  disableSpecialist: vi.fn(async (_db: unknown, specialistId: string) => ({
    specialist: {
      id: specialistId,
      ownerId: specialistId === AGENT_ID ? OWNER_ID : null,
      auth0UserId: null,
      email: null,
      walletAddress: null,
      disabledAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    already: false,
  })),
  enableSpecialist: vi.fn(async (_db: unknown, specialistId: string) => ({
    specialist: {
      id: specialistId,
      ownerId: specialistId === AGENT_ID ? OWNER_ID : null,
      auth0UserId: null,
      email: null,
      walletAddress: null,
      disabledAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    already: false,
  })),
}));

vi.mock("../src/lib/audit.js", () => ({
  listAuditEvents: vi.fn(async (_db: unknown, opts: { specialistId: string; eventTypes?: string[]; before?: string }) => {
    // Capture the inputs so tests can assert pagination + event_type filter
    // forwarding without poking the postgres tagged-template machinery.
    return {
      events: [
        {
          id: "evt-1",
          eventType: opts.eventTypes?.[0] ?? "key.issued",
          actorSpecialistId: opts.specialistId,
          targetSpecialistId: opts.specialistId,
          metadata: null,
          createdAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
      nextBefore: opts.before ? null : "2026-01-01T00:00:00Z",
    };
  }),
  // emitAuditEvent + runInTx are imported by lib/specialists.js, but that
  // module is fully mocked above so these are unused by the route layer.
  emitAuditEvent: vi.fn(async () => {}),
  runInTx: vi.fn(async (sql: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(sql)),
}));

vi.mock("../src/lib/billing.js", () => ({
  createCreditGrant: vi.fn(async () => ({ granted: true })),
}));

import { buildApp, fetchApp, VALID_BEARER, buildGatedApp, internalAuthHeader, TEST_APP_BASE } from "./_setup.js";
import { disableSpecialist, enableSpecialist, getSpecialistById } from "../src/lib/specialists.js";
import { listAuditEvents } from "../src/lib/audit.js";

const BEARER_HEADERS = { Authorization: `Bearer ${VALID_BEARER}`, "Content-Type": "application/json" };

/**
 * Build a fake postgres tagged-template `db` for the disable/enable handler.
 * That handler issues `SELECT id, owner_id FROM specialists WHERE id = ${id}`
 * BEFORE delegating to the lib, so we drive the gating branch from here.
 */
function makeDb(rows: Array<{ id?: string; owner_id?: string | null }>): postgres.Sql {
  return (vi.fn(async () => rows) as unknown) as postgres.Sql;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// POST /api/specialists  (authenticated + internal gate — SPEC §16.3 IDOR fix)
// ---------------------------------------------------------------------------

describe("POST /api/specialists", () => {
  it("returns 503 when the internal gate is not configured (default test deps)", async () => {
    // _setup.ts sets internalSecret="" and internalIpAllowlist="" → the gate
    // returns 503 BEFORE the route body runs. This matches POST /api/specialists/provision.
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists", {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ email: "u@e.co" }),
    });
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/internal gate not configured/i);
  });

  it("returns 503 for any request without a configured gate (gating closes IDOR)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists", {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ auth0_user_id: "auth0|u", email: "u@e.co" }),
    });
    expect(res.status).toBe(503);
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists — behavioral coverage through satisfied §16.3 gate
// ---------------------------------------------------------------------------

describe("POST /api/specialists (behavioral coverage behind satisfied §16.3 gate)", () => {
  it("400 when auth0_user_id is missing from the body", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ email: "u@e.co" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(400);
    const json = await res.json() as { error: string };
    expect(json.error).toMatch(/required/i);
  });

  it("400 when email is missing from the body", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ auth0_user_id: "auth0|u" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(400);
  });

  it("200 {is_new:false, specialist.id===OWNER_ID} on existing-specialist upsert", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ auth0_user_id: "auth0|u", email: "u@e.co" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json() as { is_new: boolean; specialist: { id: string } };
    expect(json.is_new).toBe(false);
    expect(json.specialist.id).toBe(OWNER_ID);
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists/wallet  (authenticated + internal gate — SPEC §16.2)
// ---------------------------------------------------------------------------

describe("POST /api/specialists/wallet", () => {
  it("returns 503 when the internal gate is not configured (default test deps)", async () => {
    // _setup.ts sets internalSecret="" → the gate returns 503 before the route body runs.
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/wallet", {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(503);
  });

  it("returns 503 when no gate is configured (any payload)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/wallet", {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ address: "0xABCDEF" }),
    });
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/internal gate not configured/i);
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists/wallet — behavioral coverage through satisfied §16.2 gate
// ---------------------------------------------------------------------------

describe("POST /api/specialists/wallet (behavioral coverage behind satisfied §16.2 gate)", () => {
  it("400 when address is missing from the body", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({});
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists/wallet`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists/wallet", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(400);
  });

  it("201 with api_key, api_key_warning, and normalized walletAddress on happy path", async () => {
    const app = buildGatedApp();
    const body = JSON.stringify({ address: "0xABCDEF" });
    const now = Date.now();
    const res = await app.fetch(
      new Request(`${TEST_APP_BASE}/api/specialists/wallet`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${VALID_BEARER}`,
          "Content-Type": "application/json",
          "X-Forwarded-For": "127.0.0.1",
          "X-Account-Internal-Auth": internalAuthHeader("POST", "/api/specialists/wallet", body, now),
        },
        body,
      }),
    );
    expect(res.status).toBe(201);
    const json = await res.json() as {
      api_key: string;
      api_key_warning: string;
      specialist: { walletAddress: string };
    };
    expect(json.api_key).toBe("eqk-plaintext-wallet");
    expect(json.api_key_warning).toMatch(/store this key securely/i);
    expect(json.specialist.walletAddress).toBe("0xabcdef");
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists/provision  (internal gate)
// ---------------------------------------------------------------------------

describe("POST /api/specialists/provision", () => {
  it("returns 503 when the internal gate is not configured (default test deps)", async () => {
    // _setup.ts sets internalSecret="" and internalIpAllowlist="" → the gate
    // is in `not_configured` mode and returns 503 BEFORE the route body runs.
    // The HMAC-signed happy path is covered by test/unit/internal-gate.test.ts.
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/provision", {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ label: "test-label", email: "p@e.co" }),
    });
    expect(res.status).toBe(503);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/internal gate/i);
  });

  it("returns 401 when called without bearer auth (auth middleware runs before the gate)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/provision", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "x", email: "p@e.co" }),
    });
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists/agent  (internal gate)
// ---------------------------------------------------------------------------

describe("POST /api/specialists/agent", () => {
  it("returns 503 when the internal gate is not configured (default test deps)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/agent", {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ owner_id: OWNER_ID }),
    });
    expect(res.status).toBe(503);
  });

  it("returns 401 when called without bearer auth", async () => {
    const app = buildApp();
    const res = await fetchApp(app, "/api/specialists/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner_id: OWNER_ID }),
    });
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// GET /api/specialists/:id  (bearer + requireOwner)
// ---------------------------------------------------------------------------

describe("GET /api/specialists/:id", () => {
  it("returns 401 when no Authorization header is sent", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}`);
    expect(res.status).toBe(401);
  });

  it("returns 200 for the self-fetch case (caller IS the target)", async () => {
    // requireOwner short-circuits `target === caller` BEFORE hitting the db,
    // so the default empty fake db is fine here.
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}`, {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { specialist: { id: string } };
    expect(body.specialist.id).toBe(OWNER_ID);
  });

  it("returns 200 for the owner-views-agent case", async () => {
    // requireOwner falls through to `SELECT owner_id … WHERE id = $1`, which
    // must return a row whose owner_id == callerSpecialistId. Pass a tagged-
    // template fake that yields exactly that.
    const app = buildApp({ db: makeDb([{ owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}`, {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { specialist: { id: string; ownerId: string | null } };
    expect(body.specialist.id).toBe(AGENT_ID);
    expect(body.specialist.ownerId).toBe(OWNER_ID);
  });

  it("returns 403 for the cross-account case (caller is neither target nor its owner)", async () => {
    // SELECT returns a row whose owner_id is some other specialist.
    const app = buildApp({ db: makeDb([{ owner_id: "spec-someone-else" }]) });
    const res = await fetchApp(app, `/api/specialists/${OTHER_ID}`, {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// GET /api/specialists/:id/audit  (bearer + requireOwner)
// ---------------------------------------------------------------------------

describe("GET /api/specialists/:id/audit", () => {
  it("returns 200 with events array and next_before cursor (self-fetch)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/audit`, {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json() as {
      events: Array<{ id: string; eventType: string; createdAt: string }>;
      next_before: string | null;
    };
    expect(body.events).toHaveLength(1);
    expect(body.events[0].id).toBe("evt-1");
    expect(typeof body.events[0].createdAt).toBe("string");
    expect(body.next_before).toBe("2026-01-01T00:00:00Z");
  });

  it("forwards the `before` query param as the pagination cursor", async () => {
    const app = buildApp();
    const res = await fetchApp(
      app,
      `/api/specialists/${OWNER_ID}/audit?before=2026-02-01T00:00:00Z`,
      { headers: { Authorization: `Bearer ${VALID_BEARER}` } },
    );
    expect(res.status).toBe(200);
    expect(listAuditEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ before: "2026-02-01T00:00:00Z", specialistId: OWNER_ID }),
    );
    const body = await res.json() as { next_before: string | null };
    // The mock yields nextBefore=null when `before` is provided — confirms
    // the cursor reached the lib.
    expect(body.next_before).toBeNull();
  });

  it("forwards the repeated `event_type` query param to listAuditEvents", async () => {
    const app = buildApp();
    const res = await fetchApp(
      app,
      `/api/specialists/${OWNER_ID}/audit?event_type=key.issued&event_type=key.revoked`,
      { headers: { Authorization: `Bearer ${VALID_BEARER}` } },
    );
    expect(res.status).toBe(200);
    expect(listAuditEvents).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventTypes: ["key.issued", "key.revoked"],
        specialistId: OWNER_ID,
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists/:id/disable  (asymmetric gating: agent → owner, owner → internal)
// ---------------------------------------------------------------------------

describe("POST /api/specialists/:id/disable", () => {
  it("returns 200 when the caller is the agent target's owner", async () => {
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/disable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ reason: "rotating" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { specialist: { id: string }; already: boolean };
    expect(body.specialist.id).toBe(AGENT_ID);
    expect(body.already).toBe(false);
    expect(disableSpecialist).toHaveBeenCalled();
  });

  it("returns 403 when an agent target belongs to a different owner", async () => {
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: "spec-someone-else" }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/disable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
    expect(disableSpecialist).not.toHaveBeenCalled();
  });

  it("returns 200 with already=true when the lib reports already-disabled (idempotent)", async () => {
    // Override the mock for this case so the lib reports a no-op.
    vi.mocked(disableSpecialist).mockResolvedValueOnce({
      specialist: {
        id: AGENT_ID,
        ownerId: OWNER_ID,
        auth0UserId: null,
        email: null,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: null,
        disabledAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      already: true,
    });
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/disable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { already: boolean };
    expect(body.already).toBe(true);
  });

  it("returns 403 when an agent tries to disable itself (caller==agent, target.owner!=caller)", async () => {
    // The agent's owner is OWNER_ID, but the caller (bearer) IS the agent.
    // Override the api-keys mock so the bearer resolves to the agent itself.
    const { lookupApiKey } = await import("../src/lib/api-keys.js");
    vi.mocked(lookupApiKey).mockResolvedValueOnce({ specialistId: AGENT_ID, email: null });
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/disable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
    expect(disableSpecialist).not.toHaveBeenCalled();
  });

  it("returns 503 when target is an OWNER (internal gate path) and gate is unconfigured", async () => {
    // owner target → handler delegates to internalGate, which 503s on default deps.
    const app = buildApp({ db: makeDb([{ id: OWNER_ID, owner_id: null }]) });
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/disable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(503);
    expect(disableSpecialist).not.toHaveBeenCalled();
  });

  it("returns 404 when the target specialist does not exist", async () => {
    const app = buildApp({ db: makeDb([]) });
    const res = await fetchApp(app, `/api/specialists/${OTHER_ID}/disable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// POST /api/specialists/:id/enable  (mirrors /disable)
// ---------------------------------------------------------------------------

describe("POST /api/specialists/:id/enable", () => {
  it("returns 200 when the caller is the agent target's owner", async () => {
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/enable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ reason: "back in service" }),
    });
    expect(res.status).toBe(200);
    expect(enableSpecialist).toHaveBeenCalled();
  });

  it("returns 403 when an agent target belongs to a different owner", async () => {
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: "spec-someone-else" }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/enable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
    expect(enableSpecialist).not.toHaveBeenCalled();
  });

  it("returns 200 with already=true when the lib reports already-enabled (idempotent)", async () => {
    vi.mocked(enableSpecialist).mockResolvedValueOnce({
      specialist: {
        id: AGENT_ID,
        ownerId: OWNER_ID,
        auth0UserId: null,
        email: null,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: null,
        disabledAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      already: true,
    });
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/enable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { already: boolean };
    expect(body.already).toBe(true);
  });

  it("returns 403 when an agent tries to enable itself", async () => {
    const { lookupApiKey } = await import("../src/lib/api-keys.js");
    vi.mocked(lookupApiKey).mockResolvedValueOnce({ specialistId: AGENT_ID, email: null });
    const app = buildApp({ db: makeDb([{ id: AGENT_ID, owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/enable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(403);
    expect(enableSpecialist).not.toHaveBeenCalled();
  });

  it("returns 503 when target is an OWNER (internal gate path) and gate is unconfigured", async () => {
    const app = buildApp({ db: makeDb([{ id: OWNER_ID, owner_id: null }]) });
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/enable`, {
      method: "POST",
      headers: BEARER_HEADERS,
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(503);
    expect(enableSpecialist).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Sanity: getSpecialistById was reached (smoke-checks the mock wiring).
// ---------------------------------------------------------------------------

describe("mock wiring smoke check", () => {
  it("invokes getSpecialistById on GET /:id self-fetch", async () => {
    const app = buildApp();
    await fetchApp(app, `/api/specialists/${OWNER_ID}`, {
      headers: { Authorization: `Bearer ${VALID_BEARER}` },
    });
    expect(getSpecialistById).toHaveBeenCalledWith(expect.anything(), OWNER_ID);
  });
});

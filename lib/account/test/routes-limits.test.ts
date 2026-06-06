/**
 * routes-limits.test.ts — HTTP-level tests for SPEC §6.4 + §7.8.
 *
 * Exercises `PATCH /api/specialists/:id/limits` mounted by `createAccountApp`.
 * Audit F2: this route is currently NOT implemented in `src/routes/*` — these
 * tests will fail until a follow-up "src:" commit adds the handler. They are
 * written without `.fails` markers so that commit can simply turn them green.
 *
 * Coverage:
 *   - 401 when no bearer is presented
 *   - 200 owner-on-self  (caller IS the target, an owner)
 *   - 200 owner-on-agent (caller owns the target agent)
 *   - 403 agent-on-self  (an agent attempts to modify its own caps; SPEC §7.8
 *                        explicitly forbids — only the owner may set agent caps)
 *   - 403 cross-account  (unrelated owner targets someone else's row → requireOwner)
 *   - null clears the cap, omitted fields leave existing caps unchanged
 *   - 400 on negative ints, non-integers, wrong types
 *   - `setSpendCaps` invocation assertion stands in for the audit-event
 *     assertion; the durable audit-row assertion lives in
 *     `test/unit/audit.test.ts` follow-ups (the lib emits `caps.updated`
 *     inside `setSpendCaps`, so a call here means the audit fired).
 *
 * Conventions match `routes-specialists.test.ts`: same shared helpers from
 * `_setup.ts`, same `lib/api-keys.js` + `lib/specialists.js` mock pattern,
 * same `makeDb([...])` shape for the `requireOwner` SELECT.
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
  // The route handler reads the target row to discover whether it's an owner
  // or an agent (the §7.8 "agent-on-self" check). We mirror the shape used by
  // routes-specialists.test.ts so the JSON pass-through stays predictable.
  getSpecialistById: vi.fn(async (_db: unknown, id: string) => {
    if (id === OWNER_ID) {
      return {
        id: OWNER_ID,
        ownerId: null,
        auth0UserId: "auth0|o",
        email: "o@e.co",
        stripeCustomerId: null,
        stripeSubscriptionId: null,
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
        stripeCustomerId: null,
        stripeSubscriptionId: null,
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
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        walletAddress: null,
        disabledAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    }
    return null;
  }),
  // The route delegates to `setSpendCaps` with whatever subset of cap fields
  // the body carried (translated snake_case → camelCase). The lib returns the
  // resulting state of all three caps per SPEC §7.8 step 2 — that JSON is the
  // 200 response body.
  setSpendCaps: vi.fn(
    async (
      _db: unknown,
      _specialistId: string,
      caps: {
        dailyCapCents?: number | null;
        monthlyCapCents?: number | null;
        lifetimeCapCents?: number | null;
      },
    ) => ({
      dailyCapCents: "dailyCapCents" in caps ? caps.dailyCapCents ?? null : null,
      monthlyCapCents: "monthlyCapCents" in caps ? caps.monthlyCapCents ?? null : null,
      lifetimeCapCents:
        "lifetimeCapCents" in caps ? caps.lifetimeCapCents ?? null : null,
    }),
  ),
  // These are imported by routes/specialists.ts but unused by the limits
  // handler — mock them as no-ops so the module under test loads cleanly.
  upsertSpecialist: vi.fn(async () => ({ specialist: {}, isNew: false })),
  createWalletSpecialist: vi.fn(async () => ({ specialist: {}, apiKey: "" })),
  provisionSpecialist: vi.fn(async () => ({ specialist: {}, apiKey: "", isNew: true })),
  createAgentSpecialist: vi.fn(async () => ({ specialist: {}, apiKey: "" })),
  disableSpecialist: vi.fn(async () => ({ specialist: {}, already: false })),
  enableSpecialist: vi.fn(async () => ({ specialist: {}, already: false })),
}));

vi.mock("../src/lib/audit.js", () => ({
  listAuditEvents: vi.fn(async () => ({ events: [], nextBefore: null })),
  emitAuditEvent: vi.fn(async () => {}),
  runInTx: vi.fn(async (sql: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(sql)),
}));

vi.mock("../src/lib/billing.js", () => ({
  createCreditGrant: vi.fn(async () => ({ granted: true })),
}));

import { buildApp, fetchApp, VALID_BEARER } from "./_setup.js";
import { setSpendCaps, getSpecialistById } from "../src/lib/specialists.js";

const BEARER_HEADERS = {
  Authorization: `Bearer ${VALID_BEARER}`,
  "Content-Type": "application/json",
};

/**
 * Build a fake postgres tagged-template `db` that returns the supplied rows
 * for the `SELECT owner_id FROM specialists WHERE id = ...` that
 * `requireOwner` issues when the target ≠ caller.
 */
function makeDb(rows: Array<{ id?: string; owner_id?: string | null }>): postgres.Sql {
  return (vi.fn(async () => rows) as unknown) as postgres.Sql;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 401 — no bearer, no session
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — auth", () => {
  it("returns 401 when no Authorization header is sent", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ daily_cap_cents: 5000 }),
    });
    expect(res.status).toBe(401);
    expect(setSpendCaps).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 200 owner-on-self — the caller IS the target owner row
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — owner-on-self", () => {
  it("returns 200 and calls setSpendCaps with {dailyCapCents: 5000}", async () => {
    // target === caller short-circuits requireOwner BEFORE the db SELECT,
    // so the default empty fake db is fine here.
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 5000 }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as {
      daily_cap_cents: number | null;
      monthly_cap_cents: number | null;
      lifetime_cap_cents: number | null;
    };
    expect(body.daily_cap_cents).toBe(5000);
    expect(setSpendCaps).toHaveBeenCalledTimes(1);
    expect(setSpendCaps).toHaveBeenCalledWith(
      expect.anything(),
      OWNER_ID,
      expect.objectContaining({ dailyCapCents: 5000 }),
    );
  });
});

// ---------------------------------------------------------------------------
// 200 owner-on-agent — the caller owns the target agent
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — owner-on-agent", () => {
  it("returns 200 and calls setSpendCaps for the agent target", async () => {
    // requireOwner falls through to SELECT owner_id WHERE id = AGENT_ID;
    // the row's owner_id must equal the caller's OWNER_ID.
    const app = buildApp({ db: makeDb([{ owner_id: OWNER_ID }]) });
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 2500 }),
    });
    expect(res.status).toBe(200);
    expect(setSpendCaps).toHaveBeenCalledTimes(1);
    expect(setSpendCaps).toHaveBeenCalledWith(
      expect.anything(),
      AGENT_ID,
      expect.objectContaining({ dailyCapCents: 2500 }),
    );
  });
});

// ---------------------------------------------------------------------------
// 403 agent-on-self — agents cannot modify their own caps (SPEC §7.8)
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — agent-on-self forbidden", () => {
  it("returns 403 when the bearer's specialistId equals an agent target", async () => {
    // requireOwner ADMITS the request (target === caller). The route handler
    // must do the extra §7.8 check: read the target row, see ownerId != null,
    // and 403 with the agents-cannot-modify-their-own-caps message.
    const { lookupApiKey } = await import("../src/lib/api-keys.js");
    vi.mocked(lookupApiKey).mockResolvedValueOnce({
      specialistId: AGENT_ID,
      email: null,
    });
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${AGENT_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 1 }),
    });
    expect(res.status).toBe(403);
    const body = await res.json() as { error: string };
    expect(body.error).toMatch(/agent/i);
    expect(setSpendCaps).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 403 cross-account — caller is unrelated to the target row
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — cross-account forbidden", () => {
  it("returns 403 via requireOwner when caller is not target and does not own target", async () => {
    // SELECT yields a row whose owner_id is somebody else, so requireOwner
    // rejects before the route body runs.
    const app = buildApp({ db: makeDb([{ owner_id: "spec-someone-else" }]) });
    const res = await fetchApp(app, `/api/specialists/${OTHER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 100 }),
    });
    expect(res.status).toBe(403);
    expect(setSpendCaps).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Body semantics: null clears, omitted keys are unchanged
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — body semantics", () => {
  it("forwards an explicit null as `dailyCapCents: null` (clear cap)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: null }),
    });
    expect(res.status).toBe(200);
    expect(setSpendCaps).toHaveBeenCalledTimes(1);
    const callArg = vi.mocked(setSpendCaps).mock.calls[0][2];
    expect(callArg).toHaveProperty("dailyCapCents", null);
  });

  it("omits monthly/lifetime keys when the body only sets daily", async () => {
    // The lib contract (SPEC §7.8): "Fields not present in the input are
    // unchanged." That means the route must NOT pass `monthlyCapCents` /
    // `lifetimeCapCents` when the body did not name them.
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 1000 }),
    });
    expect(res.status).toBe(200);
    const callArg = vi.mocked(setSpendCaps).mock.calls[0][2];
    expect(callArg).toEqual({ dailyCapCents: 1000 });
    expect(callArg).not.toHaveProperty("monthlyCapCents");
    expect(callArg).not.toHaveProperty("lifetimeCapCents");
  });

  it("forwards all three caps when all three are present", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({
        daily_cap_cents: 100,
        monthly_cap_cents: 2000,
        lifetime_cap_cents: null,
      }),
    });
    expect(res.status).toBe(200);
    const callArg = vi.mocked(setSpendCaps).mock.calls[0][2];
    expect(callArg).toEqual({
      dailyCapCents: 100,
      monthlyCapCents: 2000,
      lifetimeCapCents: null,
    });
  });
});

// ---------------------------------------------------------------------------
// 400 — invalid body shapes
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — invalid input rejection", () => {
  it("returns 400 on a negative integer cap", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: -1 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toBeTruthy();
    expect(setSpendCaps).not.toHaveBeenCalled();
  });

  it("returns 400 on a non-integer (float) cap", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 12.5 }),
    });
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toBeTruthy();
    expect(setSpendCaps).not.toHaveBeenCalled();
  });

  it("returns 400 on a wrong type (string) cap", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: "5000" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json() as { error: string };
    expect(body.error).toBeTruthy();
    expect(setSpendCaps).not.toHaveBeenCalled();
  });

  it("returns 400 on a wrong type (bool) cap", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ monthly_cap_cents: true }),
    });
    expect(res.status).toBe(400);
    expect(setSpendCaps).not.toHaveBeenCalled();
  });

  it("returns 400 on a wrong type (object) cap", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ lifetime_cap_cents: { value: 1 } }),
    });
    expect(res.status).toBe(400);
    expect(setSpendCaps).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Audit emission — sanity check via the lib boundary.
// The audit row itself is asserted in test/unit/audit.test.ts follow-ups;
// here we only confirm the route reaches `setSpendCaps`, inside which the
// `caps.updated` emit lives (per SPEC §7.8 + the lib's runInTx wrapper).
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — audit emission", () => {
  it("reaches setSpendCaps on a successful update (proxy for caps.updated emit)", async () => {
    const app = buildApp();
    const res = await fetchApp(app, `/api/specialists/${OWNER_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ monthly_cap_cents: 250000 }),
    });
    expect(res.status).toBe(200);
    expect(setSpendCaps).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Smoke: the route reads the target row to make the §7.8 owner/agent decision.
// ---------------------------------------------------------------------------

describe("PATCH /api/specialists/:id/limits — mock wiring smoke", () => {
  it("consults getSpecialistById to discover owner-vs-agent on the agent-on-self path", async () => {
    const { lookupApiKey } = await import("../src/lib/api-keys.js");
    vi.mocked(lookupApiKey).mockResolvedValueOnce({
      specialistId: AGENT_ID,
      email: null,
    });
    const app = buildApp();
    await fetchApp(app, `/api/specialists/${AGENT_ID}/limits`, {
      method: "PATCH",
      headers: BEARER_HEADERS,
      body: JSON.stringify({ daily_cap_cents: 1 }),
    });
    expect(getSpecialistById).toHaveBeenCalledWith(expect.anything(), AGENT_ID);
  });
});

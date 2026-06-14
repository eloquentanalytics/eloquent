import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock runPoll before imports — factory must use inline values (hoisted above variable declarations)
vi.mock("../../../src/lib/dial/evaluate.js", () => ({
  runPoll: vi.fn().mockResolvedValue({
    status: "success",
    outcome: "A wins",
    poll_type: "fptp",
    preset: "default",
    gateId: "eloquentpolls",
    dialSessionId: "sess-test",
    votes: [
      { model_id: "m1", success: true, chosen_option: "A", transition: "resolved", latency_ms: 10, estimated_cost: 0, error: null },
      { model_id: "m2", success: true, chosen_option: "A", transition: "resolved", latency_ms: 12, estimated_cost: 0, error: null },
    ],
    tally: { poll_type: "fptp", tally: { A: 2, B: 0 }, winning_option: "A", is_tie: false },
    models_requested: 2,
    models_succeeded: 2,
    models_failed: 0,
    models_skipped: 0,
    early_terminated: false,
    termination_reason: null,
    confidence_threshold: 0.8,
    max_cost_usd: 0,
    timing: { gather_ms: 20, total_ms: 25 },
    costs: { total_estimated_cost: 0 },
    theme: "free",
  }),
  EP_POLL_MACHINE: { machineName: "eloquentpolls" },
}));

// auth-instances.js is NOT mocked here — the real pollsAuth (including oidc)
// is constructed from .env.local at test-runner startup, the same way other
// surface tests that import app.ts work (e.g. web-bot-auth-surface.test.ts).
// Free-theme polls bypass billing entirely (isFree check in poll-service.ts),
// so accountClient methods are never called for these requests.

// Mock registry to avoid real HTTP fetch to LiteLLM proxy during tests
vi.mock("../../../src/lib/dial/registry.js", () => ({
  fetchFreeVariantProposers: vi.fn().mockResolvedValue(null),
  _resetRegistryCache: vi.fn(),
}));

import { app } from "../../../src/app.js";
import { _resetAnonymousUserCache } from "../../../src/surfaces/free_unauthenticated_quick_poll.js";
import { db, users } from "../../../src/db.js";
import { eq, sql } from "drizzle-orm";

const ANONYMOUS_AUTH0_ID = "anonymous|free-poll";

beforeEach(async () => {
  _resetAnonymousUserCache();
  // Clean up FK-referencing rows before deleting the anonymous user
  await db.execute(sql`DELETE FROM ep_results WHERE user_id IN (SELECT id FROM users WHERE auth0_user_id = ${ANONYMOUS_AUTH0_ID})`);
  await db.execute(sql`DELETE FROM ep_inputs WHERE user_id IN (SELECT id FROM users WHERE auth0_user_id = ${ANONYMOUS_AUTH0_ID})`);
  await db.delete(users).where(eq(users.auth0UserId, ANONYMOUS_AUTH0_ID));
});

describe("free_unauthenticated_quick_poll", () => {
  it("creates anonymous user on first free poll and caches it", async () => {
    const { getOrCreateAnonymousUser } = await import(
      "../../../src/surfaces/free_unauthenticated_quick_poll.js"
    );
    _resetAnonymousUserCache();

    const id1 = await getOrCreateAnonymousUser();
    expect(id1).toBeTruthy();

    const id2 = await getOrCreateAnonymousUser();
    expect(id2).toBe(id1);
  });

  it("rejects non-free theme with 400", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Pick?", options: ["A", "B"], theme: "search" }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/requires authentication/i);
  });

  it("rejects question > 1000 chars with 400", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "q".repeat(1001), options: ["A", "B"] }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/1000/);
  });

  it("rejects option > 50 chars with 400", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Pick?", options: ["A", "x".repeat(51)] }),
    });
    expect(res.status).toBe(400);
  });

  it("rejects > 5 options with 400", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Pick?", options: ["A", "B", "C", "D", "E", "F"] }),
    });
    expect(res.status).toBe(400);
  });

  it("returns poll_id, result_url, theme, and cost in response", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Which is better?", options: ["A", "B"] }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.poll_id).toMatch(/^EP-/);
    expect(body.result_url).toBe(`/api/results/${body.poll_id}`);
    expect(body.theme).toBe("free");
    expect(body.cost).toBe(0);
    expect(body.answer).toBe("A");
    expect(body.question).toBe("Which is better?");
    expect(body.options).toEqual(["A", "B"]);
  });

  it("persists result in DB accessible via GET /api/results/:id", async () => {
    const res = await app.request("/api/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "Which is better?", options: ["A", "B"] }),
    });
    expect(res.status).toBe(200);
    const { poll_id } = await res.json();

    const resultRes = await app.request(`/api/results/${poll_id}`);
    expect(resultRes.status).toBe(200);
    const result = await resultRes.json();
    expect(result.poll_id).toBe(poll_id);
    expect(result.question).toBe("Which is better?");
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.mock factories are hoisted — cannot reference outer variables
vi.mock("../../../src/lib/dial/evaluate.js", () => ({
  runPoll: vi.fn().mockResolvedValue({
    status: "success",
    outcome: "A wins",
    poll_type: "fptp",
    preset: "default",
    gateId: "eloquentpolls",
    dialSessionId: "sess-free-test",
    votes: [
      { model_id: "free-m1", success: true, chosen_option: "A", transition: "resolved", latency_ms: 10, estimated_cost: 0, error: null },
      { model_id: "free-m2", success: true, chosen_option: "A", transition: "resolved", latency_ms: 12, estimated_cost: 0, error: null },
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

vi.mock("../../../src/lib/model-selector.js", () => ({
  selectModelsForPoll: vi.fn().mockResolvedValue([
    "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929",
  ]),
  selectModelsForPreset: vi.fn().mockResolvedValue([
    "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929",
  ]),
  selectWithCriteria: vi.fn().mockResolvedValue([]),
}));

// poll-service bills through the shared AccountClient (SPEC §2) via
// auth-instances.js — stub the singleton so real OIDC/network is not needed.
const mockEnsureCustomer = vi.fn();
const mockGetBalance = vi.fn();
const mockMeterBilling = vi.fn();
vi.mock("../../../src/lib/auth-instances.js", () => ({
  accountClient: {
    ensureCustomer: (...args: unknown[]) => mockEnsureCustomer(...args),
    getBalance: (...args: unknown[]) => mockGetBalance(...args),
    meterBilling: (...args: unknown[]) => mockMeterBilling(...args),
  },
  requireAuth: vi.fn(),
  optionalAuth: vi.fn(),
  oidc: vi.fn(),
}));

import { executePoll } from "../../../src/lib/poll-service.js";
import { runPoll } from "../../../src/lib/dial/evaluate.js";
import { db, users, epResults } from "../../../src/db.js";
import { eq, sql } from "drizzle-orm";

const mockRunPoll = vi.mocked(runPoll);
// Aliases to match original test intent (ensureCustomer ≈ ensureStripeCustomer,
// getBalance ≈ getEffectiveBalance, meterBilling ≈ sendMeterEvent)
const mockEnsureStripeCustomer = mockEnsureCustomer;
const mockGetEffectiveBalance = mockGetBalance;
const mockSendMeterEvent = mockMeterBilling;

const TEST_AUTH0_ID = "test|poll-service-free";
let testUserId: string;

beforeEach(async () => {
  mockRunPoll.mockClear();
  mockEnsureStripeCustomer.mockClear();
  mockGetEffectiveBalance.mockClear();
  mockSendMeterEvent.mockClear();

  await db.execute(sql`DELETE FROM ep_results WHERE user_id IN (SELECT id FROM users WHERE auth0_user_id = ${TEST_AUTH0_ID})`);
  await db.execute(sql`DELETE FROM ep_inputs WHERE user_id IN (SELECT id FROM users WHERE auth0_user_id = ${TEST_AUTH0_ID})`);
  await db.delete(users).where(eq(users.auth0UserId, TEST_AUTH0_ID));

  const [user] = await db
    .insert(users)
    .values({ auth0UserId: TEST_AUTH0_ID, email: "free-test@example.com" })
    .returning();
  testUserId = user.id;
});

describe("executePoll with free theme", () => {
  it("skips billing when theme is free", async () => {
    await executePoll({
      userId: testUserId,
      email: "free-test@example.com",
      question: "Pick one?",
      options: ["A", "B"],
      surface: "test",
      theme: "free",
    });

    expect(mockEnsureStripeCustomer).not.toHaveBeenCalled();
    expect(mockGetEffectiveBalance).not.toHaveBeenCalled();
  });

  it("skips meter event when theme is free", async () => {
    await executePoll({
      userId: testUserId,
      email: "free-test@example.com",
      question: "Pick one?",
      options: ["A", "B"],
      surface: "test",
      theme: "free",
    });

    expect(mockSendMeterEvent).not.toHaveBeenCalled();
  });

  it("passes proposerOverride and theme through to runPoll", async () => {
    const override = [
      { specialistId: "test-model", modelId: "openrouter/test/model:free" },
    ];

    await executePoll({
      userId: testUserId,
      email: "free-test@example.com",
      question: "Pick one?",
      options: ["A", "B"],
      surface: "test",
      theme: "free",
      proposerOverride: override,
    });

    expect(mockRunPoll).toHaveBeenCalledWith(
      "Pick one?",
      ["A", "B"],
      "fptp",
      "fast_and_cheap",
      0.95,
      1.0,
      override,
      "free",
    );
  });

  it("stores result in DB with correct surface", async () => {
    const result = await executePoll({
      userId: testUserId,
      email: "free-test@example.com",
      question: "Pick one?",
      options: ["A", "B"],
      surface: "free_unauthenticated_quick_poll",
      theme: "free",
    });

    expect(result.pollId).toMatch(/^EP-/);

    const [stored] = await db
      .select()
      .from(epResults)
      .where(eq(epResults.resultId, result.pollId));

    expect(stored).toBeDefined();
    expect(stored.surface).toBe("free_unauthenticated_quick_poll");
    expect(stored.userId).toBe(testUserId);
  });

  it("allows concurrent free polls without serialization", async () => {
    const [r1, r2] = await Promise.all([
      executePoll({
        userId: testUserId,
        email: "free-test@example.com",
        question: "Q1?",
        options: ["A", "B"],
        surface: "test",
        theme: "free",
      }),
      executePoll({
        userId: testUserId,
        email: "free-test@example.com",
        question: "Q2?",
        options: ["C", "D"],
        surface: "test",
        theme: "free",
      }),
    ]);

    expect(r1.pollId).toBeTruthy();
    expect(r2.pollId).toBeTruthy();
    expect(r1.pollId).not.toBe(r2.pollId);
  });
});

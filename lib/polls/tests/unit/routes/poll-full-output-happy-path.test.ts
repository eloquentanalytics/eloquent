/**
 * Tests: POST /api/poll full-output happy path (polls D5 — R23–R39).
 *
 * Drives the real Hono route with `executePoll` mocked to a complete synthetic
 * result, then asserts the response body contains every field in the Output
 * contract from POLL_PLATFORM_SPEC.md §2:
 *
 *   poll_id, status, outcome, question, options, poll_type, winning_option,
 *   is_tie, confidence_threshold, max_cost_usd, early_terminated,
 *   termination_reason, tally, votes (array with per-vote shape), models_requested,
 *   models_succeeded, models_failed, models_skipped, timing, costs.
 *
 * No database is needed. All heavy dependencies are vi.mock'd following the
 * pattern in poll-default-params.test.ts and poll-sync-model-counts.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock eloquentsurfaces and eloquentsurfaces/auth
// ---------------------------------------------------------------------------
vi.mock("eloquentsurfaces", () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  }),
}));

vi.mock("eloquentsurfaces/auth", () => ({
  getAuth: (c: any) => c.get("eqAuth"),
  createAuthMiddleware: vi.fn(),
  createOidcAuth: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Mock auth middleware — authenticated session so the route reaches executePoll
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/auth.js", () => ({
  requireAuth: async (c: any, next: any) => {
    c.set("eqAuth", {
      specialistId: "user-output-test",
      email: "output@test.com",
      isMaster: false,
      isOwner: true,
      method: "bearer",
    });
    await next();
  },
  optionalAuth: async (c: any, next: any) => {
    c.set("eqAuth", {
      specialistId: "user-output-test",
      email: "output@test.com",
      isMaster: false,
      isOwner: true,
      method: "bearer",
    });
    await next();
  },
}));

// ---------------------------------------------------------------------------
// Mock rate limiter (pass-through)
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/rate-limit.js", () => ({
  pollRateLimit: async (_c: any, next: any) => {
    await next();
  },
}));

// ---------------------------------------------------------------------------
// Mock executePoll — returns a complete synthetic result
// ---------------------------------------------------------------------------
const mockExecutePoll = vi.fn();
vi.mock("../../../src/lib/poll-service.js", () => ({
  executePoll: (...args: unknown[]) => mockExecutePoll(...args),
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    constructor() {
      super("Insufficient balance");
      this.name = "InsufficientBalanceError";
    }
  },
}));

// ---------------------------------------------------------------------------
// Mock continue-poll-service (imported at module level in poll.ts)
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/continue-poll-service.js", () => ({
  continuePoll: vi.fn(),
  PollNotFoundError: class PollNotFoundError extends Error {
    constructor(msg: string) {
      super(msg);
      this.name = "PollNotFoundError";
    }
  },
  PollNotOwnedError: class PollNotOwnedError extends Error {
    constructor() {
      super("You do not own this poll");
      this.name = "PollNotOwnedError";
    }
  },
  NoNewModelsError: class NoNewModelsError extends Error {
    constructor() {
      super("All specified models have already voted on this poll");
      this.name = "NoNewModelsError";
    }
  },
  RetryFailedModelError: class RetryFailedModelError extends Error {
    constructor(msg: string) {
      super(msg);
      this.name = "RetryFailedModelError";
    }
  },
}));

// ---------------------------------------------------------------------------
// Mock poll-validation — returns a valid parse so the route reaches executePoll
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/poll-validation.js", () => ({
  parsePollInput: vi.fn((_body: unknown) => ({
    ok: true as const,
    question: "Should we fix the flaky test, delete it, or skip it?",
    options: ["Fix the test", "Delete the test", "Skip it for now"],
  })),
  parseParsedPollQuestionOptions: vi.fn((_q: string, _o: string[]) => ({
    ok: true as const,
    question: _q,
    options: _o,
  })),
}));

vi.mock("../../../src/lib/quick-poll-helpers.js", () => ({
  quickPollSummaryLine: vi.fn(() => "summary line"),
  tryQOnlyOptions: vi.fn(() => null),
}));

vi.mock("../../../src/surfaces/free_unauthenticated_quick_poll.js", () => ({
  handleFreePoll: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Mock logger
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/logger.js", () => {
  const noop = () => {};
  const log = {
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    child: () => log,
  };
  return { log };
});

// ---------------------------------------------------------------------------
// Mock db (no Postgres needed)
// ---------------------------------------------------------------------------
vi.mock("../../../src/db.js", () => ({
  db: {
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        returning: vi.fn().mockResolvedValue([{ id: "fake-id" }]),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn().mockResolvedValue(undefined),
      })),
    })),
  },
  epInputs: {},
  epResults: {},
  users: {},
}));

// ---------------------------------------------------------------------------
// Mock presets
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/dial/presets.js", () => ({
  resolvePollPreset: vi.fn(() => null),
}));

// ---------------------------------------------------------------------------
// Import the route AFTER all mocks are registered
// ---------------------------------------------------------------------------
import { poll } from "../../../src/routes/poll.js";

// ---------------------------------------------------------------------------
// Synthetic complete poll result — covers every field the route maps (§2)
// ---------------------------------------------------------------------------
const COMPLETE_RESULT = {
  pollId: "EP-2026-06-14-abc123",
  status: "success",
  outcome: "Fix the test",
  pollType: "fptp",
  winningOption: "Fix the test",
  isTie: false,
  confidenceThreshold: 0.95,
  maxCostUsd: 1.0,
  earlyTerminated: true,
  terminationReason: "mathematical_lock" as const,
  tally: {
    "Fix the test": 47,
    "Delete the test": 12,
    "Skip it for now": 3,
  },
  votes: [
    {
      model_id: "anthropic/claude-sonnet-4",
      success: true,
      chosen_option: "Fix the test",
      latency_ms: 1200,
      estimated_cost: 0.004,
      error: null,
    },
    {
      model_id: "openai/gpt-4o",
      success: true,
      chosen_option: "Fix the test",
      latency_ms: 980,
      estimated_cost: 0.003,
      error: null,
    },
    {
      model_id: "google/gemini-pro",
      success: false,
      chosen_option: null,
      latency_ms: 500,
      estimated_cost: 0.0,
      error: "Model unavailable",
    },
  ],
  modelsRequested: 200,
  modelsSucceeded: 62,
  modelsFailed: 3,
  modelsSkipped: 135,
  timing: { gather_ms: 8400, total_ms: 9100 },
  costs: { total_estimated_cost: 0.18 },
};

// ---------------------------------------------------------------------------
// Helper
// ---------------------------------------------------------------------------
function postPoll(body: unknown) {
  return poll.request("http://localhost/api/poll", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockExecutePoll.mockResolvedValue(COMPLETE_RESULT);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("POST /api/poll — full-output happy path (POLL_PLATFORM_SPEC.md §2, R23–R39)", () => {
  it("returns HTTP 200 for a full structured request", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    expect(res.status).toBe(200);
  });

  it("response includes poll_id mapped from result.pollId", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.poll_id).toBe("EP-2026-06-14-abc123");
  });

  it("response includes status = 'success'", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.status).toBe("success");
  });

  it("response includes outcome = winning option text", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.outcome).toBe("Fix the test");
  });

  it("response includes poll_type = 'fptp'", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.poll_type).toBe("fptp");
  });

  it("response includes winning_option mapped from result.winningOption", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.winning_option).toBe("Fix the test");
  });

  it("response includes is_tie = false", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.is_tie).toBe(false);
  });

  it("response includes confidence_threshold = 0.95", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.confidence_threshold).toBe(0.95);
  });

  it("response includes max_cost_usd = 1.0", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.max_cost_usd).toBe(1.0);
  });

  it("response includes early_terminated = true", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.early_terminated).toBe(true);
  });

  it("response includes termination_reason = 'mathematical_lock'", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.termination_reason).toBe("mathematical_lock");
  });

  it("response includes tally with per-option vote counts", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.tally).toEqual({
      "Fix the test": 47,
      "Delete the test": 12,
      "Skip it for now": 3,
    });
  });

  it("response includes votes array with correct length", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(Array.isArray(body.votes)).toBe(true);
    expect(body.votes).toHaveLength(3);
  });

  it("each vote entry has the documented per-vote shape (model_id, success, chosen_option, latency_ms, estimated_cost, error)", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();

    const successfulVote = body.votes[0];
    expect(successfulVote.model_id).toBe("anthropic/claude-sonnet-4");
    expect(successfulVote.success).toBe(true);
    expect(successfulVote.chosen_option).toBe("Fix the test");
    expect(successfulVote.latency_ms).toBe(1200);
    expect(successfulVote.estimated_cost).toBe(0.004);
    expect(successfulVote.error).toBeNull();

    const failedVote = body.votes[2];
    expect(failedVote.model_id).toBe("google/gemini-pro");
    expect(failedVote.success).toBe(false);
    expect(failedVote.chosen_option).toBeNull();
    expect(failedVote.error).toBe("Model unavailable");
  });

  it("response includes models_requested = 200", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.models_requested).toBe(200);
  });

  it("response includes models_succeeded = 62", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.models_succeeded).toBe(62);
  });

  it("response includes models_failed = 3", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.models_failed).toBe(3);
  });

  it("response includes models_skipped = 135", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.models_skipped).toBe(135);
  });

  it("models_succeeded + models_failed + models_skipped = models_requested (reconciliation invariant)", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.models_succeeded + body.models_failed + body.models_skipped).toBe(
      body.models_requested,
    );
  });

  it("response includes timing with gather_ms and total_ms", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.timing).toEqual({ gather_ms: 8400, total_ms: 9100 });
  });

  it("response includes costs with total_estimated_cost", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });
    const body = await res.json();
    expect(body.costs).toEqual({ total_estimated_cost: 0.18 });
  });

  // -------------------------------------------------------------------------
  // Omnibus: single request + single JSON parse, assert all fields at once
  // -------------------------------------------------------------------------
  it("complete response shape matches every documented Output field simultaneously (omnibus)", async () => {
    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
      confidence_threshold: 0.95,
      max_cost_usd: 1.0,
      poll_type: "fptp",
    });

    expect(res.status).toBe(200);
    const body = await res.json();

    // Top-level Output fields from POLL_PLATFORM_SPEC.md §2
    expect(body).toMatchObject({
      poll_id: "EP-2026-06-14-abc123",
      status: "success",
      outcome: "Fix the test",
      poll_type: "fptp",
      winning_option: "Fix the test",
      is_tie: false,
      confidence_threshold: 0.95,
      max_cost_usd: 1.0,
      early_terminated: true,
      termination_reason: "mathematical_lock",
      tally: {
        "Fix the test": 47,
        "Delete the test": 12,
        "Skip it for now": 3,
      },
      models_requested: 200,
      models_succeeded: 62,
      models_failed: 3,
      models_skipped: 135,
      timing: { gather_ms: 8400, total_ms: 9100 },
      costs: { total_estimated_cost: 0.18 },
    });

    // votes array shape
    expect(Array.isArray(body.votes)).toBe(true);
    expect(body.votes).toHaveLength(3);
    expect(body.votes[0]).toMatchObject({
      model_id: "anthropic/claude-sonnet-4",
      success: true,
      chosen_option: "Fix the test",
      latency_ms: 1200,
      estimated_cost: 0.004,
      error: null,
    });
    expect(body.votes[2]).toMatchObject({
      model_id: "google/gemini-pro",
      success: false,
      chosen_option: null,
      error: "Model unavailable",
    });
  });

  // -------------------------------------------------------------------------
  // Edge case: is_tie=true, no winning_option
  // -------------------------------------------------------------------------
  it("correctly maps is_tie=true and winning_option=null when the poll is tied", async () => {
    mockExecutePoll.mockResolvedValue({
      ...COMPLETE_RESULT,
      pollId: "EP-2026-06-14-tie999",
      status: "success",
      outcome: "tie",
      winningOption: null,
      isTie: true,
      tally: { "Fix the test": 30, "Delete the test": 30, "Skip it for now": 0 },
    });

    const res = await postPoll({
      question: "Should we fix the flaky test, delete it, or skip it?",
      options: ["Fix the test", "Delete the test", "Skip it for now"],
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.is_tie).toBe(true);
    expect(body.winning_option).toBeNull();
    expect(body.outcome).toBe("tie");
    expect(body.poll_id).toBe("EP-2026-06-14-tie999");
  });
});

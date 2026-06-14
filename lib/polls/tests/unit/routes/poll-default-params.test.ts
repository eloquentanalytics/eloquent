/**
 * Tests: POST /api/poll default parameter values (SPEC §1 D2 bugfix).
 *
 * When a caller omits `confidence_threshold` and/or `max_cost_usd`, the route
 * MUST apply the spec defaults:
 *   - confidence_threshold: 0.95  (SPEC §1 line 15)
 *   - max_cost_usd:         1.00  (SPEC §1 line 16)
 *
 * This covers BOTH the full-structured path (question + options) AND the
 * shorthand paths (poll=, q+o) because they all share the same `??` default
 * application in poll.ts.
 *
 * The test stubs `executePoll` and asserts the arguments it receives —
 * exercising the route's real default logic without hitting Postgres or the
 * jobs service.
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
// Mock auth middleware — authenticated session so we bypass the free handler
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/auth.js", () => ({
  requireAuth: async (c: any, next: any) => {
    c.set("eqAuth", {
      specialistId: "user-defaults-test",
      email: "defaults@test.com",
      isMaster: false,
      isOwner: true,
      method: "bearer",
    });
    await next();
  },
  optionalAuth: async (c: any, next: any) => {
    // Set auth for all requests in these tests so we don't hit the free handler
    c.set("eqAuth", {
      specialistId: "user-defaults-test",
      email: "defaults@test.com",
      isMaster: false,
      isOwner: true,
      method: "bearer",
    });
    await next();
  },
}));

// ---------------------------------------------------------------------------
// Mock rate limiter (pass through)
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/rate-limit.js", () => ({
  pollRateLimit: async (_c: any, next: any) => {
    await next();
  },
}));

// ---------------------------------------------------------------------------
// Mock executePoll — spy to capture the arguments the route passes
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
// Mock continue-poll-service (poll.ts imports it for the /continue route)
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
    question: "Which approach is better?",
    options: ["Option A", "Option B"],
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
// Mock db (avoids loading the real Postgres client without DATABASE_URL)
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
// Mock presets (imports from eloquentsurfaces transitively)
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/dial/presets.js", () => ({
  resolvePollPreset: vi.fn(() => null),
}));

// ---------------------------------------------------------------------------
// Import the route AFTER all mocks are set up
// ---------------------------------------------------------------------------
import { poll } from "../../../src/routes/poll.js";

// ---------------------------------------------------------------------------
// Shared poll result stub
// ---------------------------------------------------------------------------
const STUB_RESULT = {
  pollId: "EP-2026-01-01-xyz",
  status: "completed",
  outcome: "decided",
  question: "Which approach is better?",
  options: ["Option A", "Option B"],
  pollType: "fptp",
  winningOption: "Option A",
  isTie: false,
  confidenceThreshold: 0.95,
  maxCostUsd: 1.0,
  earlyTerminated: false,
  terminationReason: null,
  modelsRequested: 3,
  modelsSucceeded: 3,
  modelsFailed: 0,
  modelsSkipped: 0,
  tally: { "Option A": 2, "Option B": 1 },
  votes: [],
  timing: { gather_ms: 100, total_ms: 200 },
  costs: { total_estimated_cost: 0.01 },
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

// ---------------------------------------------------------------------------
// Reset mocks
// ---------------------------------------------------------------------------
beforeEach(() => {
  vi.clearAllMocks();
  mockExecutePoll.mockResolvedValue(STUB_RESULT);
});

// ===========================================================================
// Full-structured path: question + options (lines ~147, ~153 in poll.ts)
// ===========================================================================
describe("POST /api/poll — full-structured path default params (SPEC §1)", () => {
  it("applies confidence_threshold default 0.95 when omitted", async () => {
    const res = await postPoll({
      question: "Which approach is better?",
      options: ["Option A", "Option B"],
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.confidenceThreshold).toBe(0.95);
  });

  it("applies max_cost_usd default 1.00 when omitted", async () => {
    const res = await postPoll({
      question: "Which approach is better?",
      options: ["Option A", "Option B"],
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.maxCostUsd).toBe(1.0);
  });

  it("passes explicit confidence_threshold through unchanged", async () => {
    const res = await postPoll({
      question: "Which approach is better?",
      options: ["Option A", "Option B"],
      confidence_threshold: 0.7,
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.confidenceThreshold).toBe(0.7);
  });

  it("passes explicit max_cost_usd through unchanged", async () => {
    const res = await postPoll({
      question: "Which approach is better?",
      options: ["Option A", "Option B"],
      max_cost_usd: 2.5,
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.maxCostUsd).toBe(2.5);
  });
});

// ===========================================================================
// Shorthand path: poll= combined form (lines ~105-106 in poll.ts)
// ===========================================================================
describe("POST /api/poll — shorthand poll= path default params (SPEC §1)", () => {
  it("applies confidence_threshold default 0.95 when omitted (poll= form)", async () => {
    const res = await postPoll({
      poll: "Which approach is better? [Option A, Option B]",
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.confidenceThreshold).toBe(0.95);
  });

  it("applies max_cost_usd default 1.00 when omitted (poll= form)", async () => {
    const res = await postPoll({
      poll: "Which approach is better? [Option A, Option B]",
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.maxCostUsd).toBe(1.0);
  });

  it("passes explicit confidence_threshold through unchanged (poll= form)", async () => {
    const res = await postPoll({
      poll: "Which approach is better? [Option A, Option B]",
      confidence_threshold: 0.6,
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.confidenceThreshold).toBe(0.6);
  });

  it("passes explicit max_cost_usd through unchanged (poll= form)", async () => {
    const res = await postPoll({
      poll: "Which approach is better? [Option A, Option B]",
      max_cost_usd: 0.25,
    });

    expect(res.status).toBe(200);
    expect(mockExecutePoll).toHaveBeenCalledOnce();
    const callArgs = mockExecutePoll.mock.calls[0][0];
    expect(callArgs.maxCostUsd).toBe(0.25);
  });
});

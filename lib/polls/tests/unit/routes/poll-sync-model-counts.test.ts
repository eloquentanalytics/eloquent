/**
 * Tests: POST /api/poll sync response includes models_requested,
 * models_succeeded, models_failed (SPEC §6).
 *
 * Reconciliation invariant: models_requested == models_succeeded + models_failed.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock eloquentsurfaces and eloquentsurfaces/auth — these are workspace
// packages that Vitest cannot resolve in the unit-test environment.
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
// Mock auth middleware — resolves the eqAuth context key so getAuth(c) works
// ---------------------------------------------------------------------------
vi.mock("../../../src/middleware/auth.js", () => ({
  requireAuth: async (c: any, next: any) => {
    c.set("eqAuth", {
      specialistId: "user-counts-test",
      email: "counts@test.com",
      isMaster: false,
      isOwner: true,
      method: "bearer",
    });
    await next();
  },
  optionalAuth: async (c: any, next: any) => {
    // Set auth for all requests in these tests so we don't hit the free handler
    c.set("eqAuth", {
      specialistId: "user-counts-test",
      email: "counts@test.com",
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
// Mock executePoll — we control the returned PollServiceResult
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
// Mock continue-poll-service (needed because poll.ts imports it)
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
// Mock other poll.ts dependencies
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/poll-validation.js", () => ({
  parsePollInput: vi.fn((_body: unknown) => ({
    ok: true as const,
    question: "What is the best programming language?",
    options: ["Python", "TypeScript"],
  })),
  parseParsedPollQuestionOptions: vi.fn(),
}));
vi.mock("../../../src/lib/quick-poll-helpers.js", () => ({
  quickPollSummaryLine: vi.fn(() => "summary"),
  tryQOnlyOptions: vi.fn(() => null),
}));
vi.mock("../../../src/surfaces/free_unauthenticated_quick_poll.js", () => ({
  handleFreePoll: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Mock logger (imports from eloquentsurfaces which Vitest can't resolve here)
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
    insert: vi.fn(() => ({ values: vi.fn(() => ({ returning: vi.fn().mockResolvedValue([{ id: "fake-id" }]) })) })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })) })),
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
// Shared mock result factory
// ---------------------------------------------------------------------------
function makePollServiceResult(overrides: {
  modelsRequested: number;
  modelsSucceeded: number;
  modelsFailed: number;
}) {
  return {
    pollId: "EP-2026-01-01-abc123",
    status: "completed",
    outcome: "decided",
    question: "What is the best programming language?",
    options: ["Python", "TypeScript"],
    pollType: "fptp",
    winningOption: "Python",
    isTie: false,
    confidenceThreshold: 0.95,
    maxCostUsd: 1.0,
    earlyTerminated: false,
    terminationReason: null,
    modelsSkipped: 0,
    tally: { Python: 2, TypeScript: 1 },
    votes: [],
    timing: { gather_ms: 100, total_ms: 200 },
    costs: { total_estimated_cost: 0.01 },
    modelsRequested: overrides.modelsRequested,
    modelsSucceeded: overrides.modelsSucceeded,
    modelsFailed: overrides.modelsFailed,
  };
}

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
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("POST /api/poll sync response — model-count fields (SPEC §6)", () => {
  it("includes models_requested, models_succeeded, models_failed in the response", async () => {
    mockExecutePoll.mockResolvedValueOnce(
      makePollServiceResult({ modelsRequested: 5, modelsSucceeded: 4, modelsFailed: 1 })
    );

    const res = await postPoll({
      question: "What is the best programming language?",
      options: ["Python", "TypeScript"],
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.models_requested).toBe(5);
    expect(json.models_succeeded).toBe(4);
    expect(json.models_failed).toBe(1);
  });

  it("reconciliation: models_requested == models_succeeded + models_failed (all succeed)", async () => {
    mockExecutePoll.mockResolvedValueOnce(
      makePollServiceResult({ modelsRequested: 3, modelsSucceeded: 3, modelsFailed: 0 })
    );

    const res = await postPoll({
      question: "What is the best programming language?",
      options: ["Python", "TypeScript"],
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.models_requested).toBe(json.models_succeeded + json.models_failed);
  });

  it("reconciliation: models_requested == models_succeeded + models_failed (mixed outcomes)", async () => {
    mockExecutePoll.mockResolvedValueOnce(
      makePollServiceResult({ modelsRequested: 4, modelsSucceeded: 2, modelsFailed: 2 })
    );

    const res = await postPoll({
      question: "What is the best programming language?",
      options: ["Python", "TypeScript"],
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.models_requested).toBe(4);
    expect(json.models_succeeded).toBe(2);
    expect(json.models_failed).toBe(2);
    expect(json.models_requested).toBe(json.models_succeeded + json.models_failed);
  });

  it("reconciliation: models_requested == models_succeeded + models_failed (all fail)", async () => {
    mockExecutePoll.mockResolvedValueOnce(
      makePollServiceResult({ modelsRequested: 2, modelsSucceeded: 0, modelsFailed: 2 })
    );

    const res = await postPoll({
      question: "What is the best programming language?",
      options: ["Python", "TypeScript"],
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.models_requested).toBe(json.models_succeeded + json.models_failed);
  });

  it("model counts are integers, not strings or undefined", async () => {
    mockExecutePoll.mockResolvedValueOnce(
      makePollServiceResult({ modelsRequested: 7, modelsSucceeded: 5, modelsFailed: 2 })
    );

    const res = await postPoll({
      question: "What is the best programming language?",
      options: ["Python", "TypeScript"],
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(typeof json.models_requested).toBe("number");
    expect(typeof json.models_succeeded).toBe("number");
    expect(typeof json.models_failed).toBe("number");
    expect(Number.isInteger(json.models_requested)).toBe(true);
    expect(Number.isInteger(json.models_succeeded)).toBe(true);
    expect(Number.isInteger(json.models_failed)).toBe(true);
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/* ------------------------------------------------------------------ */
/*  Mocks — must be declared before any imports of code under test    */
/* ------------------------------------------------------------------ */

// Config mock prevents required() from throwing on missing env vars at load time
vi.mock("../../../src/config.js", () => ({
  config: {
    DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    AUTH0_SECRET: "test-secret",
    get E2E_TEST_MODE() { return process.env.E2E_TEST_MODE === "true"; },
  },
}));

vi.mock("../../../src/lib/dial/evaluate.js", () => ({
  runPoll: vi.fn(),
}));

// accountClient mock — continue-poll-service uses accountClient (SPEC §2) rather than direct Stripe calls
const mockEnsureCustomer = vi.fn();
const mockGetBalance = vi.fn();
const mockMeterBilling = vi.fn();
vi.mock("../../../src/lib/auth-instances.js", () => ({
  accountClient: {
    ensureCustomer: (...args: unknown[]) => mockEnsureCustomer(...args),
    getBalance: (...args: unknown[]) => mockGetBalance(...args),
    meterBilling: (...args: unknown[]) => mockMeterBilling(...args),
  },
}));

vi.mock("../../../src/lib/model-selector.js", () => ({
  selectModelsForPoll: vi.fn().mockResolvedValue([
    "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929",
    "direct_openai::openai::openai::gpt-4o-2024-08-06",
  ]),
  selectModelsForPreset: vi.fn().mockResolvedValue([
    "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929",
    "direct_openai::openai::openai::gpt-4o-2024-08-06",
  ]),
}));

vi.mock("../../../src/lib/dial/tally.js", () => ({
  tallyVotes: vi.fn().mockReturnValue({
    poll_type: "fptp",
    tally: { Yes: 2, No: 1 },
    winning_option: "Yes",
    is_tie: false,
  }),
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(),
}));

// DB mock with chaining — mockSelectFn drives sequential return values
const mockUpdateWhere = vi.fn();
const mockUpdateSet = vi.fn(() => ({ where: mockUpdateWhere }));
const mockUpdateFn = vi.fn(() => ({ set: mockUpdateSet }));

const mockSelectFn = vi.fn();

vi.mock("../../../src/db.js", () => ({
  db: {
    select: (...args: unknown[]) => mockSelectFn(...args),
    update: (...args: unknown[]) => mockUpdateFn(...args),
  },
  epResults: { resultId: "resultId", userId: "userId" },
  epInputs: { id: "id" },
}));

// poll-service mock — acquireUserLock, releaseUserLock, InsufficientBalanceError
const mockAcquireUserLock = vi.fn().mockReturnValue({
  release: vi.fn(),
  ready: Promise.resolve(),
});
const mockReleaseUserLock = vi.fn();

vi.mock("../../../src/lib/poll-service.js", () => ({
  acquireUserLock: (...args: unknown[]) => mockAcquireUserLock(...args),
  releaseUserLock: (...args: unknown[]) => mockReleaseUserLock(...args),
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    constructor() {
      super("Insufficient balance. Please add funds.");
      this.name = "InsufficientBalanceError";
    }
  },
}));

/* ------------------------------------------------------------------ */
/*  Imports (after mocks)                                             */
/* ------------------------------------------------------------------ */

import {
  continuePoll,
  PollNotFoundError,
  PollNotOwnedError,
  NoNewModelsError,
  RetryFailedModelError,
} from "../../../src/lib/continue-poll-service.js";
import { runPoll } from "../../../src/lib/dial/evaluate.js";
import { tallyVotes } from "../../../src/lib/dial/tally.js";

const mockRunPoll = vi.mocked(runPoll);
const mockTallyVotes = vi.mocked(tallyVotes);

/* ------------------------------------------------------------------ */
/*  Fixture data                                                      */
/* ------------------------------------------------------------------ */

const EXISTING_RESULT = {
  resultId: "EP-2026-04-27-abc123",
  userId: "user-1",
  inputId: "input-1",
  pollType: "fptp",
  votes: [
    { model_id: "model-a", success: true, chosen_option: "Yes", transition: "vote", latency_ms: 100, estimated_cost: 0.001, error: null },
    { model_id: "model-b", success: true, chosen_option: "No", transition: "vote", latency_ms: 150, estimated_cost: 0.002, error: null },
  ],
  totalCostUsd: "0.003",
  modelsRequested: 2,
  modelsSucceeded: 2,
  modelsFailed: 0,
  modelsSkipped: 0,
  gatherMs: 200,
  totalMs: 250,
  confidenceThreshold: "0.95",
  maxCostUsd: "1.00",
  status: "success",
};

const EXISTING_INPUT = {
  id: "input-1",
  prompt: "Is this good?",
  options: ["Yes", "No"],
  pollType: "fptp",
};

const EXISTING_RESULT_WITH_FAILURE = {
  ...EXISTING_RESULT,
  votes: [
    { model_id: "model-a", success: true, chosen_option: "Yes", transition: "vote", latency_ms: 100, estimated_cost: 0.001, error: null },
    { model_id: "model-b", success: true, chosen_option: "No", transition: "vote", latency_ms: 150, estimated_cost: 0.002, error: null },
    { model_id: "model-fail", success: false, chosen_option: null, transition: "error", latency_ms: 50, estimated_cost: 0.0005, error: "timeout" },
  ],
  totalCostUsd: "0.0035",
  modelsRequested: 3,
  modelsSucceeded: 2,
  modelsFailed: 1,
  status: "success",
};

const RETRY_POLL_RESULT = {
  status: "success",
  outcome: "Yes",
  votes: [
    { model_id: "model-fail", success: true, chosen_option: "Yes", transition: "vote", latency_ms: 200, estimated_cost: 0.0015, error: null },
  ],
  tally: { winning_option: "Yes", is_tie: false, tally: { Yes: 1, No: 0 }, poll_type: "fptp" },
  timing: { gather_ms: 200, total_ms: 220 },
  costs: { total_estimated_cost: 0.0015 },
  models_requested: 1,
  models_succeeded: 1,
  models_failed: 0,
  models_skipped: 0,
  gateId: "gate-2",
  dialSessionId: "session-2",
  early_terminated: false,
  termination_reason: null,
  confidence_threshold: 0.95,
  max_cost_usd: 1.0,
};

const NEW_POLL_RESULT = {
  status: "success",
  outcome: "Yes",
  votes: [
    { model_id: "model-c", success: true, chosen_option: "Yes", transition: "vote", latency_ms: 120, estimated_cost: 0.001, error: null },
  ],
  tally: { winning_option: "Yes", is_tie: false, tally: { Yes: 1, No: 0 }, poll_type: "fptp" },
  timing: { gather_ms: 120, total_ms: 150 },
  costs: { total_estimated_cost: 0.001 },
  models_requested: 1,
  models_succeeded: 1,
  models_failed: 0,
  models_skipped: 0,
  gateId: "gate-1",
  dialSessionId: "session-1",
  early_terminated: false,
  termination_reason: null,
  confidence_threshold: 0.95,
  max_cost_usd: 1.0,
};

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

/**
 * Sets up mockSelectFn so sequential db.select() calls resolve correctly.
 * First call → epResults row(s), second call → epInputs row(s).
 */
function setupDbSelectChain(results: unknown[], inputs: unknown[]) {
  const chain1 = {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue(results),
      }),
    }),
  };
  const chain2 = {
    from: vi.fn().mockReturnValue({
      where: vi.fn().mockReturnValue({
        limit: vi.fn().mockResolvedValue(inputs),
      }),
    }),
  };
  mockSelectFn.mockReturnValueOnce(chain1).mockReturnValueOnce(chain2);
}

/* ------------------------------------------------------------------ */
/*  Tests                                                             */
/* ------------------------------------------------------------------ */

describe("continuePoll", () => {
  let savedE2E: string | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset select mock to clear any leftover mockReturnValueOnce queue
    mockSelectFn.mockReset();
    // Restore update chain after clearAllMocks
    mockUpdateFn.mockImplementation(() => ({ set: mockUpdateSet }));
    mockUpdateSet.mockImplementation(() => ({ where: mockUpdateWhere }));
    mockUpdateWhere.mockResolvedValue(undefined);
    savedE2E = process.env.E2E_TEST_MODE;
    process.env.E2E_TEST_MODE = "true";
    mockRunPoll.mockResolvedValue(NEW_POLL_RESULT as never);
    mockAcquireUserLock.mockReturnValue({
      release: vi.fn(),
      ready: Promise.resolve(),
    });
  });

  afterEach(() => {
    if (savedE2E === undefined) {
      delete process.env.E2E_TEST_MODE;
    } else {
      process.env.E2E_TEST_MODE = savedE2E;
    }
  });

  it("throws PollNotFoundError when resultId not found", async () => {
    // First select returns empty array (no result row)
    const chain1 = {
      from: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue({
          limit: vi.fn().mockResolvedValue([]),
        }),
      }),
    };
    mockSelectFn.mockReturnValueOnce(chain1);

    await expect(
      continuePoll({
        userId: "user-1",
        email: "test@test.com",
        resultId: "EP-nonexistent",
        modelIds: ["model-c"],
      }),
    ).rejects.toThrow(PollNotFoundError);
  });

  it("throws PollNotOwnedError when userId doesn't match", async () => {
    // Return result row with a different userId
    const wrongOwnerResult = { ...EXISTING_RESULT, userId: "other-user" };
    setupDbSelectChain([wrongOwnerResult], [EXISTING_INPUT]);

    await expect(
      continuePoll({
        userId: "user-1",
        email: "test@test.com",
        resultId: EXISTING_RESULT.resultId,
        modelIds: ["model-c"],
      }),
    ).rejects.toThrow(PollNotOwnedError);
  });

  it("filters out already-voted model_ids, throws NoNewModelsError if none remain", async () => {
    setupDbSelectChain([EXISTING_RESULT], [EXISTING_INPUT]);

    // Pass model IDs that are already in existing votes
    await expect(
      continuePoll({
        userId: "user-1",
        email: "test@test.com",
        resultId: EXISTING_RESULT.resultId,
        modelIds: ["model-a", "model-b"],
      }),
    ).rejects.toThrow(NoNewModelsError);
  });

  it("appends new votes and re-tallies correctly", async () => {
    setupDbSelectChain([EXISTING_RESULT], [EXISTING_INPUT]);

    await continuePoll({
      userId: "user-1",
      email: "test@test.com",
      resultId: EXISTING_RESULT.resultId,
      modelIds: ["model-c"],
    });

    // tallyVotes should have been called with merged votes (existing + new)
    expect(mockTallyVotes).toHaveBeenCalledWith(
      "fptp",
      [...EXISTING_RESULT.votes, ...NEW_POLL_RESULT.votes],
      ["Yes", "No"],
    );

    // The update should write the merged votes
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        votes: [...EXISTING_RESULT.votes, ...NEW_POLL_RESULT.votes],
        winningOption: "Yes",
        isTie: false,
        tally: { Yes: 2, No: 1 },
      }),
    );
  });

  it("accumulates counters correctly", async () => {
    setupDbSelectChain([EXISTING_RESULT], [EXISTING_INPUT]);

    await continuePoll({
      userId: "user-1",
      email: "test@test.com",
      resultId: EXISTING_RESULT.resultId,
      modelIds: ["model-c"],
    });

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        modelsRequested: EXISTING_RESULT.modelsRequested + NEW_POLL_RESULT.models_requested, // 2 + 1 = 3
        modelsSucceeded: EXISTING_RESULT.modelsSucceeded + NEW_POLL_RESULT.models_succeeded, // 2 + 1 = 3
        modelsFailed: EXISTING_RESULT.modelsFailed + NEW_POLL_RESULT.models_failed, // 0 + 0 = 0
        modelsSkipped: EXISTING_RESULT.modelsSkipped + NEW_POLL_RESULT.models_skipped, // 0 + 0 = 0
        gatherMs: EXISTING_RESULT.gatherMs + NEW_POLL_RESULT.timing.gather_ms, // 200 + 120 = 320
        totalMs: EXISTING_RESULT.totalMs + NEW_POLL_RESULT.timing.total_ms, // 250 + 150 = 400
        totalCostUsd: String(
          Math.round(
            (parseFloat(EXISTING_RESULT.totalCostUsd) + NEW_POLL_RESULT.costs.total_estimated_cost) * 1000000,
          ) / 1000000,
        ), // "0.004"
        status: "success",
      }),
    );
  });

  it("meters billing via accountClient for incremental cost only", async () => {
    // Disable E2E_TEST_MODE so billing runs
    delete process.env.E2E_TEST_MODE;

    setupDbSelectChain([EXISTING_RESULT], [EXISTING_INPUT]);

    mockEnsureCustomer.mockResolvedValue(undefined);
    mockGetBalance.mockResolvedValue({ balance_cents: 1000, usage_cents: 0 });

    await continuePoll({
      userId: "user-1",
      email: "test@test.com",
      resultId: EXISTING_RESULT.resultId,
      modelIds: ["model-c"],
    });

    // ensureCustomer called with specialistId
    expect(mockEnsureCustomer).toHaveBeenCalledWith(
      { specialistId: "user-1", email: "test@test.com" },
      undefined,
    );

    // meterBilling called with the NEW incremental cost only (not total)
    // costMills = Math.ceil(0.001 * 10000) = 10
    expect(mockMeterBilling).toHaveBeenCalledWith(
      {
        specialistId: "user-1",
        costMills: Math.ceil(NEW_POLL_RESULT.costs.total_estimated_cost * 10000),
        identifier: expect.stringContaining("ep-EP-2026-04-27-abc123-cont-"),
      },
      undefined,
    );
  });

  it("skips billing in E2E_TEST_MODE", async () => {
    // E2E_TEST_MODE is already set to "true" in beforeEach
    setupDbSelectChain([EXISTING_RESULT], [EXISTING_INPUT]);

    await continuePoll({
      userId: "user-1",
      email: "test@test.com",
      resultId: EXISTING_RESULT.resultId,
      modelIds: ["model-c"],
    });

    expect(mockEnsureCustomer).not.toHaveBeenCalled();
    expect(mockGetBalance).not.toHaveBeenCalled();
    expect(mockMeterBilling).not.toHaveBeenCalled();
  });

  // ── Retry tests ─────────────────────────────────────────────

  it("retries a failed model and replaces its vote", async () => {
    setupDbSelectChain([EXISTING_RESULT_WITH_FAILURE], [EXISTING_INPUT]);
    mockRunPoll.mockResolvedValue(RETRY_POLL_RESULT as never);

    await continuePoll({
      userId: "user-1",
      email: "test@test.com",
      resultId: EXISTING_RESULT.resultId,
      modelIds: ["model-fail"],
      retryModelIds: ["model-fail"],
    });

    // tallyVotes should receive votes WITHOUT the old failed vote, plus the new successful one
    const expectedVotes = [
      EXISTING_RESULT_WITH_FAILURE.votes[0], // model-a (kept)
      EXISTING_RESULT_WITH_FAILURE.votes[1], // model-b (kept)
      RETRY_POLL_RESULT.votes[0],            // model-fail (replaced)
    ];
    expect(mockTallyVotes).toHaveBeenCalledWith("fptp", expectedVotes, ["Yes", "No"]);

    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        votes: expectedVotes,
      }),
    );
  });

  it("rejects retry of a successful model", async () => {
    setupDbSelectChain([EXISTING_RESULT_WITH_FAILURE], [EXISTING_INPUT]);

    await expect(
      continuePoll({
        userId: "user-1",
        email: "test@test.com",
        resultId: EXISTING_RESULT.resultId,
        modelIds: ["model-a"],
        retryModelIds: ["model-a"],
      }),
    ).rejects.toThrow(RetryFailedModelError);
  });

  it("rejects retry of model not in existing votes", async () => {
    setupDbSelectChain([EXISTING_RESULT_WITH_FAILURE], [EXISTING_INPUT]);

    await expect(
      continuePoll({
        userId: "user-1",
        email: "test@test.com",
        resultId: EXISTING_RESULT.resultId,
        modelIds: ["model-xyz"],
        retryModelIds: ["model-xyz"],
      }),
    ).rejects.toThrow(RetryFailedModelError);
  });

  it("correctly adjusts aggregate counters on retry", async () => {
    setupDbSelectChain([EXISTING_RESULT_WITH_FAILURE], [EXISTING_INPUT]);
    mockRunPoll.mockResolvedValue(RETRY_POLL_RESULT as never);

    await continuePoll({
      userId: "user-1",
      email: "test@test.com",
      resultId: EXISTING_RESULT.resultId,
      modelIds: ["model-fail"],
      retryModelIds: ["model-fail"],
    });

    // Original: requested=3, succeeded=2, failed=1, cost="0.0035"
    // Retry subtracts: requested -1, failed -1, cost -0.0005
    // Retry adds:      requested +1, succeeded +1, failed +0, cost +0.0015
    // Final:           requested=3, succeeded=3, failed=0, cost=0.0045
    expect(mockUpdateSet).toHaveBeenCalledWith(
      expect.objectContaining({
        modelsRequested: 3,  // 3 - 1 + 1
        modelsSucceeded: 3,  // 2 + 1
        modelsFailed: 0,     // 1 - 1 + 0
        totalCostUsd: String(Math.round((0.0035 - 0.0005 + 0.0015) * 1000000) / 1000000), // "0.0045"
      }),
    );
  });
});

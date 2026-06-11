import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../../../src/lib/dial/evaluate.js", () => ({
  runPoll: vi.fn(),
}));

vi.mock("../../../src/lib/stripe.js", () => ({
  ensureStripeCustomer: vi.fn(),
  getEffectiveBalance: vi.fn(),
  sendMeterEvent: vi.fn(),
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
  selectWithCriteria: vi.fn().mockResolvedValue([
    "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929",
  ]),
}));

// poll-service bills through the shared AccountClient (SPEC §2) via
// auth-instances.js; these tests run in E2E_TEST_MODE so the billing path is
// skipped, but the singleton is still imported — provide a no-op stub so the
// real AccountClient/validator/OIDC are not constructed (which would need env).
vi.mock("../../../src/lib/auth-instances.js", () => ({
  accountClient: {
    ensureCustomer: vi.fn().mockResolvedValue({}),
    getBalance: vi.fn().mockResolvedValue({ balance_cents: 10_000, usage_cents: 0 }),
    meterBilling: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../../src/db.js", () => ({
  db: {
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        returning: vi.fn(),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(),
      })),
    })),
  },
  pgClient: {},
  epInputs: {},
  epResults: {},
  users: {},
  pollFeedback: {},
  processedEvents: {},
  processedDeposits: {},
  siweNonces: {},
  apiKeys: {},
}));

import { executePoll, InsufficientBalanceError } from "../../../src/lib/poll-service.js";
import { runPoll } from "../../../src/lib/dial/evaluate.js";
import { ensureStripeCustomer, getEffectiveBalance, sendMeterEvent } from "../../../src/lib/stripe.js";
import { selectModelsForPoll, selectModelsForPreset } from "../../../src/lib/model-selector.js";
import { db } from "../../../src/db.js";

const mockRunPoll = vi.mocked(runPoll);
const mockEnsureStripe = vi.mocked(ensureStripeCustomer);
const mockGetBalance = vi.mocked(getEffectiveBalance);
const mockSendMeter = vi.mocked(sendMeterEvent);
const mockSelectPreset = vi.mocked(selectModelsForPreset);
const mockSelectPoll = vi.mocked(selectModelsForPoll);

function mockDbInsertChain(returning: unknown[] = [{ id: "input-1" }]) {
  const returningFn = vi.fn().mockResolvedValue(returning);
  const valuesFn = vi.fn().mockReturnValue({ returning: returningFn });
  vi.mocked(db.insert).mockReturnValue({ values: valuesFn } as never);
}

const POLL_RESULT = {
  gateId: "gate-1",
  dialSessionId: "session-1",
  status: "success",
  outcome: "success",
  tally: { winning_option: "A", is_tie: false, tally: { A: 3, B: 1 }, poll_type: "fptp" },
  votes: [{ model_id: "m1", success: true, chosen_option: "A", transition: "", latency_ms: 100, estimated_cost: 0.01, error: null }],
  timing: { gather_ms: 500, total_ms: 600 },
  costs: { total_estimated_cost: 0.05 },
  models_requested: 5,
  models_succeeded: 4,
  models_failed: 1,
  models_skipped: 0,
  early_terminated: false,
  termination_reason: null,
  confidence_threshold: 0.95,
  max_cost_usd: 1.0,
};

describe("PollService.executePoll", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.E2E_TEST_MODE = "true";
    mockRunPoll.mockResolvedValue(POLL_RESULT as never);
    mockDbInsertChain();
  });

  it("returns PollServiceResult on success", async () => {
    const result = await executePoll({
      userId: "user-1",
      email: "test@test.com",
      question: "What is best?",
      options: ["A", "B"],
      surface: "test",
    });

    expect(result.pollId).toMatch(/^EP-/);
    expect(result.status).toBe("success");
    expect(result.winningOption).toBe("A");
    expect(result.isTie).toBe(false);
    expect(result.tally).toEqual({ A: 3, B: 1 });
  });

  it("calls runPoll with correct arguments", async () => {
    await executePoll({
      userId: "user-1",
      email: "test@test.com",
      question: "Test question here",
      options: ["X", "Y"],
      preset: "fast",
      confidenceThreshold: 0.85,
      maxCostUsd: 0.5,
      surface: "test",
    });

    expect(mockRunPoll).toHaveBeenCalledWith("Test question here", ["X", "Y"], "fptp", "fast", 0.85, 0.5, [
      { specialistId: "claude-sonnet-4-5", modelId: "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929" },
      { specialistId: "gpt-4o-2024-08-06", modelId: "direct_openai::openai::openai::gpt-4o-2024-08-06" },
    ], undefined);
  });

  it("defaults pollType, confidenceThreshold, maxCostUsd", async () => {
    await executePoll({
      userId: "user-1",
      email: "test@test.com",
      question: "Defaults test",
      options: ["A", "B"],
      surface: "test",
    });

    expect(mockRunPoll).toHaveBeenCalledWith("Defaults test", ["A", "B"], "fptp", "fast_and_cheap", 0.95, 1.0, [
      { specialistId: "claude-sonnet-4-5", modelId: "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929" },
      { specialistId: "gpt-4o-2024-08-06", modelId: "direct_openai::openai::openai::gpt-4o-2024-08-06" },
    ], undefined);
    expect(mockSelectPreset).toHaveBeenCalledWith("fast_and_cheap");
    expect(mockSelectPoll).not.toHaveBeenCalled();
  });

  it("uses intelligent selection when model_selection_hint is set without preset", async () => {
    await executePoll({
      userId: "user-1",
      email: "test@test.com",
      question: "Hint test",
      options: ["A", "B"],
      surface: "test",
      modelSelectionHint: "cheap models",
    });

    expect(mockRunPoll).toHaveBeenCalledWith("Hint test", ["A", "B"], "fptp", undefined, 0.95, 1.0, [
      { specialistId: "claude-sonnet-4-5", modelId: "direct_anthropic::anthropic::anthropic::claude-sonnet-4-5-20250929" },
      { specialistId: "gpt-4o-2024-08-06", modelId: "direct_openai::openai::openai::gpt-4o-2024-08-06" },
    ], undefined);
    expect(mockSelectPoll).toHaveBeenCalledWith("Hint test", ["A", "B"], "cheap models");
    expect(mockSelectPreset).not.toHaveBeenCalled();
  });
});

describe("InsufficientBalanceError", () => {
  it("is an instance of Error", () => {
    const err = new InsufficientBalanceError();
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("InsufficientBalanceError");
    expect(err.message).toContain("Insufficient balance");
  });
});

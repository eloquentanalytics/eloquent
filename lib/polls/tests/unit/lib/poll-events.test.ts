/**
 * Domain-event logging contract for `executePoll`.
 *
 * Asserts the six structured log lines emitted by the poll lifecycle:
 *   poll_created → poll_run_started → poll_run_completed → meter_event_sent
 *   poll_run_failed (on the error path)
 *   meter_event_retry_queued (when accountSendMeterEvent throws)
 *
 * Database and account-client side effects are mocked so the test runs
 * without DATABASE_URL — this keeps the suite green in CI shapes that don't
 * provision Postgres.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// All vi.mock factories are hoisted; they cannot close over outer state.
// We assemble the mocks here and import the SUT (executePoll) afterwards.

vi.mock("../../../src/db.js", () => {
  const chainable = {
    values: vi.fn().mockReturnThis(),
    returning: vi.fn().mockResolvedValue([{ id: "fake-input-id" }]),
    set: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue(undefined),
  };
  return {
    db: {
      insert: vi.fn(() => chainable),
      update: vi.fn(() => chainable),
      select: vi.fn(() => ({
        from: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) })),
      })),
      execute: vi.fn().mockResolvedValue(undefined),
    },
    epInputs: {},
    epResults: {},
    users: {},
  };
});

vi.mock("../../../src/lib/dial/evaluate.js", () => ({
  runPoll: vi.fn(),
  EP_POLL_MACHINE: { machineName: "eloquentpolls" },
}));

// poll-service now bills through the shared eloquentsurfaces/auth AccountClient
// (SPEC §2), imported from auth-instances.js. Mock that singleton's billing
// surface so the test runs without env/network. The meter call is
// accountClient.meterBilling (sends specialist_id, auth.md §6.2).
vi.mock("../../../src/lib/auth-instances.js", () => ({
  accountClient: {
    ensureCustomer: vi.fn().mockResolvedValue({ stripe_customer_id: "cus_test_123" }),
    getBalance: vi.fn().mockResolvedValue({ balance_cents: 10_000, usage_cents: 0 }),
    meterBilling: vi.fn().mockResolvedValue(undefined),
  },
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

// Keep E2E_TEST_MODE false so the billing path runs and `meter_event_sent`
// fires; the account-client functions are fully mocked above to return
// deterministic stub data without hitting the network.
vi.mock("../../../src/config.js", () => ({
  config: {
    DATABASE_URL: "postgres://test",
    NODE_ENV: "test",
    E2E_TEST_MODE: false,
    STRIPE_SECRET_KEY: undefined,
    PORT: 0,
    CRON_SECRET: undefined,
  },
}));

import { executePoll } from "../../../src/lib/poll-service.js";
import { runPoll } from "../../../src/lib/dial/evaluate.js";
import { accountClient } from "../../../src/lib/auth-instances.js";
import { log } from "../../../src/lib/logger.js";

const mockRunPoll = vi.mocked(runPoll);
const mockSendMeterEvent = vi.mocked(accountClient.meterBilling);

const SUCCESS_POLL_RESULT = {
  status: "success",
  outcome: "A wins",
  poll_type: "fptp",
  preset: "default",
  gateId: "eloquentpolls",
  dialSessionId: "sess-events-test",
  votes: [
    { model_id: "m1", success: true, chosen_option: "A", transition: "resolved", latency_ms: 10, estimated_cost: 0.01, error: null },
    { model_id: "m2", success: true, chosen_option: "A", transition: "resolved", latency_ms: 12, estimated_cost: 0.01, error: null },
  ],
  tally: { poll_type: "fptp", tally: { A: 2, B: 0 }, winning_option: "A", is_tie: false },
  models_requested: 2,
  models_succeeded: 2,
  models_failed: 0,
  models_skipped: 0,
  early_terminated: false,
  termination_reason: null,
  confidence_threshold: 0.95,
  max_cost_usd: 1.0,
  timing: { gather_ms: 20, total_ms: 25 },
  costs: { total_estimated_cost: 0.02 },
  theme: undefined,
};

type LogCall = { level: "info" | "warn" | "error"; payload: Record<string, unknown>; msg: string };

function captureLogs(): { calls: LogCall[]; restore: () => void } {
  const calls: LogCall[] = [];
  const info = vi.spyOn(log, "info").mockImplementation((payload: unknown, msg?: string) => {
    calls.push({ level: "info", payload: payload as Record<string, unknown>, msg: msg ?? "" });
    return log as never;
  });
  const warn = vi.spyOn(log, "warn").mockImplementation((payload: unknown, msg?: string) => {
    calls.push({ level: "warn", payload: payload as Record<string, unknown>, msg: msg ?? "" });
    return log as never;
  });
  const error = vi.spyOn(log, "error").mockImplementation((payload: unknown, msg?: string) => {
    calls.push({ level: "error", payload: payload as Record<string, unknown>, msg: msg ?? "" });
    return log as never;
  });
  return {
    calls,
    restore: () => {
      info.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    },
  };
}

const BASE_INPUT = {
  userId: "11111111-1111-4111-8111-111111111111",
  email: "u@example.com",
  question: "Pick one?",
  options: ["A", "B"],
  surface: "test_surface",
  // Use a proposer override so model-selector isn't invoked and `primaryModel`
  // is deterministic for the `poll_created` assertion.
  proposerOverride: [{ specialistId: "spec-a", modelId: "test/model-a" }],
};

describe("executePoll domain-event logging", () => {
  beforeEach(() => {
    mockRunPoll.mockReset();
    mockSendMeterEvent.mockReset();
    mockSendMeterEvent.mockResolvedValue(undefined);
  });

  it("emits poll_created → poll_run_started → meter_event_sent → poll_run_completed in order on success", async () => {
    mockRunPoll.mockResolvedValueOnce(SUCCESS_POLL_RESULT as never);
    const { calls, restore } = captureLogs();
    try {
      await executePoll(BASE_INPUT);
    } finally {
      restore();
    }

    const names = calls.map((c) => c.msg);
    const createdIdx = names.indexOf("poll_created");
    const startedIdx = names.indexOf("poll_run_started");
    const meterIdx = names.indexOf("meter_event_sent");
    const completedIdx = names.indexOf("poll_run_completed");

    expect(createdIdx).toBeGreaterThanOrEqual(0);
    expect(startedIdx).toBeGreaterThan(createdIdx);
    expect(meterIdx).toBeGreaterThan(startedIdx);
    expect(completedIdx).toBeGreaterThan(meterIdx);
    expect(names).not.toContain("poll_run_failed");
    expect(names).not.toContain("meter_event_retry_queued");
  });

  it("captures latency_ms, result_size, and specialist_id on poll_run_completed", async () => {
    mockRunPoll.mockResolvedValueOnce(SUCCESS_POLL_RESULT as never);
    const { calls, restore } = captureLogs();
    try {
      await executePoll(BASE_INPUT);
    } finally {
      restore();
    }

    const completed = calls.find((c) => c.msg === "poll_run_completed");
    expect(completed).toBeDefined();
    expect(typeof completed!.payload.latency_ms).toBe("number");
    expect(completed!.payload.latency_ms).toBeGreaterThanOrEqual(0);
    expect(completed!.payload.result_size).toBe(2);
    expect(completed!.payload.specialist_id).toBe(BASE_INPUT.userId);
  });

  it("emits poll_run_failed with err and latency_ms when runPoll throws", async () => {
    const boom = new Error("runPoll exploded");
    mockRunPoll.mockRejectedValueOnce(boom);
    const { calls, restore } = captureLogs();
    await expect(executePoll(BASE_INPUT)).rejects.toThrow("runPoll exploded");
    restore();

    const names = calls.map((c) => c.msg);
    expect(names).toContain("poll_run_started");
    const failed = calls.find((c) => c.msg === "poll_run_failed");
    expect(failed).toBeDefined();
    expect(failed!.level).toBe("error");
    expect(failed!.payload.err).toBe(boom);
    expect(typeof failed!.payload.latency_ms).toBe("number");
    expect(names).not.toContain("poll_run_completed");
  });

  it("downgrades meter-event failures to meter_event_retry_queued (warn) and still completes", async () => {
    mockRunPoll.mockResolvedValueOnce(SUCCESS_POLL_RESULT as never);
    const meterErr = new Error("stripe 503");
    mockSendMeterEvent.mockRejectedValueOnce(meterErr);
    const { calls, restore } = captureLogs();
    try {
      await executePoll(BASE_INPUT);
    } finally {
      restore();
    }

    const retried = calls.find((c) => c.msg === "meter_event_retry_queued");
    expect(retried).toBeDefined();
    expect(retried!.level).toBe("warn");
    expect(retried!.payload.err).toBe(meterErr);
    // The completed event must still fire — meter failure is non-fatal.
    expect(calls.some((c) => c.msg === "poll_run_completed")).toBe(true);
    // And the success path event must NOT have fired.
    expect(calls.some((c) => c.msg === "meter_event_sent")).toBe(false);
  });

  it("propagates request_id from the caller into every event log", async () => {
    mockRunPoll.mockResolvedValueOnce(SUCCESS_POLL_RESULT as never);
    const requestId = "req-abc-123";
    const { calls, restore } = captureLogs();
    try {
      await executePoll({ ...BASE_INPUT, requestId });
    } finally {
      restore();
    }

    const eventNames = ["poll_created", "poll_run_started", "meter_event_sent", "poll_run_completed"];
    for (const name of eventNames) {
      const entry = calls.find((c) => c.msg === name);
      expect(entry, `expected log line ${name}`).toBeDefined();
      expect(entry!.payload.request_id).toBe(requestId);
    }
  });
});

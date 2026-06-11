import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock auth middleware
// ---------------------------------------------------------------------------
// requireAuth now resolves the single `eqAuth` context value (the module's
// AuthResult); route handlers read it via getAuth(c) (SPEC §1.2). The mock
// seals nothing — it just sets eqAuth so getAuth(c) resolves the principal.
vi.mock("../../../src/middleware/auth.js", () => ({
  requireAuth: async (c: any, next: any) => {
    const authHeader = c.req.header("Authorization");
    if (authHeader === "Bearer valid-token") {
      c.set("eqAuth", {
        specialistId: "user-1",
        email: "test@test.com",
        isMaster: false,
        isOwner: true,
        method: "bearer",
      });
      await next();
    } else {
      return c.json({ error: "Authentication required" }, 401);
    }
  },
  optionalAuth: async (c: any, next: any) => {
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
// Mock continue-poll-service
// ---------------------------------------------------------------------------
const mockContinuePoll = vi.fn();
vi.mock("../../../src/lib/continue-poll-service.js", () => ({
  continuePoll: (...args: unknown[]) => mockContinuePoll(...args),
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
}));

// ---------------------------------------------------------------------------
// Mock poll-service (needed because the main POST /api/poll route imports it)
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/poll-service.js", () => ({
  executePoll: vi.fn(),
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    constructor() {
      super("Insufficient balance");
      this.name = "InsufficientBalanceError";
    }
  },
}));

// ---------------------------------------------------------------------------
// Mock other imports used by the poll route module
// ---------------------------------------------------------------------------
vi.mock("../../../src/lib/poll-validation.js", () => ({
  parsePollInput: vi.fn(),
  parseParsedPollQuestionOptions: vi.fn(),
}));
vi.mock("../../../src/lib/quick-poll-helpers.js", () => ({
  quickPollSummaryLine: vi.fn(),
  tryQOnlyOptions: vi.fn(),
}));
vi.mock("../../../src/surfaces/free_unauthenticated_quick_poll.js", () => ({
  handleFreePoll: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Import the Hono app AFTER all mocks are set up
// ---------------------------------------------------------------------------
import { poll } from "../../../src/routes/poll.js";

// ---------------------------------------------------------------------------
// Helper to make requests against the Hono app
// ---------------------------------------------------------------------------
function makeRequest(
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: unknown } = {}
) {
  const { method = "POST", headers = {}, body } = options;
  const url = `http://localhost${path}`;
  const init: RequestInit = {
    method,
    headers: { "Content-Type": "application/json", ...headers },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return poll.request(url, init);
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
describe("POST /api/poll/:resultId/continue", () => {
  const authHeaders = { Authorization: "Bearer valid-token" };

  it("returns 401 without auth", async () => {
    const res = await makeRequest("/api/poll/result-123/continue", {
      body: { model_ids: ["gpt-4o"] },
    });
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toBe("Authentication required");
  });

  it("returns 400 when no model selection method provided", async () => {
    const res = await makeRequest("/api/poll/result-123/continue", {
      headers: authHeaders,
      body: {},
    });
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toMatch(/model_ids.*preset.*model_selection_hint/);
  });

  it("returns 200 with valid continuation using model_ids", async () => {
    const mockResult = {
      pollId: "poll-abc",
      status: "completed",
      newVotes: [{ model: "gpt-4o", vote: "Option A" }],
    };
    mockContinuePoll.mockResolvedValueOnce(mockResult);

    const res = await makeRequest("/api/poll/result-123/continue", {
      headers: authHeaders,
      body: { model_ids: ["gpt-4o"] },
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(mockResult);
  });

  it("returns 404 when poll not found", async () => {
    const { PollNotFoundError } = await import("../../../src/lib/continue-poll-service.js");
    mockContinuePoll.mockRejectedValueOnce(new PollNotFoundError("Poll not found"));

    const res = await makeRequest("/api/poll/nonexistent/continue", {
      headers: authHeaders,
      body: { model_ids: ["gpt-4o"] },
    });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.error).toBe("Poll not found");
  });

  it("returns 403 when poll not owned", async () => {
    const { PollNotOwnedError } = await import("../../../src/lib/continue-poll-service.js");
    mockContinuePoll.mockRejectedValueOnce(new PollNotOwnedError());

    const res = await makeRequest("/api/poll/other-user-poll/continue", {
      headers: authHeaders,
      body: { model_ids: ["gpt-4o"] },
    });

    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toBe("You do not own this poll");
  });

  it("returns 409 when no new models remain", async () => {
    const { NoNewModelsError } = await import("../../../src/lib/continue-poll-service.js");
    mockContinuePoll.mockRejectedValueOnce(new NoNewModelsError());

    const res = await makeRequest("/api/poll/result-123/continue", {
      headers: authHeaders,
      body: { model_ids: ["gpt-4o"] },
    });

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.error).toBe("All specified models have already voted on this poll");
  });

  it("passes model_ids to continuePoll", async () => {
    mockContinuePoll.mockResolvedValueOnce({ pollId: "poll-xyz" });

    await makeRequest("/api/poll/result-456/continue", {
      headers: authHeaders,
      body: {
        model_ids: ["gpt-4o", "claude-3-opus"],
        preset: "thorough",
        model_selection_hint: "use frontier models",
        max_cost_usd: 2.5,
      },
    });

    expect(mockContinuePoll).toHaveBeenCalledOnce();
    expect(mockContinuePoll).toHaveBeenCalledWith({
      userId: "user-1",
      email: "test@test.com",
      resultId: "result-456",
      modelIds: ["gpt-4o", "claude-3-opus"],
      preset: "thorough",
      modelSelectionHint: "use frontier models",
      maxCostUsd: 2.5,
    });
  });
});

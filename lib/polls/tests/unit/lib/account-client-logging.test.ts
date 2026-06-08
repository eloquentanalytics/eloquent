import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * Wraps every outbound `fetch` in `src/lib/account-client.ts` with a
 * structured log line carrying direction/service/method/path/status/
 * duration_ms/request_id, and stamps `X-Request-Id` on the outbound
 * request when the caller threads a Hono `requestId`. See task 68.
 */

// ---------------------------------------------------------------------------
// Mock config (loaded at module init time by account-client)
// ---------------------------------------------------------------------------
vi.mock("../../../src/config.js", () => ({
  config: {
    ACCOUNT_BASE_URL: "http://account.test",
    ACCOUNT_API_KEY: "eqk-polls-service",
  },
}));

// ---------------------------------------------------------------------------
// Mock logger module — swap pino for plain spies so we can assert on the
// payload shape passed to `log.info` / `log.error`.
// ---------------------------------------------------------------------------
const mockInfo = vi.fn();
const mockError = vi.fn();

vi.mock("../../../src/lib/logger.js", () => ({
  log: {
    info: (...args: unknown[]) => mockInfo(...args),
    error: (...args: unknown[]) => mockError(...args),
  },
}));

import {
  accountGetBalance,
  accountSendMeterEvent,
} from "../../../src/lib/account-client.js";

// ---------------------------------------------------------------------------
// Fetch mock helpers
// ---------------------------------------------------------------------------
interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function installFetchSuccess(status: number, body: unknown): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: typeof input === "string" ? input : input.toString(),
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body:
          init?.body != null && typeof init.body === "string"
            ? JSON.parse(init.body)
            : init?.body ?? null,
      });
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return calls;
}

function installFetchReject(err: Error): FetchCall[] {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: typeof input === "string" ? input : input.toString(),
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: init?.body ?? null,
      });
      throw err;
    }),
  );
  return calls;
}

beforeEach(() => {
  mockInfo.mockReset();
  mockError.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("polls account-client — outbound logging", () => {
  it("emits one outbound_request log line on success with request_id and stamps X-Request-Id", async () => {
    const calls = installFetchSuccess(200, { balance_cents: 1000, usage_cents: 250 });

    const result = await accountGetBalance("spec-abc", { requestId: "abc-123" });

    expect(result).toEqual({ balance_cents: 1000, usage_cents: 250 });

    // Exactly one outbound log line, no errors
    expect(mockInfo).toHaveBeenCalledTimes(1);
    expect(mockError).not.toHaveBeenCalled();

    const [fields, message] = mockInfo.mock.calls[0];
    expect(message).toBe("outbound_request");
    expect(fields).toMatchObject({
      direction: "outbound",
      service: "account",
      method: "GET",
      path: "/api/billing/balance/spec-abc",
      status: 200,
      request_id: "abc-123",
    });
    expect(typeof fields.duration_ms).toBe("number");
    expect(fields.duration_ms).toBeGreaterThanOrEqual(0);

    // X-Request-Id propagated on the wire
    expect(calls).toHaveLength(1);
    expect(calls[0].headers["X-Request-Id"]).toBe("abc-123");
    expect(calls[0].url).toBe("http://account.test/api/billing/balance/spec-abc");
  });

  it("emits outbound_request_failed on network throw", async () => {
    const boom = new Error("ECONNRESET");
    installFetchReject(boom);

    await expect(
      accountSendMeterEvent("cus_x", 500, "ep-test-1", { requestId: "rid-net" }),
    ).rejects.toThrow("ECONNRESET");

    expect(mockInfo).not.toHaveBeenCalled();
    expect(mockError).toHaveBeenCalledTimes(1);

    const [fields, message] = mockError.mock.calls[0];
    expect(message).toBe("outbound_request_failed");
    expect(fields).toMatchObject({
      direction: "outbound",
      service: "account",
      method: "POST",
      path: "/api/billing/meter",
      request_id: "rid-net",
    });
    expect(fields.err).toBe(boom);
    expect(typeof fields.duration_ms).toBe("number");
  });

  it("omits X-Request-Id when no ctx is supplied (cron / background path)", async () => {
    const calls = installFetchSuccess(200, { balance_cents: 0, usage_cents: 0 });

    await accountGetBalance("spec-anon");

    expect(mockInfo).toHaveBeenCalledTimes(1);
    const [fields] = mockInfo.mock.calls[0];
    expect(fields.request_id).toBeUndefined();
    expect(calls[0].headers["X-Request-Id"]).toBeUndefined();
  });
});

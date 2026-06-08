import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { AccountClient } from "../../../src/auth/account-client.js";
import { setLogger } from "../../../src/observability/log.js";
import type { Logger } from "../../../src/observability/logger.js";

/**
 * AccountClient wraps every outbound `fetch` in a structured log line and
 * stamps `X-Request-Id` on the outbound HTTP call when a Hono `requestId`
 * is threaded through. See task 68 — required so the complete -> account
 * hop correlates with the inbound /v1/admin/keys request in journald.
 */

interface RecordedRequest {
  url: string;
  method: string;
  body: unknown;
  headers: Record<string, string>;
}

function makeRecordingFetch(
  responses: Array<{ status: number; body: unknown } | { throws: Error }>,
): { fetchImpl: typeof fetch; calls: RecordedRequest[] } {
  const calls: RecordedRequest[] = [];
  let i = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body =
      init?.body != null && typeof init.body === "string"
        ? JSON.parse(init.body)
        : init?.body ?? null;
    const headersIn = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url,
      method: init?.method ?? "GET",
      body,
      headers: headersIn,
    });
    const resp = responses[i++];
    if (resp && "throws" in resp) throw resp.throws;
    const ok = resp ?? { status: 500, body: { error: "no mock" } };
    return new Response(JSON.stringify(ok.body), {
      status: ok.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// Spy-style logger that satisfies the bits of pino we touch.
function makeSpyLogger(): {
  logger: Logger;
  info: ReturnType<typeof vi.fn>;
  error: ReturnType<typeof vi.fn>;
} {
  const info = vi.fn();
  const error = vi.fn();
  const logger = {
    info,
    error,
    warn: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
    fatal: vi.fn(),
    child: () => logger,
  } as unknown as Logger;
  return { logger, info, error };
}

const BASE = "http://account:3000";
const API_KEY = "eqk-service-test";

describe("AccountClient — outbound logging", () => {
  let spy: ReturnType<typeof makeSpyLogger>;

  beforeEach(() => {
    spy = makeSpyLogger();
    setLogger(spy.logger);
  });

  afterEach(() => {
    // Reset singleton so it lazy-inits a default in other tests.
    setLogger(makeSpyLogger().logger);
  });

  it("emits one outbound_request line on success with request_id and stamps X-Request-Id", async () => {
    const mock = makeRecordingFetch([
      {
        status: 201,
        body: {
          id: "00000000-0000-0000-0000-0000000000aa",
          key: "eqk-issued-secret-token",
          label: "log-test",
          specialist_id: null,
          last_used_at: null,
          revoked_at: null,
          expires_at: null,
          created_at: "2026-06-08T00:00:00.000Z",
        },
      },
    ]);
    const client = new AccountClient({ baseUrl: BASE, apiKey: API_KEY, fetchImpl: mock.fetchImpl });

    const result = await client.createServiceKey("log-test", { requestId: "abc-123" });
    expect(result.key).toBe("eqk-issued-secret-token");

    // Header on the wire
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0].headers["X-Request-Id"]).toBe("abc-123");
    expect(mock.calls[0].method).toBe("POST");

    // One info log line, no error log lines
    expect(spy.info).toHaveBeenCalledTimes(1);
    expect(spy.error).not.toHaveBeenCalled();
    const [fields, message] = spy.info.mock.calls[0];
    expect(message).toBe("outbound_request");
    expect(fields).toMatchObject({
      direction: "outbound",
      service: "account",
      method: "POST",
      path: "/api/keys",
      status: 201,
      request_id: "abc-123",
    });
    expect(typeof fields.duration_ms).toBe("number");
    expect(fields.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("emits outbound_request_failed on network throw", async () => {
    const boom = new Error("ECONNRESET");
    const mock = makeRecordingFetch([{ throws: boom }]);
    const client = new AccountClient({ baseUrl: BASE, apiKey: API_KEY, fetchImpl: mock.fetchImpl });

    await expect(
      client.revokeServiceKey("some-id", { requestId: "rid-net" }),
    ).rejects.toThrow("ECONNRESET");

    expect(spy.info).not.toHaveBeenCalled();
    expect(spy.error).toHaveBeenCalledTimes(1);
    const [fields, message] = spy.error.mock.calls[0];
    expect(message).toBe("outbound_request_failed");
    expect(fields).toMatchObject({
      direction: "outbound",
      service: "account",
      method: "DELETE",
      path: "/api/keys/some-id",
      request_id: "rid-net",
    });
    expect(fields.err).toBe(boom);
  });

  it("logs the HTTP error path with status (non-2xx still emits outbound_request, throws AccountClientError)", async () => {
    const mock = makeRecordingFetch([{ status: 503, body: { error: "down" } }]);
    const client = new AccountClient({ baseUrl: BASE, apiKey: API_KEY, fetchImpl: mock.fetchImpl });

    await expect(client.listServiceKeys({ requestId: "rid-503" })).rejects.toThrow(/503/);

    expect(spy.info).toHaveBeenCalledTimes(1);
    const [fields, message] = spy.info.mock.calls[0];
    expect(message).toBe("outbound_request");
    expect(fields).toMatchObject({
      direction: "outbound",
      service: "account",
      method: "GET",
      path: "/api/keys",
      status: 503,
      request_id: "rid-503",
    });
  });
});

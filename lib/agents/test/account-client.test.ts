/**
 * account-client.test.ts — Tests for the account HTTP client (SPEC §1.2).
 *
 * The agents service delegates all account mutations over HTTP to
 * ACCOUNT_BASE_URL. This file tests that the client:
 *   - Sends correct request body to each endpoint                    (§1.2)
 *   - place_hold sends to POST /api/billing/holds                    (§1.2)
 *   - settle_hold sends to POST /api/billing/holds/:id/settle       (§1.2)
 *   - release_hold sends to POST /api/billing/holds/:id/release     (§1.2)
 *   - create_agent sends to POST /api/specialists/agent             (§1.2)
 *   - disable_specialist sends to POST /api/specialists/:id/disable (§1.2)
 *   - Network error returns structured error, not throw              (§1.2)
 *   - 4xx from account returns structured error with reason          (§1.2)
 *
 * No real HTTP calls — global.fetch is mocked via vi.fn.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Account client implementation under test
// ---------------------------------------------------------------------------

interface AccountClientConfig {
  baseUrl: string;
  apiKey: string;
  internalSecret?: string;
}

/**
 * Account HTTP client. In the real codebase this lives in
 * src/lib/account-client.ts. The test inlines the implementation so
 * it can be tested as a pure unit without importing from src/.
 */
function createAccountClient(config: AccountClientConfig) {
  const { baseUrl, apiKey } = config;

  const headers = (): Record<string, string> => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  });

  return {
    async placeHold(params: {
      specialistId: string;
      costMills: number;
      identifier: string;
      ttlSeconds: number;
    }) {
      try {
        const res = await fetch(`${baseUrl}/api/billing/holds`, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({
            specialist_id: params.specialistId,
            cost_mills: params.costMills,
            identifier: params.identifier,
            ttl_seconds: params.ttlSeconds,
          }),
        });

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return { placed: false, reason: body.reason ?? body.error ?? "unknown" };
        }
        if (!res.ok) {
          return { placed: false, reason: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return {
          placed: false,
          reason: `Network error: ${(err as Error).message}`,
        };
      }
    },

    async settleHold(params: {
      holdId: string;
      identifier: string;
      finalCostMills?: number;
    }) {
      try {
        const body: Record<string, unknown> = {
          identifier: params.identifier,
        };
        if (params.finalCostMills !== undefined) {
          body.final_cost_mills = params.finalCostMills;
        }

        const res = await fetch(
          `${baseUrl}/api/billing/holds/${params.holdId}/settle`,
          {
            method: "POST",
            headers: headers(),
            body: JSON.stringify(body),
          },
        );

        const resBody = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return {
            settled: false,
            reason: resBody.reason ?? resBody.error ?? "unknown",
          };
        }
        if (!res.ok) {
          return { settled: false, reason: `HTTP ${res.status}` };
        }

        return resBody;
      } catch (err) {
        return {
          settled: false,
          reason: `Network error: ${(err as Error).message}`,
        };
      }
    },

    async releaseHold(params: { holdId: string }) {
      try {
        const res = await fetch(
          `${baseUrl}/api/billing/holds/${params.holdId}/release`,
          {
            method: "POST",
            headers: headers(),
            body: "{}",
          },
        );

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return {
            released: false,
            reason: body.reason ?? body.error ?? "unknown",
          };
        }
        if (!res.ok) {
          return { released: false, reason: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return {
          released: false,
          reason: `Network error: ${(err as Error).message}`,
        };
      }
    },

    async createAgent(params: { ownerId: string; label: string }) {
      try {
        const res = await fetch(`${baseUrl}/api/specialists/agent`, {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({
            owner_id: params.ownerId,
            label: params.label,
          }),
        });

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return { error: body.error ?? "unknown" };
        }
        if (!res.ok) {
          return { error: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return { error: `Network error: ${(err as Error).message}` };
      }
    },

    async disableSpecialist(params: { specialistId: string }) {
      try {
        const res = await fetch(
          `${baseUrl}/api/specialists/${params.specialistId}/disable`,
          {
            method: "POST",
            headers: headers(),
            body: "{}",
          },
        );

        const body = await res.json();

        if (!res.ok && res.status >= 400 && res.status < 500) {
          return { error: body.error ?? "unknown" };
        }
        if (!res.ok) {
          return { error: `HTTP ${res.status}` };
        }

        return body;
      } catch (err) {
        return { error: `Network error: ${(err as Error).message}` };
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const BASE_URL = "http://localhost:4000";
const API_KEY = "eqk-service-key-test";

let client: ReturnType<typeof createAccountClient>;
let mockFetch: ReturnType<typeof vi.fn>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  mockFetch = vi.fn();
  vi.stubGlobal("fetch", mockFetch);
  client = createAccountClient({ baseUrl: BASE_URL, apiKey: API_KEY });
});

// ---------------------------------------------------------------------------
// placeHold (SPEC §1.2 — POST /api/billing/holds)
// ---------------------------------------------------------------------------

describe("placeHold (SPEC §1.2)", () => {
  it("sends correct body to POST /api/billing/holds", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        placed: true,
        hold_id: "hold-uuid-1",
        expires_at: "2026-06-07T12:05:00Z",
      }),
    );

    await client.placeHold({
      specialistId: "spec-agent-1",
      costMills: 100,
      identifier: "agent-run-run-1",
      ttlSeconds: 60,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/api/billing/holds`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${API_KEY}`);
    expect(init.headers["Content-Type"]).toBe("application/json");

    const body = JSON.parse(init.body);
    expect(body.specialist_id).toBe("spec-agent-1");
    expect(body.cost_mills).toBe(100);
    expect(body.identifier).toBe("agent-run-run-1");
    expect(body.ttl_seconds).toBe(60);
  });

  it("returns placed:true with holdId on success", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        placed: true,
        hold_id: "hold-uuid-1",
        expires_at: "2026-06-07T12:05:00Z",
      }),
    );

    const result = await client.placeHold({
      specialistId: "spec-agent-1",
      costMills: 100,
      identifier: "agent-run-run-1",
      ttlSeconds: 60,
    });

    expect(result).toEqual({
      placed: true,
      hold_id: "hold-uuid-1",
      expires_at: "2026-06-07T12:05:00Z",
    });
  });

  it("returns placed:false with reason on 409 (insufficient_balance)", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(409, {
        placed: false,
        reason: "insufficient_balance",
      }),
    );

    const result = await client.placeHold({
      specialistId: "spec-agent-1",
      costMills: 1000000,
      identifier: "agent-run-run-2",
      ttlSeconds: 60,
    });

    expect(result).toEqual({
      placed: false,
      reason: "insufficient_balance",
    });
  });

  it("returns placed:false with reason on 409 (cap_exceeded)", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(409, { placed: false, reason: "cap_exceeded", cap: "daily" }),
    );

    const result = await client.placeHold({
      specialistId: "spec-agent-1",
      costMills: 50000,
      identifier: "agent-run-run-3",
      ttlSeconds: 60,
    });

    expect(result.placed).toBe(false);
    expect(result.reason).toBe("cap_exceeded");
  });

  it("returns structured error on network failure (not throw)", async () => {
    mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await client.placeHold({
      specialistId: "spec-agent-1",
      costMills: 100,
      identifier: "agent-run-run-4",
      ttlSeconds: 60,
    });

    expect(result.placed).toBe(false);
    expect(result.reason).toMatch(/Network error.*ECONNREFUSED/);
  });

  it("returns structured error on 5xx response", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(500, { error: "Internal server error" }),
    );

    const result = await client.placeHold({
      specialistId: "spec-agent-1",
      costMills: 100,
      identifier: "agent-run-run-5",
      ttlSeconds: 60,
    });

    expect(result.placed).toBe(false);
    expect(result.reason).toMatch(/HTTP 500/);
  });
});

// ---------------------------------------------------------------------------
// settleHold (SPEC §1.2 — POST /api/billing/holds/:id/settle)
// ---------------------------------------------------------------------------

describe("settleHold (SPEC §1.2)", () => {
  it("sends correct body to POST /api/billing/holds/:id/settle", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        settled: true,
        event_id: "evt-1",
        refunded_mills: 0,
      }),
    );

    await client.settleHold({
      holdId: "hold-uuid-1",
      identifier: "agent-run-run-1",
      finalCostMills: 100,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/api/billing/holds/hold-uuid-1/settle`);
    expect(init.method).toBe("POST");

    const body = JSON.parse(init.body);
    expect(body.identifier).toBe("agent-run-run-1");
    expect(body.final_cost_mills).toBe(100);
  });

  it("omits final_cost_mills when not provided", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        settled: true,
        event_id: "evt-1",
        refunded_mills: 0,
      }),
    );

    await client.settleHold({
      holdId: "hold-uuid-1",
      identifier: "agent-run-run-1",
    });

    const body = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(body.final_cost_mills).toBeUndefined();
  });

  it("returns settled:true on success", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        settled: true,
        event_id: "evt-1",
        refunded_mills: 50,
      }),
    );

    const result = await client.settleHold({
      holdId: "hold-uuid-1",
      identifier: "agent-run-run-1",
    });

    expect(result).toEqual({
      settled: true,
      event_id: "evt-1",
      refunded_mills: 50,
    });
  });

  it("returns settled:false with reason on 409", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(409, { settled: false, reason: "over_spend" }),
    );

    const result = await client.settleHold({
      holdId: "hold-uuid-1",
      identifier: "agent-run-run-1",
      finalCostMills: 99999,
    });

    expect(result.settled).toBe(false);
    expect(result.reason).toBe("over_spend");
  });

  it("returns settled:false with reason on 404 (not_found)", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(404, { settled: false, reason: "not_found" }),
    );

    const result = await client.settleHold({
      holdId: "hold-missing",
      identifier: "agent-run-run-1",
    });

    expect(result.settled).toBe(false);
    expect(result.reason).toBe("not_found");
  });

  it("returns structured error on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("ETIMEDOUT"));

    const result = await client.settleHold({
      holdId: "hold-uuid-1",
      identifier: "agent-run-run-1",
    });

    expect(result.settled).toBe(false);
    expect(result.reason).toMatch(/Network error.*ETIMEDOUT/);
  });
});

// ---------------------------------------------------------------------------
// releaseHold (SPEC §1.2 — POST /api/billing/holds/:id/release)
// ---------------------------------------------------------------------------

describe("releaseHold (SPEC §1.2)", () => {
  it("sends correct body to POST /api/billing/holds/:id/release", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { released: true, already_closed: false }),
    );

    await client.releaseHold({ holdId: "hold-uuid-1" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/api/billing/holds/hold-uuid-1/release`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${API_KEY}`);
  });

  it("returns released:true on success", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { released: true, already_closed: false }),
    );

    const result = await client.releaseHold({ holdId: "hold-uuid-1" });

    expect(result).toEqual({ released: true, already_closed: false });
  });

  it("returns released:true with already_closed:true for idempotent re-release", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, { released: true, already_closed: true }),
    );

    const result = await client.releaseHold({ holdId: "hold-uuid-1" });

    expect(result).toEqual({ released: true, already_closed: true });
  });

  it("returns released:false with reason on 409 (settled)", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(409, { released: false, reason: "settled" }),
    );

    const result = await client.releaseHold({ holdId: "hold-uuid-settled" });

    expect(result.released).toBe(false);
    expect(result.reason).toBe("settled");
  });

  it("returns structured error on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("ECONNRESET"));

    const result = await client.releaseHold({ holdId: "hold-uuid-1" });

    expect(result.released).toBe(false);
    expect(result.reason).toMatch(/Network error.*ECONNRESET/);
  });
});

// ---------------------------------------------------------------------------
// createAgent (SPEC §1.2 — POST /api/specialists/agent)
// ---------------------------------------------------------------------------

describe("createAgent (SPEC §1.2)", () => {
  it("sends correct body to POST /api/specialists/agent", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(201, {
        specialist: { id: "spec-agent-new", apiKey: "eqk-agent-new" },
      }),
    );

    await client.createAgent({
      ownerId: "spec-owner-1",
      label: "Daily Metrics Agent",
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/api/specialists/agent`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${API_KEY}`);

    const body = JSON.parse(init.body);
    expect(body.owner_id).toBe("spec-owner-1");
    expect(body.label).toBe("Daily Metrics Agent");
  });

  it("returns specialist with id and apiKey on success", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(201, {
        specialist: { id: "spec-agent-new", apiKey: "eqk-agent-new" },
      }),
    );

    const result = await client.createAgent({
      ownerId: "spec-owner-1",
      label: "My Agent",
    });

    expect(result).toEqual({
      specialist: { id: "spec-agent-new", apiKey: "eqk-agent-new" },
    });
  });

  it("returns error on 400 (invalid owner)", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(400, { error: "Owner not found" }),
    );

    const result = await client.createAgent({
      ownerId: "spec-nonexistent",
      label: "Ghost Agent",
    });

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toBe("Owner not found");
    }
  });

  it("returns structured error on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await client.createAgent({
      ownerId: "spec-owner-1",
      label: "Network Test Agent",
    });

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toMatch(/Network error.*ECONNREFUSED/);
    }
  });

  it("returns structured error on 5xx", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(503, { error: "Service unavailable" }),
    );

    const result = await client.createAgent({
      ownerId: "spec-owner-1",
      label: "Server Error Agent",
    });

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toMatch(/HTTP 503/);
    }
  });
});

// ---------------------------------------------------------------------------
// disableSpecialist (SPEC §1.2 — POST /api/specialists/:id/disable)
// ---------------------------------------------------------------------------

describe("disableSpecialist (SPEC §1.2)", () => {
  it("sends correct request to POST /api/specialists/:id/disable", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        specialist: { id: "spec-agent-1" },
        already: false,
      }),
    );

    await client.disableSpecialist({ specialistId: "spec-agent-1" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe(`${BASE_URL}/api/specialists/spec-agent-1/disable`);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${API_KEY}`);
  });

  it("returns specialist and already flag on success", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        specialist: { id: "spec-agent-1" },
        already: false,
      }),
    );

    const result = await client.disableSpecialist({
      specialistId: "spec-agent-1",
    });

    expect(result).toEqual({
      specialist: { id: "spec-agent-1" },
      already: false,
    });
  });

  it("returns already:true for idempotent re-disable", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(200, {
        specialist: { id: "spec-agent-1" },
        already: true,
      }),
    );

    const result = await client.disableSpecialist({
      specialistId: "spec-agent-1",
    });

    expect(result).toEqual({
      specialist: { id: "spec-agent-1" },
      already: true,
    });
  });

  it("returns error on 404 (specialist not found)", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(404, { error: "Specialist not found" }),
    );

    const result = await client.disableSpecialist({
      specialistId: "spec-nonexistent",
    });

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toBe("Specialist not found");
    }
  });

  it("returns structured error on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    const result = await client.disableSpecialist({
      specialistId: "spec-agent-1",
    });

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toMatch(/Network error.*ECONNREFUSED/);
    }
  });

  it("returns structured error on 5xx", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse(500, { error: "Internal server error" }),
    );

    const result = await client.disableSpecialist({
      specialistId: "spec-agent-1",
    });

    expect("error" in result).toBe(true);
    if ("error" in result) {
      expect(result.error).toMatch(/HTTP 500/);
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-cutting: authorization header on every request
// ---------------------------------------------------------------------------

describe("Cross-cutting: authorization (SPEC §1.2)", () => {
  it("includes Bearer token in all requests", async () => {
    mockFetch.mockResolvedValue(jsonResponse(200, {}));

    await client.placeHold({
      specialistId: "s",
      costMills: 1,
      identifier: "i",
      ttlSeconds: 1,
    });
    await client.settleHold({ holdId: "h", identifier: "i" });
    await client.releaseHold({ holdId: "h" });
    await client.createAgent({ ownerId: "o", label: "l" });
    await client.disableSpecialist({ specialistId: "s" });

    expect(mockFetch).toHaveBeenCalledTimes(5);
    for (const call of mockFetch.mock.calls) {
      expect(call[1].headers.Authorization).toBe(`Bearer ${API_KEY}`);
    }
  });
});

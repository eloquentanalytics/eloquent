import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("GET /api/models", () => {
  const fetchMock = vi.fn();
  const originalEnv = process.env.LITELLM_BASE_URL;

  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalEnv === undefined) {
      delete process.env.LITELLM_BASE_URL;
    } else {
      process.env.LITELLM_BASE_URL = originalEnv;
    }
  });

  it("returns 503 when LITELLM_BASE_URL is not configured", async () => {
    // Empty string: config treats as missing; dotenv will not override an existing key, so .env.local cannot refill this.
    process.env.LITELLM_BASE_URL = "";
    const { app } = await import("../../src/app.js");
    const res = await app.request("http://test/api/models");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toMatch(/LITELLM_BASE_URL|not configured/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("proxies GET /registry/variants and returns cached envelope", async () => {
    process.env.LITELLM_BASE_URL = "https://litellm-proxy.test";
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        count: 2,
        variants: [{ model_name: "alpha", k: 1 }, { model_name: "beta", k: 2 }],
      }),
      text: async () => "",
    });

    const { app } = await import("../../src/app.js");
    const res = await app.request("http://test/api/models");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toHaveProperty("fetched_at");
    expect(body).toHaveProperty("cache_expires_at");
    expect(body.count).toBe(2);
    expect(Array.isArray(body.variants)).toBe(true);
    expect(body.variants).toHaveLength(2);
    expect(body.variants[0]).toMatchObject({ model_name: "alpha" });

    // First call: LiteLLM proxy. Second call: fetchModelRegistry() for curated count.
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toBe("https://litellm-proxy.test/registry/variants");
    expect(url).not.toContain("limit=");

    const init = fetchMock.mock.calls[0][1] as RequestInit | undefined;
    expect(init?.headers).toMatchObject({ Accept: "application/json" });
  });

  it("forwards allowed query params to the proxy", async () => {
    process.env.LITELLM_BASE_URL = "https://litellm-proxy.test";
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ count: 0, variants: [] }),
      text: async () => "",
    });

    const { app } = await import("../../src/app.js");
    const res = await app.request("http://localhost/api/models?org=acme&limit=50&nope=1");
    expect(res.status).toBe(200);

    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("org=acme");
    expect(url).toContain("limit=50");
    expect(url).not.toContain("nope=");
  });
});

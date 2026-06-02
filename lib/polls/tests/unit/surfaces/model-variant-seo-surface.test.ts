import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildVariantSeoRows,
  similarVariants,
  slugifySegment,
  variantDisplayName,
  variantFeatureVector,
  variantSeoIndex,
  variantSlug,
  variantStableId,
} from "../../../src/surfaces/model_variant_seo_surface.js";

describe("model_variant_seo_surface helpers", () => {
  it("slugifySegment normalizes strings", () => {
    expect(slugifySegment("OpenAI GPT-4o")).toBe("openai-gpt-4o");
    expect(slugifySegment("!!!")).toBe("variant");
  });

  it("variantStableId prefers id fields", () => {
    expect(variantStableId({ id: "x-1", model_name: "m" })).toBe("id:x-1");
    expect(variantStableId({ model_name: "m" })).toBe("model_name:m");
  });

  it("variantSlug is stable for the same variant object", () => {
    const v = { model_name: "my-model", id: "abc" };
    expect(variantSlug(v)).toBe(variantSlug(v));
  });

  it("variantDisplayName picks sensible labels", () => {
    expect(variantDisplayName({ model_name: "x" })).toBe("x");
    expect(variantDisplayName({})).toBe("Unnamed variant");
  });

  it("variantFeatureVector reads numeric cost and context fields", () => {
    const v = {
      input_cost_per_token: 0.001,
      output_cost_per_token: 0.002,
      max_tokens: 8192,
    };
    const vec = variantFeatureVector(v);
    expect(vec).not.toBeNull();
    expect(vec!.length).toBe(3);
  });

  it("similarVariants orders by feature distance when vectors exist", () => {
    const rows = buildVariantSeoRows([
      { model_name: "a", id: "1", input_cost_per_token: 0.01, output_cost_per_token: 0.02, max_tokens: 1000 },
      { model_name: "b", id: "2", input_cost_per_token: 0.011, output_cost_per_token: 0.021, max_tokens: 1001 },
      { model_name: "far", id: "3", input_cost_per_token: 1, output_cost_per_token: 2, max_tokens: 100000 },
    ]);
    const slugA = rows[0]!.slug;
    const sim = similarVariants(slugA, rows, 5);
    expect(sim.length).toBeGreaterThan(0);
    expect(sim[0]!.slug).toBe(rows[1]!.slug);
  });

  it("variantSeoIndex dedupes by slug", () => {
    const rows = buildVariantSeoRows([{ model_name: "x", id: "1" }, { model_name: "x", id: "1" }]);
    const idx = variantSeoIndex(rows);
    expect(idx.size).toBe(1);
  });

});

describe("model_variant_seo_surface HTTP", () => {
  const fetchMock = vi.fn();
  const originalEnv = process.env.LITELLM_BASE_URL;

  beforeEach(() => {
    vi.resetModules();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    process.env.LITELLM_BASE_URL = "https://litellm-proxy.test";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalEnv === undefined) {
      delete process.env.LITELLM_BASE_URL;
    } else {
      process.env.LITELLM_BASE_URL = originalEnv;
    }
  });

  it("GET /models returns HTML with variant index", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [{ model_name: "gpt-test", id: "v1" }], count: 1 }),
      text: async () => "",
    });

    const { buildVariantSeoRows: slugRows } = await import("../../../src/surfaces/model_variant_seo_surface.js");
    const slug = slugRows([{ model_name: "gpt-test", id: "v1" }])[0]!.slug;
    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/models");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") || "").toContain("text/html");
    const html = await res.text();
    expect(html).toContain("variant-seo-index");
    expect(html).toContain(`/models/${slug}`);
  });

  it("GET /models/:slug returns detail HTML with similar variants", async () => {
    const variants = [
      { model_name: "a", id: "1", input_cost_per_token: 0.01, output_cost_per_token: 0.02, max_tokens: 1000 },
      { model_name: "b", id: "2", input_cost_per_token: 0.011, output_cost_per_token: 0.021, max_tokens: 1001 },
    ];
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants, count: 2 }),
      text: async () => "",
    });

    const { buildVariantSeoRows: slugRows } = await import("../../../src/surfaces/model_variant_seo_surface.js");
    const slug = slugRows(variants)[0]!.slug;
    const { app } = await import("../../../src/app.js");
    const res = await app.request(`http://test/models/${slug}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("data-variant-detail");
    expect(html).toContain("Similar variants");
    expect(html).toContain("Registry metadata");
  });

  it("GET /models/:slug returns 404 for unknown slug", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [{ model_name: "only", id: "z" }], count: 1 }),
      text: async () => "",
    });
    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/models/definitely-missing-slug-zzzzzzzz");
    expect(res.status).toBe(404);
  });

  it("is registered on GET /api/surfaces", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });
    const { app } = await import("../../../src/app.js");
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json();
    const seo = body.find((s: { pattern_id: string }) => s.pattern_id === "model_variant_seo_surface");
    expect(seo).toBeDefined();
    expect(seo.artifacts).toContain("GET /models");
    expect(seo.artifacts).toContain("GET /api/models");
  });

  it("GET /api/models returns model_count and count from proxy JSON (same payload as marketing / SEO surface)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        variants: [{ model_name: "x", id: "1" }],
        count: 9123,
        model_count: 7341,
      }),
      text: async () => "",
    });
    const { app } = await import("../../../src/app.js");
    const res = await app.request("/api/models");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model_count).toBe(7341);
    expect(body.count).toBe(9123);
    expect(Array.isArray(body.variants)).toBe(true);
  });

  it("GET /api/models passes null model_count when proxy omits it and the variant list is incomplete vs count", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [{ id: "1" }], count: 3 }),
      text: async () => "",
    });
    const { app } = await import("../../../src/app.js");
    const res = await app.request("/api/models");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model_count).toBeNull();
    expect(body.count).toBe(3);
  });

  it("GET /api/models infers model_count from distinct canonical_id when proxy omits model_count but list is complete", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        variants: [
          { id: "1", canonical_id: "gpt-4", model_id: "openai/gpt-4" },
          { id: "2", canonical_id: "gpt-4", model_id: "openai/gpt-4" },
        ],
        count: 2,
      }),
      text: async () => "",
    });
    const { app } = await import("../../../src/app.js");
    const res = await app.request("/api/models");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.model_count).toBe(1);
    expect(body.count).toBe(2);
  });
});

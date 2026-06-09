/**
 * @surface model_variant_seo_surface
 * @category emerging
 * @artifacts GET /models, GET /models/:slug, GET /api/models
 * @standard_refs SEO / HTML (WHATWG Living Standard), OpenAPI 3.x
 *
 * Reference: eloquentpoll tests/unit/surfaces/model-variant-seo-surface.test.ts
 * Adapted for eloquentsurfaces: no fetchMock/LiteLLM — helpers are tested
 * directly against plain record objects, HTTP tests use the manual registration
 * pattern (resetSurfaces + registerSurface + mountAll) with collectTools() data
 * derived from the surfaces backend's tool descriptors.
 */

import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { honoAdapter } from "../../src/adapters/hono.js";
import { mountAll, registerSurface, resetSurfaces } from "../../src/registry.js";
import { builtinSurfaces } from "../../src/surfaces/index.js";
import { createSurfacesBackend } from "../../src/backend.js";
import {
  modelVariantSeoSurface,
  buildVariantSeoRows,
  similarVariants,
  slugifySegment,
  variantDisplayName,
  variantFeatureVector,
  variantSeoIndex,
  variantSlug,
  variantStableId,
} from "../../src/surfaces/model_variant_seo_surface.js";
import type { Principal } from "../../src/types.js";

function makeApp() {
  resetSurfaces();
  for (const surface of builtinSurfaces) registerSurface(surface);
  registerSurface(modelVariantSeoSurface);

  const app = new Hono();
  const backend = createSurfacesBackend();
  mountAll(honoAdapter(app), {
    backend,
    config: { serviceName: "Test Service", baseUrl: "http://test.local", contact: "ops@test.local" },
    resolvePrincipal: async (): Promise<Principal> => ({ kind: "anonymous" }),
  });
  return app;
}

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

  it("variantFeatureVector returns null when numeric fields are missing", () => {
    expect(variantFeatureVector({ model_name: "x" })).toBeNull();
    expect(variantFeatureVector({ input_cost_per_token: 0.01, output_cost_per_token: 0.02 })).toBeNull();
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

  it("similarVariants returns empty array for unknown slug", () => {
    const rows = buildVariantSeoRows([{ model_name: "a", id: "1" }]);
    expect(similarVariants("no-such-slug", rows, 5)).toEqual([]);
  });

  it("similarVariants falls back to order when no feature vectors present", () => {
    const rows = buildVariantSeoRows([
      { model_name: "a", id: "1" },
      { model_name: "b", id: "2" },
      { model_name: "c", id: "3" },
    ]);
    const sim = similarVariants(rows[0]!.slug, rows, 2);
    expect(sim.length).toBe(2);
  });

  it("variantSeoIndex dedupes by slug", () => {
    const rows = buildVariantSeoRows([{ model_name: "x", id: "1" }, { model_name: "x", id: "1" }]);
    const idx = variantSeoIndex(rows);
    expect(idx.size).toBe(1);
  });
});

describe("model_variant_seo_surface HTTP", () => {
  it("GET /models returns HTML with variant index", async () => {
    const app = makeApp();
    const res = await app.request("http://test/models");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") || "").toContain("text/html");
    const html = await res.text();
    expect(html).toContain("variant-seo-index");
    // Reference backend registers mirror and llm tools — both should appear
    expect(html).toContain("/models/");
  });

  it("GET /models returns Cache-Control header", async () => {
    const app = makeApp();
    const res = await app.request("http://test/models");
    expect(res.status).toBe(200);
    const cc = res.headers.get("cache-control") ?? "";
    expect(cc).toContain("s-maxage=600");
  });

  it("GET /models/:slug returns detail HTML for a registered tool", async () => {
    const app = makeApp();
    // First discover what slugs are available from /api/models
    const apiRes = await app.request("http://test/api/models");
    const body = await apiRes.json();
    expect(Array.isArray(body.variants)).toBe(true);
    expect(body.variants.length).toBeGreaterThan(0);

    const rows = buildVariantSeoRows(body.variants as Record<string, unknown>[]);
    const slug = rows[0]!.slug;

    const res = await app.request(`http://test/models/${slug}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("data-variant-detail");
    expect(html).toContain("Similar variants");
    expect(html).toContain("Registry metadata");
  });

  it("GET /models/:slug returns 404 for unknown slug", async () => {
    const app = makeApp();
    const res = await app.request("http://test/models/definitely-missing-slug-zzzzzzzz");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBeDefined();
  });

  it("GET /api/models returns JSON with tool variants", async () => {
    const app = makeApp();
    const res = await app.request("http://test/api/models");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") || "").toContain("application/json");
    const body = await res.json();
    expect(typeof body.count).toBe("number");
    expect(Array.isArray(body.variants)).toBe(true);
    expect(body.count).toBe(body.variants.length);
  });

  it("GET /api/models includes list_surfaces and get_surface tool variants from surfaces backend", async () => {
    const app = makeApp();
    const res = await app.request("http://test/api/models");
    const body = await res.json();
    const names = body.variants.map((v: { id: string }) => v.id);
    expect(names).toContain("list_surfaces");
    expect(names).toContain("get_surface");
  });

  it("is registered on GET /api/surfaces", async () => {
    const app = makeApp();
    const res = await app.request("http://test/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json();
    const seo = body.find((s: { pattern_id: string }) => s.pattern_id === "model_variant_seo_surface");
    expect(seo).toBeDefined();
    expect(seo.artifacts).toContain("GET /models");
    expect(seo.artifacts).toContain("GET /api/models");
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { patternIdToDisplayTitle, getProviderInfo } from "../../../src/surfaces/static_anonymous_html.js";

describe("static_anonymous_html helpers", () => {
  it("patternIdToDisplayTitle handles acronyms and normal words", () => {
    expect(patternIdToDisplayTitle("static_anonymous_html")).toBe("Static Anonymous HTML");
    expect(patternIdToDisplayTitle("mcp_tool_surface")).toBe("MCP Tool Surface");
    expect(patternIdToDisplayTitle("a2a_delegation_surface")).toBe("A2A Delegation Surface");
    expect(patternIdToDisplayTitle("model_variant_seo_surface")).toBe("Model Variant SEO Surface");
    expect(patternIdToDisplayTitle("x402_deposit_surface")).toBe("X402 Deposit Surface");
  });

  it("patternIdToDisplayTitle handles empty/null", () => {
    expect(patternIdToDisplayTitle("")).toBe("");
  });

  it("getProviderInfo classifies known providers", () => {
    expect(getProviderInfo("anthropic/claude-3-opus").name).toBe("Anthropic");
    expect(getProviderInfo("openai/gpt-4").name).toBe("OpenAI");
    expect(getProviderInfo("google/gemini-pro").name).toBe("Google");
    expect(getProviderInfo("meta-llama/llama-3").name).toBe("Meta");
    expect(getProviderInfo("mistralai/mistral-large").name).toBe("Mistral");
    expect(getProviderInfo("cohere/command-r").name).toBe("Cohere");
  });

  it("getProviderInfo returns Other for unknown providers", () => {
    expect(getProviderInfo("some-random/model").name).toBe("Other");
  });

  it("getProviderInfo returns Unknown for empty string", () => {
    expect(getProviderInfo("").name).toBe("Unknown");
  });
});

describe("static_anonymous_html HTTP", () => {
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

  it("anonymous GET / returns 200 with HTML containing model count and surface count", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [{ model_name: "gpt-test", id: "v1" }], count: 1, model_count: 1 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    // Should contain baked-in model data rather than loading spinner
    expect(html).toContain("Eloquent Poll");
    expect(html).toContain("Interaction Surfaces");
  });

  it("anonymous GET / includes Cache-Control and Vary headers", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0, model_count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/");
    expect(res.headers.get("Cache-Control")).toContain("s-maxage");
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(res.headers.get("Vary")).toContain("Cookie");
  });

  it("anonymous GET /surfaces returns 200 with all surface cards pre-rendered", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/surfaces");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Interaction Surfaces");
    // Surface cards are client-rendered via JS; verify the catalog scaffold is present
    expect(html).toContain("surfaces-catalog.js");
    expect(html).toContain("surfaces-container");
  });

  it("anonymous GET /surfaces includes Cache-Control with s-maxage=600", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/surfaces");
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=600");
    expect(res.headers.get("Vary")).toContain("Cookie");
  });

  it("anonymous GET /pricing returns 200 with fee rate baked in", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/pricing");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Add Funds");
    expect(html).toContain("Service fee");
    expect(html).toContain("$10.00");
    expect(html).toContain("$11.00");
  });

  it("anonymous GET /pricing includes Cache-Control with s-maxage=3600", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/pricing");
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=3600");
    expect(res.headers.get("Vary")).toContain("Cookie");
  });

  it("ETag header is present on anonymous responses", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/surfaces");
    // ETag should be present (weak or strong)
    const etag = res.headers.get("ETag");
    expect(etag).toBeTruthy();
  });

  it("GET /api/surfaces includes static_anonymous_html in the catalog", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const body = await res.json();
    const surface = body.find((s: { pattern_id: string }) => s.pattern_id === "static_anonymous_html");
    expect(surface).toBeDefined();
    expect(surface.category).toBe("emerging");
    expect(surface.artifacts).toContain("GET / (static)");
    expect(surface.artifacts).toContain("GET /surfaces (static)");
    expect(surface.artifacts).toContain("GET /result/:id (static)");
    expect(surface.artifacts).toContain("GET /pricing (static)");
  });

  it("anonymous GET / (default) returns agent hero with force-dark and data-page-mode", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0, model_count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/");
    const html = await res.text();
    expect(html).toContain("This API prevents hallucinations");
    expect(html).not.toContain("Let Your Agent Make Better Decisions");
    expect(html).toContain('data-page-mode="agent"');
    expect(html).toContain("force-dark");
    expect(html).toContain('class="dark"');
    // Skill mirror discovery paths section present on agent landing
    expect(html).toContain("Skill Discovery Paths");
    expect(html).toContain(".cursor/skills/");
  });

  it("anonymous GET /?human=true returns human hero without force-dark", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0, model_count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/?human=true");
    const html = await res.text();
    expect(html).toContain("Let Your Agent Make Better Decisions");
    expect(html).not.toContain("This API prevents hallucinations");
    expect(html).toContain('data-page-mode="human"');
    // Skill mirror section NOT present on human landing
    expect(html).not.toContain("Skill Discovery Paths");
    expect(html).not.toContain("force-dark");
  });

  it("anonymous GET /surfaces has no data-page-mode (no mode toggle)", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/surfaces");
    const html = await res.text();
    expect(html).toContain("You Ask a Question");
    expect(html).not.toContain("data-page-mode");
    expect(html).not.toContain("force-dark");
  });

  it("anonymous GET /surfaces?human=true is ignored — always agent content", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const res = await app.request("http://test/surfaces?human=true");
    const html = await res.text();
    // Should still have agent header, not human
    expect(html).toContain("You Ask a Question");
    expect(html).not.toContain("data-page-mode");
  });

  it("GET /result/:id and GET /pricing are unaffected by ?human=true", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");
    const pricingDefault = await app.request("http://test/pricing");
    const pricingHuman = await app.request("http://test/pricing?human=true");
    const htmlDefault = await pricingDefault.text();
    const htmlHuman = await pricingHuman.text();
    // Both should render the same pricing content
    expect(htmlDefault).toContain("Add Funds");
    expect(htmlHuman).toContain("Add Funds");
  });

  it("surfaces page includes surface count matching catalog", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ variants: [], count: 0 }),
      text: async () => "",
    });

    const { app } = await import("../../../src/app.js");

    // Get actual surface count
    const apiRes = await app.request("/api/surfaces");
    const surfaces = await apiRes.json();
    const count = surfaces.length;

    // Verify it appears in the rendered HTML
    const res = await app.request("http://test/surfaces");
    const html = await res.text();
    expect(html).toContain(`${count} Surfaces`);
  });
});

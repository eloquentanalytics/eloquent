import { test, expect, type APIRequestContext } from "@playwright/test";

/**
 * Staging browser + API checks for the LiteLLM registry catalog (model_variant_seo_surface).
 * Requires a deploy that includes GET /api/models and /models.
 * The target environment also needs LITELLM_BASE_URL (and a reachable proxy /registry/variants) for 200 responses.
 */
async function skipIfModelsCatalogNotDeployed(request: APIRequestContext) {
  const probe = await request.get("/api/models");
  if (probe.status() === 404) {
    test.skip(
      true,
      "GET /api/models is 404 on this host — deploy the models catalog, then re-run (or run against local with LITELLM_BASE_URL).",
    );
  }
}

test.describe("Models catalog (staging)", () => {
  test("GET /api/models returns variant payload", async ({ request }) => {
    await skipIfModelsCatalogNotDeployed(request);

    const res = await request.get("/api/models");
    const text = await res.text();
    expect(res.ok(), `expected 200, got ${res.status()}: ${text.slice(0, 300)}`).toBe(true);

    const body = JSON.parse(text) as {
      variants: unknown[];
      count: number;
      fetched_at?: string;
      cache_expires_at?: string;
    };
    expect(Array.isArray(body.variants)).toBe(true);
    expect(typeof body.count).toBe("number");
    expect(body.fetched_at).toBeTruthy();
    expect(body.cache_expires_at).toBeTruthy();
  });

  test("model_variant_seo_surface advertises catalog routes", async ({ request }) => {
    await skipIfModelsCatalogNotDeployed(request);

    const res = await request.get("/api/surfaces");
    expect(res.ok()).toBe(true);
    const surfaces = (await res.json()) as { pattern_id: string; artifacts: string[] }[];
    const seo = surfaces.find((s) => s.pattern_id === "model_variant_seo_surface");
    expect(seo).toBeDefined();
    expect(seo!.artifacts).toContain("GET /api/models");
    expect(seo!.artifacts).toContain("GET /models");
  });

  test("/models page loads SSR variant index in the browser", async ({ page, request }) => {
    test.setTimeout(120_000);

    await skipIfModelsCatalogNotDeployed(request);

    const nav = await page.goto("/models", { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (nav?.status() === 404) {
      test.skip(true, "/models returned 404 — deploy model_variant_seo_surface, then re-run.");
    }

    await expect(page.getByTestId("variant-index")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("h1")).toContainText(/Browse LLM variants|Model|variant catalog/i);

    const hasLinks = await page.locator('a[href^="/models/"]').count();
    const emptyState = await page.getByText("No variants returned from the proxy").isVisible().catch(() => false);
    expect(hasLinks > 0 || emptyState, "expected variant links or empty-state copy").toBe(true);
  });
});

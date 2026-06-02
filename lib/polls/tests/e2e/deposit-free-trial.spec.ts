import { test, expect } from "@playwright/test";

test.describe("Free trial credits surface", () => {
  test("surface is registered and discoverable via /api/surfaces", async ({
    request,
  }) => {
    const res = await request.get("/api/surfaces");
    expect(res.ok()).toBe(true);

    const surfaces = await res.json();
    expect(Array.isArray(surfaces)).toBe(true);

    // Find the free trial surface
    const freeTrial = surfaces.find(
      (s: { pattern_id: string }) =>
        s.pattern_id === "free_trial_credits_surface"
    );
    expect(freeTrial).toBeDefined();

    // Verify metadata
    expect(freeTrial.category).toBe("standard");
    expect(freeTrial.description).toBeTruthy();
    expect(Array.isArray(freeTrial.artifacts)).toBe(true);
    expect(freeTrial).toHaveProperty("detection_rule");
  });

  test("all three deposit surfaces are registered", async ({ request }) => {
    const res = await request.get("/api/surfaces");
    const surfaces = await res.json();

    const ids = surfaces.map((s: { pattern_id: string }) => s.pattern_id);

    expect(ids).toContain("stripe_checkout_surface");
    expect(ids).toContain("x402_deposit_surface");
    expect(ids).toContain("free_trial_credits_surface");
  });
});

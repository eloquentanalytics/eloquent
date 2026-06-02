import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("stripe_checkout_surface", () => {
  it("is registered with correct metadata", async () => {
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find((s: { pattern_id: string }) => s.pattern_id === "stripe_checkout_surface");
    expect(surface).toBeDefined();
    expect(surface.category).toBe("standard");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("POST /api/checkout");
  });

  it("contributes /api/checkout to OpenAPI spec", async () => {
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/checkout");
    expect(spec.paths["/api/checkout"]).toHaveProperty("post");
    expect(spec.paths["/api/checkout"].post.tags).toContain("Payment");
  });

  it("POST /api/checkout returns 401 without auth", async () => {
    const res = await app.request("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount_cents: 500 }),
    });
    expect(res.status).toBe(401);
  });
});

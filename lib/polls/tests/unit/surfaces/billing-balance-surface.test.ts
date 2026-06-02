import { describe, it, expect } from "vitest";
import { app } from "../../../src/app.js";

describe("billing_balance_surface", () => {
  it("is registered with correct metadata", async () => {
    const res = await app.request("/api/surfaces");
    expect(res.status).toBe(200);
    const surfaces = await res.json();
    const surface = surfaces.find((s: { pattern_id: string }) => s.pattern_id === "billing_balance_surface");
    expect(surface).toBeDefined();
    expect(surface.category).toBe("standard");
    expect(surface.description.length).toBeGreaterThan(0);
    expect(surface.artifacts).toContain("GET /api/balance");
  });

  it("contributes /api/balance to OpenAPI spec", async () => {
    const res = await app.request("/api/openapi.json");
    expect(res.status).toBe(200);
    const spec = await res.json();
    expect(spec.paths).toHaveProperty("/api/balance");
    expect(spec.paths["/api/balance"]).toHaveProperty("get");
    expect(spec.paths["/api/balance"].get.tags).toContain("Payment");
  });

  it("GET /api/balance returns 401 without auth", async () => {
    const res = await app.request("/api/balance");
    expect(res.status).toBe(401);
  });
});
